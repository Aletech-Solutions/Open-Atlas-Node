const express = require('express');
const { Client } = require('ssh2');
// NOTE: no local PTY here. Terminal sessions are remote shells over SSH
// (conn.shell() below); node-pty was imported but never used, and as a native
// module it forced python3/make/g++ into the Docker build for nothing.
const db = require('../database');
const { logAudit } = require('../utils/audit');
const { decrypt } = require('../utils/crypto');
const crypto = require('crypto');

const router = express.Router();
const activeSessions = new Map(); // sessionId -> { conn, stream, machineId, userId, createdAt }

/**
 * Parse a positive integer route parameter.
 * Returns the parsed number if valid, or null if invalid.
 */
function parsePositiveIntParam(value) {
  const num = parseInt(value, 10);
  return isNaN(num) || num <= 0 ? null : num;
}

// Verify a terminal session belongs to the authenticated user and return it.
// Sessions are bound to the user who created them; the sessionId alone is not
// sufficient to access another user's shell.
function getOwnedSession(req, res) {
  const { sessionId } = req.params;
  const session = activeSessions.get(sessionId);

  if (!session) {
    res.status(404).json({ error: 'Session not found' });
    return null;
  }

  if (session.userId !== req.user.id) {
    console.warn(`Terminal session access denied: user ${req.user.id} attempted to access session of user ${session.userId}`);
    res.status(403).json({ error: 'Access denied' });
    return null;
  }

  return session;
}

// Cleanup old sessions every 5 minutes. The interval is unref'd so it does not
// keep the process (or a test run) alive on its own.
const cleanupInterval = setInterval(() => {
  const now = Date.now();
  const maxAge = 60 * 60 * 1000; // 1 hour
  
  activeSessions.forEach((session, sessionId) => {
    if (now - session.createdAt.getTime() > maxAge) {
      console.log(`Cleaning up old terminal session: ${sessionId}`);
      try {
        session.stream.end();
        session.conn.end();
      } catch (err) {
        console.error('Error cleaning up session:', err);
      }
      activeSessions.delete(sessionId);
    }
  });
}, 5 * 60 * 1000);
cleanupInterval.unref();

// Create SSH terminal session
router.post('/create/:machineId', async (req, res) => {
  try {
    const { machineId } = req.params;

    // Validate the machine id before it reaches Postgres. Without this, a
    // non-numeric id (e.g. /create/abc) fails inside Postgres with an
    // "invalid input syntax for type integer" error and the route answers
    // with a generic 500 instead of a clear 400.
    const machineIdNum = parsePositiveIntParam(machineId);
    if (machineIdNum === null) {
      return res.status(400).json({ error: 'Machine ID must be a positive integer' });
    }

    // Get machine details
    const result = await db.query(`
      SELECT m.*, sc.auth_method, sc.encrypted_password, sc.encrypted_private_key
      FROM machines m
      LEFT JOIN ssh_credentials sc ON m.id = sc.machine_id
      WHERE m.id = $1
    `, [machineIdNum]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Machine not found' });
    }

    const machine = result.rows[0];
    
    // Check if machine credentials exist
    if (!machine.auth_method) {
      return res.status(400).json({ error: 'No SSH credentials configured for this machine' });
    }
    
    const sessionId = crypto.randomBytes(16).toString('hex');

    // Decrypt credentials
    const credentials = decryptCredentials(machine);
    
    if (!credentials.password && !credentials.privateKey) {
      return res.status(400).json({ error: 'Failed to decrypt SSH credentials' });
    }

    // Create SSH connection with Promise
    const conn = new Client();
    let responseHandled = false;

    const config = {
      host: machine.ip_address,
      port: machine.ssh_port,
      username: machine.ssh_username,
      readyTimeout: 30000
    };

    if (machine.auth_method === 'password') {
      config.password = credentials.password;
    } else {
      config.privateKey = credentials.privateKey;
    }

    conn.on('ready', () => {
      conn.shell({ term: 'xterm-256color' }, (err, stream) => {
        if (err) {
          console.error('SSH shell error:', err);
          conn.end();
          if (!responseHandled) {
            responseHandled = true;
            return res.status(500).json({ error: 'Failed to create shell' });
          }
          return;
        }

        activeSessions.set(sessionId, { 
          conn, 
          stream, 
          machineId: machineIdNum,
          userId: req.user.id,
          createdAt: new Date()
        });

        // Setup stream error handling
        stream.on('error', (streamErr) => {
          console.error('Stream error:', streamErr);
          if (activeSessions.has(sessionId)) {
            const session = activeSessions.get(sessionId);
            session.conn.end();
            activeSessions.delete(sessionId);
          }
        });

        stream.on('close', () => {
          console.log(`Terminal session ${sessionId} closed`);
          if (activeSessions.has(sessionId)) {
            const session = activeSessions.get(sessionId);
            session.conn.end();
            activeSessions.delete(sessionId);
          }
        });

        // Log audit (record client IP for security tracking)
        logAudit(req.user.id, machineIdNum, 'terminal_session_created', {}, req.ip).catch(err => {
          console.error('Audit log error:', err);
        });

        if (!responseHandled) {
          responseHandled = true;
          res.json({ 
            sessionId,
            message: 'Terminal session created'
          });
        }
      });
    });

    conn.on('error', (err) => {
      console.error('SSH connection error:', err);
      if (!responseHandled) {
        responseHandled = true;
        res.status(500).json({ 
          error: 'SSH connection failed',
          details: err.message 
        });
      }
    });

    conn.on('close', () => {
      if (activeSessions.has(sessionId)) {
        activeSessions.delete(sessionId);
      }
    });

    conn.connect(config);

  } catch (error) {
    console.error('Terminal creation error:', error);
    res.status(500).json({ error: 'Failed to create terminal session' });
  }
});

