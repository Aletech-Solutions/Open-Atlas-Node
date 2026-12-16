// Unit tests for the agents route: verifies that heartbeat and register
// endpoints broadcast WebSocket notifications so connected dashboards update
// in real time.

jest.mock('../../src/database', () => ({
  query: jest.fn(),
}));

jest.mock('../../src/websocket', () => ({
  notifyMachineStatus: jest.fn(),
  notifyMetrics: jest.fn(),
}));

jest.mock('../../src/middleware/auth', () => ({
  authenticateAgent: jest.fn((req, _res, next) => {
    req.machine = { id: 42, name: 'test-box' };
    next();
  }),
  safeEqual: jest.fn(() => true),
}));

const db = require('../../src/database');
const { notifyMachineStatus, notifyMetrics } = require('../../src/websocket');
const router = require('../../src/routes/agents');

// Minimal express-like helpers to exercise the route handlers without a server.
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

// Finds a route handler by path and method from the exported router stack.
function getHandler(path, method) {
  const layer = router.stack.find(
    (l) => l.route && l.route.path === path && l.route.methods[method]
  );
  if (!layer) throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('POST /agents/heartbeat', () => {
  const handler = getHandler('/heartbeat', 'post');

  test('broadcasts machine_status online after updating the machine', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [{ name: 'test-box', os_info: null, hardware_info: null }] })
      .mockResolvedValue({ rows: [] }); // metrics inserts

    const req = { machine: { id: 42 }, body: {} };
    const res = makeRes();

    await handler(req, res);

    expect(notifyMachineStatus).toHaveBeenCalledWith(42, 'online', { name: 'test-box' });
    expect(notifyMetrics).not.toHaveBeenCalled();
    expect(res.body).toEqual({ success: true, message: 'Heartbeat received' });
  });

  test('broadcasts machine_metrics when metrics are present', async () => {
    const metrics = { cpu: { load: 12.5 }, memory: { usedPercent: 40 } };
    db.query
      .mockResolvedValueOnce({ rows: [{ name: 'test-box', os_info: null, hardware_info: null }] })
      .mockResolvedValue({ rows: [] });

    const req = { machine: { id: 42 }, body: { metrics } };
    const res = makeRes();

    await handler(req, res);

    expect(notifyMachineStatus).toHaveBeenCalledWith(42, 'online', { name: 'test-box' });
    expect(notifyMetrics).toHaveBeenCalledWith(42, metrics);
  });

  test('does not broadcast when the machine row is missing', async () => {
    db.query.mockResolvedValue({ rows: [] });

    const req = { machine: { id: 99 }, body: {} };
    const res = makeRes();

    await handler(req, res);

    expect(notifyMachineStatus).not.toHaveBeenCalled();
    expect(notifyMetrics).not.toHaveBeenCalled();
  });

  test('does not overwrite os_info/hardware_info when system_info is missing', async () => {
    db.query.mockResolvedValue({ rows: [{ name: 'test-box', os_info: null, hardware_info: null }] });

    const req = { machine: { id: 42 }, body: {} };
    const res = makeRes();

    await handler(req, res);

    // The UPDATE must not touch the optional columns at all. (RETURNING still
    // names them, so check only the SET clause.)
    const updateCall = db.query.mock.calls[0];
    const setClause = updateCall[0].split('WHERE')[0];
    expect(setClause).not.toContain('os_info');
    expect(setClause).not.toContain('hardware_info');
    expect(updateCall[1]).toEqual([42]);
    expect(res.body).toEqual({ success: true, message: 'Heartbeat received' });
  });

  test('stores os_info and hardware_info when system_info is provided', async () => {
    db.query.mockResolvedValue({ rows: [{ name: 'test-box', os_info: null, hardware_info: null }] });

    const systemInfo = {
      os: { platform: 'linux', distro: 'ubuntu' },
      hardware: { cpu: { brand: 'TestCPU' } },
    };
    const req = { machine: { id: 42 }, body: { system_info: systemInfo } };
    const res = makeRes();

    await handler(req, res);

    // The UPDATE must include both optional columns with their JSON payloads.
    const updateCall = db.query.mock.calls[0];
    expect(updateCall[0]).toContain('os_info = $1::jsonb');
    expect(updateCall[0]).toContain('hardware_info = $2::jsonb');
    expect(JSON.parse(updateCall[1][0])).toEqual(systemInfo.os);
    expect(JSON.parse(updateCall[1][1])).toEqual(systemInfo.hardware);
    expect(updateCall[1][2]).toBe(42);
    expect(res.body).toEqual({ success: true, message: 'Heartbeat received' });
  });

  test('stores only os_info when hardware info is missing', async () => {
    db.query.mockResolvedValue({ rows: [{ name: 'test-box', os_info: null, hardware_info: null }] });

    const systemInfo = { os: { platform: 'linux', distro: 'ubuntu' } };
    const req = { machine: { id: 42 }, body: { system_info: systemInfo } };
    const res = makeRes();

    await handler(req, res);

    // The UPDATE must include os_info but leave hardware_info untouched.
    const updateCall = db.query.mock.calls[0];
    const setClause = updateCall[0].split('WHERE')[0];
    expect(setClause).toContain('os_info = $1::jsonb');
    expect(setClause).not.toContain('hardware_info');
    expect(JSON.parse(updateCall[1][0])).toEqual(systemInfo.os);
    expect(updateCall[1][1]).toBe(42);
  });

  test('does not overwrite os_info/hardware_info when system_info carries empty objects', async () => {
    db.query.mockResolvedValue({ rows: [{ name: 'test-box', os_info: null, hardware_info: null }] });

    // Empty objects are truthy, but they do not really carry the info: writing
    // JSON.stringify({}) would wipe stored data with an empty JSON object.
    const req = { machine: { id: 42 }, body: { system_info: { os: {}, hardware: {} } } };
    const res = makeRes();

    await handler(req, res);

    const updateCall = db.query.mock.calls[0];
    const setClause = updateCall[0].split('WHERE')[0];
    expect(setClause).not.toContain('os_info');
    expect(setClause).not.toContain('hardware_info');
    expect(updateCall[1]).toEqual([42]);
  });
});

