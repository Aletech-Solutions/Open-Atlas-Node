const express = require('express');
const { getAuditLogs } = require('../utils/audit');
const { requireRole } = require('../middleware/auth');

const router = express.Router();

// Parse an optional integer query parameter. Returns:
//   - undefined when the parameter is absent or empty (filter not applied)
//   - the parsed integer when valid
//   - null when present but not a valid positive integer (caller should 400)
function parseOptionalIntParam(value) {
  if (value === undefined || value === '') return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

// Get audit logs (admin only)
router.get('/', requireRole('admin'), async (req, res) => {
  try {
    const userId = parseOptionalIntParam(req.query.user_id);
    if (userId === null) {
      return res.status(400).json({ error: 'user_id must be a positive integer' });
    }

    const machineId = parseOptionalIntParam(req.query.machine_id);
    if (machineId === null) {
      return res.status(400).json({ error: 'machine_id must be a positive integer' });
    }

    const filters = {
      userId,
      machineId,
      action: req.query.action,
      startDate: req.query.start_date,
      endDate: req.query.end_date,
      limit: parseInt(req.query.limit) || 100
    };

    const logs = await getAuditLogs(filters);

    res.json({ logs });
  } catch (error) {
    console.error('Error fetching audit logs:', error);
    res.status(500).json({ error: 'Failed to fetch audit logs' });
  }
});

module.exports = router;

