const express = require('express');
const db = require('../database');
const { requireRole } = require('../middleware/auth');
const sshInstaller = require('../services/ssh-installer');
const agentCommunicator = require('../services/agent-communicator');
const { logAudit } = require('../utils/audit');

const router = express.Router();

/**
 * Parse a positive integer route parameter.
 * Returns the parsed number if valid, or null if invalid.
 */
function parsePositiveIntParam(value) {
  const num = parseInt(value, 10);
  return isNaN(num) || num <= 0 ? null : num;
}

// Get all machines
router.get('/', async (req, res) => {
  try {
    const result = await db.query(`
      SELECT 
        m.id, m.name, m.hostname, m.ip_address, m.ssh_port, 
        m.agent_port, m.status, m.os_info, m.hardware_info, 
        m.last_seen, m.created_at, m.control_server_url,
        u.username as added_by_username
      FROM machines m
      LEFT JOIN users u ON m.added_by = u.id
      ORDER BY m.created_at DESC
    `);

    res.json({ machines: result.rows });
  } catch (error) {
    console.error('Error fetching machines:', error);
    res.status(500).json({ error: 'Failed to fetch machines' });
  }
});

// Get single machine
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params;

    const machineId = parsePositiveIntParam(id);
    if (machineId === null) {
      return res.status(400).json({ error: 'Machine ID must be a positive integer' });
    }

    const result = await db.query(`
      SELECT 
        m.id, m.name, m.hostname, m.ip_address, m.ssh_port, 
        m.agent_port, m.status, m.os_info, m.hardware_info, 
        m.last_seen, m.created_at, m.control_server_url,
        u.username as added_by_username
      FROM machines m
      LEFT JOIN users u ON m.added_by = u.id
      WHERE m.id = $1
    `, [machineId]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Machine not found' });
    }

    res.json({ machine: result.rows[0] });
  } catch (error) {
    console.error('Error fetching machine:', error);
    res.status(500).json({ error: 'Failed to fetch machine' });
  }
});

// Get machine error details and logs (admin only)
router.get('/:id/debug', requireRole('admin'), async (req, res) => {
  try {
    const { id } = req.params;

    const machineId = parsePositiveIntParam(id);
    if (machineId === null) {
      return res.status(400).json({ error: 'Machine ID must be a positive integer' });
    }

    // Get machine info. Select columns explicitly instead of SELECT *: the
    // wildcard would include agent_token, which authenticates the agent to
    // this server and must never appear in an API response (the debug modal
    // only reads status, ip_address, ssh_port, ssh_username, agent_port and
    // last_seen; name/hostname/id are kept for convenience).
    const machineResult = await db.query(`
      SELECT 
        m.id, m.name, m.hostname, m.ip_address, m.ssh_port,
        m.ssh_username, m.agent_port, m.status, m.os_info, m.hardware_info,
        m.last_seen, m.created_at, m.updated_at
      FROM machines m
      WHERE m.id = $1
    `, [machineId]);

    if (machineResult.rows.length === 0) {
      return res.status(404).json({ error: 'Machine not found' });
    }

    // Get audit logs for this machine
    const auditResult = await db.query(`
      SELECT 
        al.id, al.action, al.details, al.ip_address, al.created_at,
        u.username, u.email
      FROM audit_logs al
      LEFT JOIN users u ON al.user_id = u.id
      WHERE al.machine_id = $1
      ORDER BY al.created_at DESC
      LIMIT 50
    `, [machineId]);

    // Get recent metrics to see if agent was ever online
    const metricsResult = await db.query(`
      SELECT metric_type, timestamp
      FROM metrics
      WHERE machine_id = $1
      ORDER BY timestamp DESC
      LIMIT 10
    `, [machineId]);

    // Get installation logs
    const installLogsResult = await db.query(`
      SELECT stage, log_output, error_output, success, created_at
      FROM installation_logs
      WHERE machine_id = $1
      ORDER BY created_at ASC
    `, [machineId]);

    res.json({
      machine: machineResult.rows[0],
      audit_logs: auditResult.rows,
      recent_metrics: metricsResult.rows,
      installation_logs: installLogsResult.rows,
      has_agent_data: metricsResult.rows.length > 0
    });
  } catch (error) {
    console.error('Error fetching machine debug info:', error);
    res.status(500).json({ error: 'Failed to fetch debug information' });
  }
});