// Send command to terminal
router.post('/write/:sessionId', (req, res) => {
  try {
    const session = getOwnedSession(req, res);
    if (!session) return;

    const { data } = req.body;

    if (typeof data !== 'string') {
      return res.status(400).json({ error: 'data must be a string' });
    }

    session.stream.write(data);

    res.json({ success: true });
  } catch (error) {
    console.error('Terminal write error:', error);
    res.status(500).json({ error: 'Failed to write to terminal' });
  }
});

// Read from terminal (SSE)
router.get('/read/:sessionId', (req, res) => {
  try {
    const session = getOwnedSession(req, res);
    if (!session) return;

    // Setup SSE
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no'); // Disable nginx buffering
    
    // Send initial connection message
    res.write(`data: ${JSON.stringify({ type: 'connected', sessionId: req.params.sessionId })}\n\n`);

    // Data handler
    const dataHandler = (data) => {
      try {
        res.write(`data: ${JSON.stringify({ data: data.toString('base64') })}\n\n`);
      } catch (err) {
        console.error('Error writing SSE data:', err);
      }
    };

    // Close handler
    const closeHandler = () => {
      try {
        res.write(`data: ${JSON.stringify({ type: 'close' })}\n\n`);
        res.end();
      } catch (err) {
        console.error('Error closing SSE:', err);
      }
    };

    // Error handler
    const errorHandler = (err) => {
      console.error('Stream error in SSE:', err);
      try {
        res.write(`data: ${JSON.stringify({ type: 'error', message: err.message })}\n\n`);
        res.end();
      } catch (writeErr) {
        console.error('Error writing SSE error:', writeErr);
      }
    };

    session.stream.on('data', dataHandler);
    session.stream.on('close', closeHandler);
    session.stream.on('error', errorHandler);

    // Keep-alive ping every 30 seconds
    const keepAliveInterval = setInterval(() => {
      try {
        res.write(`:ping\n\n`);
      } catch (err) {
        console.error('Keep-alive error:', err);
        clearInterval(keepAliveInterval);
      }
    }, 30000);

    // Client disconnected
    req.on('close', () => {
      console.log(`SSE client disconnected for session ${req.params.sessionId}`);
      clearInterval(keepAliveInterval);
      session.stream.removeListener('data', dataHandler);
      session.stream.removeListener('close', closeHandler);
      session.stream.removeListener('error', errorHandler);
    });

  } catch (error) {
    console.error('Terminal read error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to read from terminal' });
    }
  }
});

// Close terminal session
router.delete('/:sessionId', async (req, res) => {
  try {
    const session = getOwnedSession(req, res);
    if (!session) return;

    session.stream.end();
    session.conn.end();
    
    await logAudit(req.user.id, session.machineId, 'terminal_session_closed', {}, req.ip);
    
    activeSessions.delete(req.params.sessionId);

    res.json({ message: 'Terminal session closed' });
  } catch (error) {
    console.error('Terminal close error:', error);
    res.status(500).json({ error: 'Failed to close terminal session' });
  }
});

// Resize terminal
router.post('/resize/:sessionId', (req, res) => {
  try {
    const session = getOwnedSession(req, res);
    if (!session) return;

    const { rows, cols } = req.body;

    if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows <= 0 || cols <= 0 || rows > 500 || cols > 500) {
      return res.status(400).json({ error: 'rows and cols must be positive integers' });
    }

    session.stream.setWindow(rows, cols);

    res.json({ success: true });
  } catch (error) {
    console.error('Terminal resize error:', error);
    res.status(500).json({ error: 'Failed to resize terminal' });
  }
});

function decryptCredentials(machine) {
  const credentials = {};

  if (machine.auth_method === 'password' && machine.encrypted_password) {
    credentials.password = decrypt(machine.encrypted_password);
  }

  if (machine.auth_method === 'key' && machine.encrypted_private_key) {
    credentials.privateKey = decrypt(machine.encrypted_private_key);
  }

  return credentials;
}

module.exports = router;

