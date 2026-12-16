const express = require('express');
const db = require('../database');
const { authenticateAgent, safeEqual } = require('../middleware/auth');
const { notifyMachineStatus, notifyMetrics } = require('../websocket');

const router = express.Router();

/**
 * Parse a positive integer value (e.g. a machine_id from a request body).
 * Returns the parsed number if valid, or null if invalid. Unlike a bare
 * parseInt, fractional strings like "7.9" are rejected instead of silently
 * truncated to 7 — an id must be exactly an integer.
 */
function parsePositiveIntParam(value) {
  const num = Number(value);
  return !Number.isInteger(num) || num <= 0 ? null : num;
}

// Agent heartbeat endpoint
router.post('/heartbeat', authenticateAgent, async (req, res) => {
  try {
    const { system_info, metrics } = req.body;

    // Log received data for debugging
    console.log(`Heartbeat from machine ${req.machine.id}:`);
    console.log('- System Info:', system_info ? 'Present' : 'Missing');
    console.log('- Metrics:', metrics ? 'Present' : 'Missing');

    // Prepare data for JSONB storage.
    // Only write os_info/hardware_info when the heartbeat actually carries them,
    // so a heartbeat without system_info cannot wipe OS/hardware data previously
    // stored by earlier heartbeats (same guard /register already applies).
    // The emptiness check matters too: an empty object ({}) is truthy, and
    // JSON.stringify({}) === '{}' would overwrite stored data with an empty
    // JSON object - a payload that does not really carry the info must not
    // touch the column.
    const hasKeys = (obj) => obj !== null && typeof obj === 'object' && Object.keys(obj).length > 0;
    const osInfo = hasKeys(system_info?.os) ? JSON.stringify(system_info.os) : null;
    const hardwareInfo = hasKeys(system_info?.hardware) ? JSON.stringify(system_info.hardware) : null;

    // Build the UPDATE dynamically: each optional column keeps its own placeholder.
    const setClauses = [
      "status = 'online'",
      'last_seen = CURRENT_TIMESTAMP',
    ];
    const params = [];
    if (osInfo !== null) {
      params.push(osInfo);
      setClauses.push(`os_info = $${params.length}::jsonb`);
    }
    if (hardwareInfo !== null) {
      params.push(hardwareInfo);
      setClauses.push(`hardware_info = $${params.length}::jsonb`);
    }
    setClauses.push('updated_at = CURRENT_TIMESTAMP');
    params.push(req.machine.id);
    const machineIdParam = `$${params.length}`;

    // Update machine status and info
    const result = await db.query(`
      UPDATE machines 
      SET 
        ${setClauses.join(',\n        ')}
      WHERE id = ${machineIdParam}
      RETURNING name, os_info, hardware_info
    `, params);

    if (result.rows.length > 0) {
      const machine = result.rows[0];
      console.log(`✓ Machine ${machine.name} updated successfully`);
      if (system_info?.os) {
        console.log(`  - OS: ${system_info.os.platform} ${system_info.os.distro}`);
      }
      if (system_info?.hardware?.cpu) {
        console.log(`  - CPU: ${system_info.hardware.cpu.brand}`);
      }
      if (system_info?.hardware?.memory) {
        console.log(`  - RAM: ${(system_info.hardware.memory.total / 1024 / 1024 / 1024).toFixed(2)} GB`);
      }

      // Notify connected WebSocket clients that this machine is online
      notifyMachineStatus(req.machine.id, 'online', { name: machine.name });
    }

    // Optionally store metrics
    if (metrics) {
      for (const [metricType, metricData] of Object.entries(metrics)) {
        await db.query(`
          INSERT INTO metrics (machine_id, metric_type, metric_data)
          VALUES ($1, $2, $3)
        `, [req.machine.id, metricType, JSON.stringify(metricData)]);
      }
      console.log(`  - Metrics stored: ${Object.keys(metrics).join(', ')}`);

      // Push live metrics to all connected dashboards
      notifyMetrics(req.machine.id, metrics);
    }

    res.json({ success: true, message: 'Heartbeat received' });
  } catch (error) {
    console.error('Heartbeat error:', error);
    res.status(500).json({ error: 'Failed to process heartbeat' });
  }
});

// Agent registration confirmation
router.post('/register', async (req, res) => {
  try {
    const { machine_id, agent_token, system_info } = req.body;

    console.log(`Agent registration attempt for machine ${machine_id}`);

    if (!machine_id || !agent_token) {
      console.error('Registration failed: Missing required fields');
      return res.status(400).json({ error: 'Missing required fields' });
    }

    // Validate machine_id before it reaches Postgres. Without this, a
    // non-numeric id (e.g. "abc") fails inside Postgres with an
    // "invalid input syntax for type integer" error and the route answers
    // with a generic 500 instead of a clear 400.
    const machineId = parsePositiveIntParam(machine_id);
    if (machineId === null) {
      console.error(`Registration failed: Invalid machine_id '${machine_id}'`);
      return res.status(400).json({ error: 'machine_id must be a positive integer' });
    }

    // Verify the machine exists and token matches
    const checkResult = await db.query(`
      SELECT id, name, agent_token, status
      FROM machines 
      WHERE id = $1
    `, [machineId]);

    if (checkResult.rows.length === 0) {
      console.error(`Registration failed: Machine ${machineId} not found`);
      return res.status(404).json({ error: 'Machine not found' });
    }

    const machine = checkResult.rows[0];

    // Verify agent token matches (constant-time comparison)
    if (!safeEqual(machine.agent_token, agent_token)) {
      console.error(`Registration failed: Invalid agent token for machine ${machineId}`);
      return res.status(403).json({ error: 'Invalid agent token' });
    }

    console.log(`✓ Token verified for machine: ${machine.name}`);

    // Prepare system_info for JSONB storage.
    // The register payload sends a flat osInfo object ({ platform, distro, ... }),
    // while the heartbeat payload nests it under system_info.os. Only write
    // os_info when the agent actually sent one, so a registration without
    // system_info cannot wipe OS data previously stored by heartbeats.
    const osInfoJson = system_info ? JSON.stringify(system_info) : null;

    // Update machine status and info (os_info column only when provided)
    const params = osInfoJson !== null ? [osInfoJson, machineId] : [machineId];
    const result = await db.query(`
      UPDATE machines 
      SET 
        status = 'online',
        ${osInfoJson !== null ? 'os_info = $1::jsonb,' : ''}
        last_seen = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = $${osInfoJson !== null ? 2 : 1}
      RETURNING id, name, status
    `, params);

    // Guard against the machine being deleted between the SELECT above and
    // this UPDATE: an empty result set would make rows[0] undefined and turn
    // a clean race into a TypeError (500). Report it as a 404 instead.
    if (result.rows.length === 0) {
      console.error(`Registration failed: Machine ${machineId} disappeared before update`);
      return res.status(404).json({ error: 'Machine not found' });
    }

    console.log(`✓ Agent registered successfully for machine: ${result.rows[0].name}`);
    if (system_info) {
      console.log(`  - OS: ${system_info.platform} ${system_info.distro}`);
    }

    // Notify connected WebSocket clients that this machine just came online
    notifyMachineStatus(machineId, 'online', { name: result.rows[0].name });

    res.json({ 
      success: true, 
      message: 'Agent registered successfully',
      machine: result.rows[0]
    });
  } catch (error) {
    console.error('Agent registration error:', error);
    res.status(500).json({ error: 'Registration failed' });
  }
});

module.exports = router;

