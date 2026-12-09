// Unit tests for the audit route: verifies that integer query-parameter
// filters (user_id, machine_id) are validated before reaching Postgres, and
// that valid requests pass through to getAuditLogs unchanged.

jest.mock('../../src/database', () => ({
  query: jest.fn(),
}));

jest.mock('../../src/utils/audit', () => ({
  getAuditLogs: jest.fn(),
  logAudit: jest.fn(),
}));

jest.mock('../../src/middleware/auth', () => ({
  requireRole: jest.fn(() => (req, _res, next) => next()),
}));

const { getAuditLogs } = require('../../src/utils/audit');
const router = require('../../src/routes/audit');

// Minimal express-like response helper (same pattern as agents.test.js).
function makeRes() {
  const res = { statusCode: undefined, body: undefined };
  res.status = jest.fn((code) => {
    res.statusCode = code;
    return res;
  });
  res.json = jest.fn((body) => {
    res.body = body;
    return res;
  });
  return res;
}

// Finds the GET / handler from the router stack.
function getHandler() {
  const layer = router.stack.find(
    (l) => l.route && l.route.path === '/' && l.route.methods.get
  );
  if (!layer) throw new Error('Route GET / not found');
  // The handler is wrapped by requireRole middleware; take the last one.
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('GET /audit', () => {
  const handler = getHandler();

  test('passes valid integer filters through to getAuditLogs', async () => {
    getAuditLogs.mockResolvedValue([{ id: 1, action: 'login' }]);

    const req = { query: { user_id: '7', machine_id: '42', limit: '50' } };
    const res = makeRes();

    await handler(req, res);

    expect(getAuditLogs).toHaveBeenCalledWith({
      userId: 7,
      machineId: 42,
      action: undefined,
      startDate: undefined,
      endDate: undefined,
      limit: 50,
    });
    expect(res.body).toEqual({ logs: [{ id: 1, action: 'login' }] });
    expect(res.statusCode).toBeUndefined();
  });

  test('omits user_id and machine_id when not provided', async () => {
    getAuditLogs.mockResolvedValue([]);

    const req = { query: {} };
    const res = makeRes();

    await handler(req, res);

    expect(getAuditLogs).toHaveBeenCalledWith(
      expect.objectContaining({ userId: undefined, machineId: undefined })
    );
  });

  test('omits user_id and machine_id when provided as empty strings', async () => {
    getAuditLogs.mockResolvedValue([]);

    const req = { query: { user_id: '', machine_id: '' } };
    const res = makeRes();

    await handler(req, res);

    expect(getAuditLogs).toHaveBeenCalledWith(
      expect.objectContaining({ userId: undefined, machineId: undefined })
    );
  });

  test('returns 400 when user_id is not a valid integer', async () => {
    const req = { query: { user_id: 'abc' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'user_id must be a positive integer' });
    expect(getAuditLogs).not.toHaveBeenCalled();
  });

  test('returns 400 when machine_id is not a valid integer', async () => {
    const req = { query: { machine_id: '12.5' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'machine_id must be a positive integer' });
    expect(getAuditLogs).not.toHaveBeenCalled();
  });

  test('returns 400 when user_id is zero or negative', async () => {
    const req = { query: { user_id: '-1' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(getAuditLogs).not.toHaveBeenCalled();
  });

  test('returns 500 when getAuditLogs throws', async () => {
    getAuditLogs.mockRejectedValue(new Error('connection lost'));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const req = { query: {} };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: 'Failed to fetch audit logs' });

    console.error.mockRestore();
  });
});