describe('POST /agents/register', () => {
  const handler = getHandler('/register', 'post');

  test('broadcasts machine_status online after successful registration', async () => {
    db.query
      .mockResolvedValueOnce({
        rows: [{ id: 7, name: 'new-box', agent_token: 'tok', status: 'installing' }],
      })
      .mockResolvedValueOnce({
        rows: [{ id: 7, name: 'new-box', status: 'online' }],
      });

    const req = { body: { machine_id: 7, agent_token: 'tok', system_info: null } };
    const res = makeRes();

    await handler(req, res);

    expect(notifyMachineStatus).toHaveBeenCalledWith(7, 'online', { name: 'new-box' });
    expect(res.body.success).toBe(true);
  });

  test('does not broadcast when machine is not found', async () => {
    db.query.mockResolvedValue({ rows: [] });

    const req = { body: { machine_id: 999, agent_token: 'tok' } };
    const res = makeRes();

    await handler(req, res);

    expect(notifyMachineStatus).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(404);
  });

  test('stores os_info when system_info is provided', async () => {
    db.query
      .mockResolvedValueOnce({
        rows: [{ id: 7, name: 'new-box', agent_token: 'tok', status: 'installing' }],
      })
      .mockResolvedValueOnce({
        rows: [{ id: 7, name: 'new-box', status: 'online' }],
      });

    const systemInfo = { platform: 'linux', distro: 'ubuntu', release: '24.04' };
    const req = { body: { machine_id: 7, agent_token: 'tok', system_info: systemInfo } };
    const res = makeRes();

    await handler(req, res);

    // The UPDATE must include the os_info column and pass the JSON payload.
    const updateCall = db.query.mock.calls[1];
    expect(updateCall[0]).toContain('os_info = $1::jsonb');
    expect(JSON.parse(updateCall[1][0])).toEqual(systemInfo);
    expect(res.body.success).toBe(true);
  });

  test('does not overwrite os_info when system_info is missing', async () => {
    db.query
      .mockResolvedValueOnce({
        rows: [{ id: 7, name: 'new-box', agent_token: 'tok', status: 'installing' }],
      })
      .mockResolvedValueOnce({
        rows: [{ id: 7, name: 'new-box', status: 'online' }],
      });

    const req = { body: { machine_id: 7, agent_token: 'tok' } };
    const res = makeRes();

    await handler(req, res);

    // The UPDATE must not touch the os_info column at all.
    const updateCall = db.query.mock.calls[1];
    expect(updateCall[0]).not.toContain('os_info');
    expect(updateCall[1]).toEqual([7]);
    expect(res.body.success).toBe(true);
  });

  test.each([
    ['a non-numeric id', 'abc'],
    ['id zero', '0'],
    ['a negative id', '-1'],
    ['a fractional id', '7.9'],
  ])('returns 400 for %s without touching the database', async (_name, machineId) => {
    const req = { body: { machine_id: machineId, agent_token: 'tok' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'machine_id must be a positive integer' });
    expect(db.query).not.toHaveBeenCalled();
    expect(notifyMachineStatus).not.toHaveBeenCalled();
  });

  test('coerces a numeric-string machine_id to an integer for the queries', async () => {
    db.query
      .mockResolvedValueOnce({
        rows: [{ id: 7, name: 'new-box', agent_token: 'tok', status: 'installing' }],
      })
      .mockResolvedValueOnce({
        rows: [{ id: 7, name: 'new-box', status: 'online' }],
      });

    const req = { body: { machine_id: '7', agent_token: 'tok' } };
    const res = makeRes();

    await handler(req, res);

    // Both the SELECT and the UPDATE must receive the integer 7, not "7".
    expect(db.query.mock.calls[0][1]).toEqual([7]);
    expect(db.query.mock.calls[1][1]).toEqual([7]);
    expect(notifyMachineStatus).toHaveBeenCalledWith(7, 'online', { name: 'new-box' });
    expect(res.body.success).toBe(true);
  });

  test('returns 404 when the machine disappears between SELECT and UPDATE', async () => {
    // Race condition: the machine row is deleted after the token check but
    // before the UPDATE runs. The UPDATE returns zero rows; without a guard
    // this used to throw a TypeError on rows[0].name (a 500).
    db.query
      .mockResolvedValueOnce({
        rows: [{ id: 7, name: 'new-box', agent_token: 'tok', status: 'installing' }],
      })
      .mockResolvedValueOnce({ rows: [] });

    const req = { body: { machine_id: 7, agent_token: 'tok' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: 'Machine not found' });
    expect(notifyMachineStatus).not.toHaveBeenCalled();
  });
});