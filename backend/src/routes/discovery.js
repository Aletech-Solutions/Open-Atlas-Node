const express = require('express');
const db = require('../database');
const { authenticateAgent, authenticateToken, requireRole } = require('../middleware/auth');

const router = express.Router();

/**
 * Parse a positive integer route parameter.
 * Returns the parsed number if valid, or null if invalid.
 */
function parsePositiveIntParam(value) {
  const num = parseInt(value, 10);
  return isNaN(num) || num <= 0 ? null : num;
}

// Agent reports screen sessions
router.post('/screens', authenticateAgent, async (req, res) => {
  try {
    const { screens } = req.body;
    const machineId = req.machine.id;

    if (!Array.isArray(screens)) {
      return res.status(400).json({ error: 'screens must be an array' });
    }

    // Validate element shapes BEFORE the debug log below touches them: a
    // null/undefined/primitive element would throw a TypeError inside the
    // .map() (a 500) instead of returning a clean 400.
    for (const screen of screens) {
      if (!screen || typeof screen !== 'object' || Array.isArray(screen)) {
        return res.status(400).json({ error: 'Each screen must be an object' });
      }
      if (!screen.screen_id || typeof screen.screen_id !== 'string') {
        return res.status(400).json({ error: 'Each screen must have a non-empty string screen_id' });
      }
    }

    console.log(`✓ Received ${screens.length} screen sessions from machine ${machineId} (${req.machine.name})`);
    if (screens.length > 0) {
      console.log('  Screen sessions:', screens.map(s => `${s.screen_id}.${s.name} (${s.state})`).join(', '));
    }

    // NOTE: do NOT pre-stamp every row's last_seen into the past here. The agent
    // reports the complete set of live sessions on every call, so the DELETE
    // below already removes anything absent from this report. Pre-stamping made
    // every surviving row older than the 2-minute threshold, so each report
    // deleted all of the machine's sessions and the GET handlers (which hide
    // rows older than 5 minutes) never returned any.
    //
    // Lifecycle note: pruning happens only while the same machine keeps
    // reporting. If an agent stops reporting entirely (crash, uninstall), its
    // rows age past the GET handlers' 5-minute window and become invisible,
    // but are not deleted until that machine reports again or its machine row
    // is removed via DELETE /machines/:id. There is no periodic sweep for
    // orphaned rows yet; if one is added it should also cover machines that
    // have gone offline.

    // Insert or update each screen session
    for (const screen of screens) {
      await db.query(`
        INSERT INTO screen_sessions 
        (machine_id, screen_id, name, state, owner_user, started_at, last_seen)
        VALUES ($1, $2, $3, $4, $5, $6, NOW())
        ON CONFLICT (machine_id, screen_id)
        DO UPDATE SET
          name = EXCLUDED.name,
          state = EXCLUDED.state,
          owner_user = EXCLUDED.owner_user,
          started_at = EXCLUDED.started_at,
          last_seen = NOW()
      `, [
        machineId,
        screen.screen_id,
        screen.name || null,
        screen.state || 'unknown',
        screen.user || null,
        screen.started_at || null
      ]);
    }

    // Delete stale sessions (not seen in this update)
    const deleteResult = await db.query(`
      DELETE FROM screen_sessions
      WHERE machine_id = $1 
      AND last_seen < NOW() - INTERVAL '2 minutes'
      RETURNING screen_id
    `, [machineId]);

    if (deleteResult.rows.length > 0) {
      console.log(`Removed ${deleteResult.rows.length} stale screen sessions from machine ${machineId}`);
    }

    res.json({ 
      success: true, 
      received: screens.length,
      removed: deleteResult.rows.length
    });
  } catch (error) {
    console.error('Screen sessions update error:', error);
    res.status(500).json({ error: 'Failed to update screen sessions' });
  }
});

// Agent reports open ports
router.post('/ports', authenticateAgent, async (req, res) => {
  try {
    const { ports } = req.body;
    const machineId = req.machine.id;

    if (!Array.isArray(ports)) {
      return res.status(400).json({ error: 'ports must be an array' });
    }

    // Validate element shapes BEFORE the debug log below touches them: a
    // null/undefined/primitive element would throw a TypeError inside the
    // .map() (a 500) instead of returning a clean 400. The full port-range
    // validation (including the boolean rejection and numeric-string coercion)
    // happens in the normalization loop right after this.
    for (const port of ports) {
      if (!port || typeof port !== 'object' || Array.isArray(port)) {
        return res.status(400).json({ error: 'Each port must be an object' });
      }
    }

    console.log(`✓ Received ${ports.length} open ports from machine ${machineId} (${req.machine.name})`);
    if (ports.length > 0) {
      console.log('  Open ports:', ports.map(p => `${p.port}/${p.protocol} (${p.process})`).join(', '));
    }

    // NOTE: do NOT pre-stamp every row's last_seen into the past here. The agent
    // reports the complete set of live ports on every call, so the DELETE below
    // already removes anything absent from this report. Pre-stamping made every
    // surviving row older than the 2-minute threshold, so each report deleted
    // all of the machine's ports and the GET handlers (which hide rows older
    // than 5 minutes) never returned any.
    //
    // Lifecycle note: same as /screens above - rows of a machine that stops
    // reporting entirely are hidden by the GET handlers after 5 minutes but
    // only deleted when that machine reports again or its machine row is
    // removed; there is no periodic sweep for orphaned rows yet.

    // Validate all ports before any database writes. Without this, values like
    // "abc" or 99999 fail inside Postgres (integer out of range / invalid input
    // syntax), and the route answers with a generic 500 instead of a clear 400.
    // Booleans are rejected explicitly: Number(true) === 1 would otherwise slip
    // through as port 1. Numeric strings ("22") are accepted and coerced; the
    // normalized values built here are exactly what gets inserted below.
    // (Element shape was already validated above, before the debug log.)
    const normalizedPorts = [];
    for (const port of ports) {
      if (typeof port.port === 'boolean') {
        return res.status(400).json({ error: 'Each port must be an integer between 1 and 65535' });
      }
      const portNum = Number(port.port);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
        return res.status(400).json({ error: 'Each port must be an integer between 1 and 65535' });
      }
      normalizedPorts.push({ ...port, port: portNum });
    }

    // Insert or update each port
    for (const port of normalizedPorts) {
      await db.query(`
        INSERT INTO open_ports 
        (machine_id, port, protocol, address, pid, process, owner_user, last_seen)
        VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
        ON CONFLICT (machine_id, port, protocol, address)
        DO UPDATE SET
          pid = EXCLUDED.pid,
          process = EXCLUDED.process,
          owner_user = EXCLUDED.owner_user,
          last_seen = NOW()
      `, [
        machineId,
        port.port,
        port.protocol || 'tcp',
        port.address || '0.0.0.0',
        port.pid || null,
        port.process || null,
        port.user || null
      ]);
    }

    // Delete stale ports (not seen in this update)
    const deleteResult = await db.query(`
      DELETE FROM open_ports
      WHERE machine_id = $1 
      AND last_seen < NOW() - INTERVAL '2 minutes'
      RETURNING port, protocol
    `, [machineId]);

    if (deleteResult.rows.length > 0) {
      console.log(`Removed ${deleteResult.rows.length} stale ports from machine ${machineId}`);
    }

    res.json({ 
      success: true, 
      received: ports.length,
      removed: deleteResult.rows.length
    });
  } catch (error) {
    console.error('Ports update error:', error);
    res.status(500).json({ error: 'Failed to update ports' });
  }
});