// Add new machine (admin only)
router.post('/', requireRole('admin'), async (req, res) => {
  try {
    const {
      name,
      hostname,
      ip_address,
      ssh_port = 22,
      ssh_username,
      auth_method,
      password,
      private_key,
      requires_sudo = true,
      sudo_password,
      control_server_url
    } = req.body;

    // Validation
    if (!name || !hostname || !ip_address || !ssh_username || !auth_method) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    // Type-check before trim(): a JSON body can carry a number, boolean or
    // object for control_server_url, and calling .trim() on those throws a
    // TypeError — turning a bad request into a generic 500 (same guard as
    // routes/auth.js).
    if (typeof control_server_url !== 'string') {
      return res.status(400).json({ error: 'control_server_url must be a string' });
    }

    if (!control_server_url || control_server_url.trim() === '') {
      return res.status(400).json({ 
        error: 'Control server URL is required. This is the URL where agents will connect back to the control server.' 
      });
    }

    if (auth_method !== 'password' && auth_method !== 'key') {
      return res.status(400).json({ error: 'Invalid auth method' });
    }

    if (auth_method === 'password' && !password) {
      return res.status(400).json({ error: 'Password is required' });
    }

    if (auth_method === 'key' && !private_key) {
      return res.status(400).json({ error: 'Private key is required' });
    }

    // Validate ssh_port before inserting. Without this, values like "abc" or
    // 99999 fail inside Postgres (integer out of range / invalid input syntax),
    // and the route answers with a generic 500 instead of a clear 400.
    const sshPort = Number(ssh_port);
    if (!Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535) {
      return res.status(400).json({ error: 'SSH port must be an integer between 1 and 65535' });
    }

    // Insert machine
    const machineResult = await db.query(`
      INSERT INTO machines 
      (name, hostname, ip_address, ssh_port, ssh_username, status, added_by, control_server_url)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING id, name, hostname, ip_address, ssh_port, status, control_server_url
    `, [name, hostname, ip_address, sshPort, ssh_username, 'installing', req.user.id, control_server_url]);

    const machine = machineResult.rows[0];

    // Store SSH credentials (encrypted with AES-256-GCM via utils/crypto)
    const { encrypt } = require('../utils/crypto');

    // Encrypt sudo password if provided
    let encryptedSudoPassword = null;
    if (requires_sudo && sudo_password) {
      encryptedSudoPassword = encrypt(sudo_password);
    }

    if (auth_method === 'password') {
      const encryptedPassword = encrypt(password);
      await db.query(`
        INSERT INTO ssh_credentials (machine_id, auth_method, encrypted_password, encrypted_sudo_password, requires_sudo)
        VALUES ($1, $2, $3, $4, $5)
      `, [machine.id, auth_method, encryptedPassword, encryptedSudoPassword, requires_sudo]);
    } else {
      const encryptedKey = encrypt(private_key);
      await db.query(`
        INSERT INTO ssh_credentials (machine_id, auth_method, encrypted_private_key, encrypted_sudo_password, requires_sudo)
        VALUES ($1, $2, $3, $4, $5)
      `, [machine.id, auth_method, encryptedKey, encryptedSudoPassword, requires_sudo]);
    }

    // Log audit (record client IP for security tracking)
    await logAudit(req.user.id, machine.id, 'machine_added', { name, hostname, ip_address }, req.ip);

    // Start agent installation in background
    sshInstaller.installAgent(machine.id).catch(err => {
      console.error(`Agent installation failed for machine ${machine.id}:`, err);
    });

    res.status(201).json({
      message: 'Machine added successfully. Agent installation started.',
      machine
    });
  } catch (error) {
    console.error('Error adding machine:', error);
    res.status(500).json({ error: 'Failed to add machine' });
  }
});

// Delete machine (admin only)
router.delete('/:id', requireRole('admin'), async (req, res) => {
  try {
    const { id } = req.params;

    const machineId = parsePositiveIntParam(id);
    if (machineId === null) {
      return res.status(400).json({ error: 'Machine ID must be a positive integer' });
    }

    // Get machine info before deletion
    const machineResult = await db.query(
      'SELECT name FROM machines WHERE id = $1',
      [machineId]
    );

    if (machineResult.rows.length === 0) {
      return res.status(404).json({ error: 'Machine not found' });
    }

    const machineName = machineResult.rows[0].name;

    // Log audit BEFORE deleting (record client IP for security tracking)
    await logAudit(req.user.id, machineId, 'machine_deleted', { name: machineName }, req.ip);

    // Now delete the machine
    await db.query('DELETE FROM machines WHERE id = $1', [machineId]);

    res.json({ message: 'Machine deleted successfully' });
  } catch (error) {
    console.error('Error deleting machine:', error);
    res.status(500).json({ error: 'Failed to delete machine' });
  }
});

// Get machine metrics
router.get('/:id/metrics', async (req, res) => {
  try {
    const { id } = req.params;
    const { type } = req.query;

    const machineId = parsePositiveIntParam(id);
    if (machineId === null) {
      return res.status(400).json({ error: 'Machine ID must be a positive integer' });
    }

    // Clamp limit to a sane range; it is passed as a parameter, never interpolated.
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 1000);

    let query = `
      SELECT metric_type, metric_data, timestamp
      FROM metrics
      WHERE machine_id = $1
    `;
    const params = [machineId];

    if (type) {
      query += ` AND metric_type = $2`;
      params.push(type);
    }

    query += ` ORDER BY timestamp DESC LIMIT $${params.length + 1}`;
    params.push(limit);

    const result = await db.query(query, params);

    res.json({ metrics: result.rows });
  } catch (error) {
    console.error('Error fetching metrics:', error);
    res.status(500).json({ error: 'Failed to fetch metrics' });
  }
});

// Execute action on machine (admin only)
router.post('/:id/action', requireRole('admin'), async (req, res) => {
  try {
    const { id } = req.params;
    const { action, params } = req.body;

    if (!action) {
      return res.status(400).json({ error: 'Action is required' });
    }

    const machineId = parsePositiveIntParam(id);
    if (machineId === null) {
      return res.status(400).json({ error: 'Machine ID must be a positive integer' });
    }

    const result = await agentCommunicator.executeAction(machineId, action, params);

    await logAudit(req.user.id, machineId, 'action_executed', { action, params }, req.ip);

    res.json({ success: true, result });
  } catch (error) {
    console.error('Error executing action:', error);
    res.status(500).json({ error: error.message || 'Failed to execute action' });
  }
});

module.exports = router;

