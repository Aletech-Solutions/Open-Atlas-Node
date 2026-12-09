// Unit tests for the discovery route: verifies that :id and :port route
// parameters are validated as positive integers before reaching Postgres,
// and that valid requests pass through to db.query unchanged.

jest.mock('../../src/database', () => ({
  query: jest.fn(),
}));

jest.mock('../../src/middleware/auth', () => ({
  authenticateToken: (req, _res, next) => next(),
  authenticateAgent: (req, _res, next) => next(),
  requireRole: jest.fn(() => (req, _res, next) => next()),
}));

const db = require('../../src/database');
const router = require('../../src/routes/discovery');

// Minimal express-like response helper (same pattern as audit.test.js).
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

// Finds a handler from the router stack by path and method.
function getHandler(path, method) {
  const layer = router.stack.find(
    (l) => l.route && l.route.path === path && l.route.methods[method]
  );
  if (!layer) throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
  // The handler is wrapped by middleware; take the last one.
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('GET /machines/:id/screens', () => {
  const handler = getHandler('/machines/:id/screens', 'get');

  test('passes valid machine id through to db.query as integer', async () => {
    db.query.mockResolvedValue({ rows: [{ id: 1, screen_id: 's1' }] });

    const req = { params: { id: '42' } };
    const res = makeRes();

    await handler(req, res);

    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('FROM screen_sessions'),
      [42]
    );
    expect(res.body).toEqual({ screens: [{ id: 1, screen_id: 's1' }] });
    expect(res.statusCode).toBeUndefined();
  });

  test('returns 400 when machine id is not a valid integer', async () => {
    const req = { params: { id: 'abc' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'Machine ID must be a positive integer' });
    expect(db.query).not.toHaveBeenCalled();
  });

  test('returns 400 when machine id is zero or negative', async () => {
    const req = { params: { id: '-1' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(db.query).not.toHaveBeenCalled();
  });

  test('returns 500 when db.query throws', async () => {
    db.query.mockRejectedValue(new Error('connection lost'));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const req = { params: { id: '42' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: 'Failed to fetch screen sessions' });

    console.error.mockRestore();
  });
});

describe('GET /machines/:id/ports', () => {
  const handler = getHandler('/machines/:id/ports', 'get');

  test('passes valid machine id through to db.query as integer', async () => {
    db.query.mockResolvedValue({ rows: [{ port: 22, protocol: 'tcp' }] });

    const req = { params: { id: '7' } };
    const res = makeRes();

    await handler(req, res);

    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('FROM open_ports'),
      [7]
    );
    expect(res.body).toEqual({ ports: [{ port: 22, protocol: 'tcp' }] });
    expect(res.statusCode).toBeUndefined();
  });

  test('returns 400 when machine id is not a valid integer', async () => {
    const req = { params: { id: 'not-a-number' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'Machine ID must be a positive integer' });
    expect(db.query).not.toHaveBeenCalled();
  });

  test('returns 500 when db.query throws', async () => {
    db.query.mockRejectedValue(new Error('connection lost'));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const req = { params: { id: '7' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: 'Failed to fetch open ports' });

    console.error.mockRestore();
  });
});

describe('POST /machines/:id/ports/:port/label', () => {
  const handler = getHandler('/machines/:id/ports/:port/label', 'post');

  test('passes valid machine id and port through to db.query as integers', async () => {
    db.query.mockResolvedValue({ rows: [] });

    const req = { params: { id: '7', port: '22' }, body: { label: 'SSH' } };
    const res = makeRes();

    await handler(req, res);

    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO port_labels'),
      [7, 22, 'SSH']
    );
    expect(res.body).toEqual({ success: true, message: 'Port label updated' });
    expect(res.statusCode).toBeUndefined();
  });

  test('returns 400 when machine id is not a valid integer', async () => {
    const req = { params: { id: 'abc', port: '22' }, body: { label: 'SSH' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'Machine ID must be a positive integer' });
    expect(db.query).not.toHaveBeenCalled();
  });

  test('returns 400 when port is not a valid integer', async () => {
    const req = { params: { id: '7', port: 'http' }, body: { label: 'SSH' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'Port must be a positive integer' });
    expect(db.query).not.toHaveBeenCalled();
  });

  test('returns 400 when label is missing', async () => {
    const req = { params: { id: '7', port: '22' }, body: {} };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'Label is required' });
    expect(db.query).not.toHaveBeenCalled();
  });

  test('returns 500 when db.query throws', async () => {
    db.query.mockRejectedValue(new Error('connection lost'));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const req = { params: { id: '7', port: '22' }, body: { label: 'SSH' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: 'Failed to update port label' });

    console.error.mockRestore();
  });
});

describe('DELETE /machines/:id/ports/:port/label', () => {
  const handler = getHandler('/machines/:id/ports/:port/label', 'delete');

  test('passes valid machine id and port through to db.query as integers', async () => {
    db.query.mockResolvedValue({ rows: [] });

    const req = { params: { id: '7', port: '22' } };
    const res = makeRes();

    await handler(req, res);

    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM port_labels'),
      [7, 22]
    );
    expect(res.body).toEqual({ success: true, message: 'Port label deleted' });
    expect(res.statusCode).toBeUndefined();
  });

  test('returns 400 when machine id is not a valid integer', async () => {
    const req = { params: { id: 'abc', port: '22' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'Machine ID must be a positive integer' });
    expect(db.query).not.toHaveBeenCalled();
  });

  test('returns 400 when port is not a valid integer', async () => {
    const req = { params: { id: '7', port: '-5' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'Port must be a positive integer' });
    expect(db.query).not.toHaveBeenCalled();
  });

  test('returns 500 when db.query throws', async () => {
    db.query.mockRejectedValue(new Error('connection lost'));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const req = { params: { id: '7', port: '22' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: 'Failed to delete port label' });

    console.error.mockRestore();
  });
});