// Get screen sessions for a machine
router.get('/machines/:id/screens', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;

    const machineId = parsePositiveIntParam(id);
    if (machineId === null) {
      return res.status(400).json({ error: 'Machine ID must be a positive integer' });
    }

    const result = await db.query(`
      SELECT 
        id, screen_id, name, state, owner_user, 
        started_at, last_seen, created_at
      FROM screen_sessions
      WHERE machine_id = $1
      AND last_seen > NOW() - INTERVAL '5 minutes'
      ORDER BY created_at DESC
    `, [machineId]);

    res.json({ screens: result.rows });
  } catch (error) {
    console.error('Error fetching screen sessions:', error);
    res.status(500).json({ error: 'Failed to fetch screen sessions' });
  }
});

// Get open ports for a machine
router.get('/machines/:id/ports', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;

    const machineId = parsePositiveIntParam(id);
    if (machineId === null) {
      return res.status(400).json({ error: 'Machine ID must be a positive integer' });
    }

    const result = await db.query(`
      SELECT 
        op.id, op.port, op.protocol, op.address, 
        op.pid, op.process, op.owner_user,
        op.last_seen, op.created_at,
        pl.label
      FROM open_ports op
      LEFT JOIN port_labels pl ON op.machine_id = pl.machine_id AND op.port = pl.port
      WHERE op.machine_id = $1
      AND op.last_seen > NOW() - INTERVAL '5 minutes'
      ORDER BY op.port ASC
    `, [machineId]);

    res.json({ ports: result.rows });
  } catch (error) {
    console.error('Error fetching open ports:', error);
    res.status(500).json({ error: 'Failed to fetch open ports' });
  }
});

// Add or update port label
router.post('/machines/:id/ports/:port/label', requireRole('admin'), async (req, res) => {
  try {
    const { id, port } = req.params;
    const { label } = req.body;

    const machineId = parsePositiveIntParam(id);
    if (machineId === null) {
      return res.status(400).json({ error: 'Machine ID must be a positive integer' });
    }

    const portNum = parsePositiveIntParam(port);
    if (portNum === null) {
      return res.status(400).json({ error: 'Port must be a positive integer' });
    }

    // Type-check before trim(): a JSON body can carry a number, boolean or
    // object for `label`, and calling .trim() on those throws a TypeError —
    // turning a bad request into a generic 500 (same guard as routes/auth.js).
    if (typeof label !== 'string') {
      return res.status(400).json({ error: 'Label must be a string' });
    }

    if (!label || label.trim() === '') {
      return res.status(400).json({ error: 'Label is required' });
    }

    await db.query(`
      INSERT INTO port_labels (machine_id, port, label, updated_at)
      VALUES ($1, $2, $3, NOW())
      ON CONFLICT (machine_id, port)
      DO UPDATE SET
        label = EXCLUDED.label,
        updated_at = NOW()
    `, [machineId, portNum, label.trim()]);

    res.json({ success: true, message: 'Port label updated' });
  } catch (error) {
    console.error('Error updating port label:', error);
    res.status(500).json({ error: 'Failed to update port label' });
  }
});

// Delete port label
router.delete('/machines/:id/ports/:port/label', requireRole('admin'), async (req, res) => {
  try {
    const { id, port } = req.params;

    const machineId = parsePositiveIntParam(id);
    if (machineId === null) {
      return res.status(400).json({ error: 'Machine ID must be a positive integer' });
    }

    const portNum = parsePositiveIntParam(port);
    if (portNum === null) {
      return res.status(400).json({ error: 'Port must be a positive integer' });
    }

    await db.query(`
      DELETE FROM port_labels
      WHERE machine_id = $1 AND port = $2
    `, [machineId, portNum]);

    res.json({ success: true, message: 'Port label deleted' });
  } catch (error) {
    console.error('Error deleting port label:', error);
    res.status(500).json({ error: 'Failed to delete port label' });
  }
});

module.exports = router;

