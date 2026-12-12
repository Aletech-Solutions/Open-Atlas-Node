// Unit tests for the machines route: verifies that :id route parameters are
// validated as positive integers before reaching Postgres, and that valid
// requests pass through to db.query unchanged.

jest.mock('../../src/database', () => ({
  query: jest.fn(),
}));

jest.mock('../../src/middleware/auth', () => ({
  requireRole: jest.fn(() => (req, _res, next) => next()),
}));

jest.mock('../../src/services/ssh-installer', () => ({
  installAgent: jest.fn(() => Promise.resolve({ success: true })),
}));

jest.mock('../../src/services/agent-communicator', () => ({
  executeAction: jest.fn(),
}));

jest.mock('../../src/utils/crypto', () => ({
  encrypt: jest.fn((value) => `encrypted:${value}`),
  decrypt: jest.fn((value) => value),
}));

jest.mock('../../src/utils/audit', () => ({
  logAudit: jest.fn(),
  getAuditLogs: jest.fn(),
}));

const db = require('../../src/database');
const { logAudit } = require('../../src/utils/audit');
const agentCommunicator = require('../../src/services/agent-communicator');
const router = require('../../src/routes/machines');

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

describe('GET /machines', () => {
  const handler = getHandler('/', 'get');

  test('includes control_server_url in the SELECT so it is returned to the client', async () => {
    db.query.mockResolvedValue({ rows: [{ id: 1, name: 'box-a', control_server_url: 'http://192.168.0.10:5000' }] });

    const req = {};
    const res = makeRes();

    await handler(req, res);

    const [sql] = db.query.mock.calls[0];
    expect(sql).toContain('m.control_server_url');
    expect(res.body.machines[0].control_server_url).toBe('http://192.168.0.10:5000');
  });

  test('returns the list of machines', async () => {
    db.query.mockResolvedValue({ rows: [{ id: 1 }, { id: 2 }] });

    const req = {};
    const res = makeRes();

    await handler(req, res);

    expect(res.body).toEqual({ machines: [{ id: 1 }, { id: 2 }] });
  });

  test('returns 500 when db.query throws', async () => {
    db.query.mockRejectedValue(new Error('connection lost'));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const req = {};
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: 'Failed to fetch machines' });

    console.error.mockRestore();
  });
});

describe('GET /machines/:id', () => {
  const handler = getHandler('/:id', 'get');

  test('passes a valid machine id through to db.query', async () => {
    db.query.mockResolvedValue({ rows: [{ id: 42, name: 'test-box' }] });

    const req = { params: { id: '42' } };
    const res = makeRes();

    await handler(req, res);

    expect(db.query).toHaveBeenCalledTimes(1);
    const [sql, params] = db.query.mock.calls[0];
    expect(sql).toContain('WHERE m.id = $1');
    expect(params).toEqual([42]);
    expect(res.body).toEqual({ machine: { id: 42, name: 'test-box' } });
  });

  test('returns 400 when id is not a number', async () => {
    const req = { params: { id: 'abc' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'Machine ID must be a positive integer' });
    expect(db.query).not.toHaveBeenCalled();
  });

  test('returns 400 when id is zero', async () => {
    const req = { params: { id: '0' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(db.query).not.toHaveBeenCalled();
  });

  test('returns 400 when id is negative', async () => {
    const req = { params: { id: '-5' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(db.query).not.toHaveBeenCalled();
  });

  test('truncates a float id to its integer part (parseInt semantics)', async () => {
    // parseInt('12.5') === 12, matching the discovery route helper behavior.
    db.query.mockResolvedValue({ rows: [] });

    const req = { params: { id: '12.5' } };
    const res = makeRes();

    await handler(req, res);

    expect(db.query).toHaveBeenCalledTimes(1);
    expect(db.query.mock.calls[0][1]).toEqual([12]);
  });

  test('returns 404 when machine does not exist', async () => {
    db.query.mockResolvedValue({ rows: [] });

    const req = { params: { id: '999' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: 'Machine not found' });
  });

  test('returns 500 when db.query throws', async () => {
    db.query.mockRejectedValue(new Error('connection lost'));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const req = { params: { id: '1' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: 'Failed to fetch machine' });

    console.error.mockRestore();
  });

  test('includes control_server_url in the SELECT so it is returned to the client', async () => {
    db.query.mockResolvedValue({ rows: [{ id: 42, name: 'test-box', control_server_url: 'http://192.168.0.10:5000' }] });

    const req = { params: { id: '42' } };
    const res = makeRes();

    await handler(req, res);

    const [sql] = db.query.mock.calls[0];
    expect(sql).toContain('m.control_server_url');
    expect(res.body.machine.control_server_url).toBe('http://192.168.0.10:5000');
  });
});

describe('GET /machines/:id/debug', () => {
  const handler = getHandler('/:id/debug', 'get');

  test('passes a valid machine id through to all debug queries', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [{ id: 42, name: 'test-box' }] }) // machine
      .mockResolvedValueOnce({ rows: [] }) // audit logs
      .mockResolvedValueOnce({ rows: [] }) // metrics
      .mockResolvedValueOnce({ rows: [] }); // installation logs

    const req = { params: { id: '42' }, user: { id: 1, role: 'admin' } };
    const res = makeRes();

    await handler(req, res);

    expect(db.query).toHaveBeenCalledTimes(4);
    for (const [sql, params] of db.query.mock.calls) {
      expect(params).toEqual([42]);
    }
    expect(res.body).toEqual({
      machine: { id: 42, name: 'test-box' },
      audit_logs: [],
      recent_metrics: [],
      installation_logs: [],
      has_agent_data: false,
    });
  });

  test('returns 400 when id is not a number', async () => {
    const req = { params: { id: 'abc' }, user: { id: 1, role: 'admin' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'Machine ID must be a positive integer' });
    expect(db.query).not.toHaveBeenCalled();
  });

  test('returns 404 when machine does not exist', async () => {
    db.query.mockResolvedValue({ rows: [] });

    const req = { params: { id: '999' }, user: { id: 1, role: 'admin' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: 'Machine not found' });
  });

  test('does not select agent_token (must never appear in an API response)', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [{ id: 42, name: 'test-box', status: 'online' }] })
      .mockResolvedValue({ rows: [] });

    const req = { params: { id: '42' }, user: { id: 1, role: 'admin' } };
    const res = makeRes();

    await handler(req, res);

    const [machineSql] = db.query.mock.calls[0];
    // The machine query must list columns explicitly and must not use a
    // wildcard or name the agent_token column.
    expect(machineSql).not.toMatch(/SELECT\s+\*/i);
    expect(machineSql).not.toContain('agent_token');

    // Pin the exact selected column set: parse the SELECT list (between
    // SELECT and FROM) and compare against the expected columns, so a typo'd
    // or missing column fails even if the word appears elsewhere in the SQL.
    const selectList = machineSql.match(/SELECT\s+([\s\S]+?)\s+FROM/i);
    expect(selectList).not.toBeNull();
    const selectedColumns = selectList[1]
      .split(',')
      .map((part) => part.trim().replace(/^m\./, '').trim())
      .filter(Boolean)
      .sort();
    expect(selectedColumns).toEqual([
      'agent_port',
      'created_at',
      'hardware_info',
      'hostname',
      'id',
      'ip_address',
      'last_seen',
      'name',
      'os_info',
      'ssh_port',
      'ssh_username',
      'status',
      'updated_at',
    ]);

    // Sanity: the fields the debug modal actually reads are still selected.
    for (const col of ['status', 'ip_address', 'ssh_port', 'ssh_username', 'agent_port', 'last_seen']) {
      expect(machineSql).toContain(col);
    }
  });
});

describe('DELETE /machines/:id', () => {
  const handler = getHandler('/:id', 'delete');

  test('passes a valid machine id through and logs audit with client IP', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [{ name: 'test-box' }] }) // SELECT name
      .mockResolvedValueOnce({ rows: [] }); // DELETE

    const req = { params: { id: '42' }, user: { id: 1, role: 'admin' }, ip: '192.168.0.50' };
    const res = makeRes();

    await handler(req, res);

    expect(logAudit).toHaveBeenCalledWith(1, 42, 'machine_deleted', { name: 'test-box' }, '192.168.0.50');
    expect(db.query).toHaveBeenCalledTimes(2);
    expect(db.query.mock.calls[1][1]).toEqual([42]);
    expect(res.body).toEqual({ message: 'Machine deleted successfully' });
  });

  test('returns 400 when id is not a number', async () => {
    const req = { params: { id: 'abc' }, user: { id: 1, role: 'admin' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(db.query).not.toHaveBeenCalled();
    expect(logAudit).not.toHaveBeenCalled();
  });

  test('returns 404 when machine does not exist', async () => {
    db.query.mockResolvedValue({ rows: [] });

    const req = { params: { id: '999' }, user: { id: 1, role: 'admin' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(404);
    expect(logAudit).not.toHaveBeenCalled();
  });
});

describe('GET /machines/:id/metrics', () => {
  const handler = getHandler('/:id/metrics', 'get');

  test('passes a valid machine id through to db.query', async () => {
    db.query.mockResolvedValue({ rows: [{ metric_type: 'cpu', metric_data: {} }] });

    const req = { params: { id: '42' }, query: {} };
    const res = makeRes();

    await handler(req, res);

    expect(db.query).toHaveBeenCalledTimes(1);
    const [sql, params] = db.query.mock.calls[0];
    expect(sql).toContain('WHERE machine_id = $1');
    expect(params[0]).toBe(42);
    expect(res.body).toEqual({ metrics: [{ metric_type: 'cpu', metric_data: {} }] });
  });

  test('returns 400 when id is not a number', async () => {
    const req = { params: { id: 'abc' }, query: {} };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(db.query).not.toHaveBeenCalled();
  });

  test('returns 400 when id is zero or negative', async () => {
    const req = { params: { id: '-1' }, query: {} };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe('POST /machines/:id/action', () => {
  const handler = getHandler('/:id/action', 'post');

  test('passes a valid machine id through to agentCommunicator', async () => {
    agentCommunicator.executeAction.mockResolvedValue({ ok: true });

    const req = {
      params: { id: '42' },
      body: { action: 'reboot' },
      user: { id: 1, role: 'admin' },
      ip: '192.168.0.50',
    };
    const res = makeRes();

    await handler(req, res);

    expect(agentCommunicator.executeAction).toHaveBeenCalledWith(42, 'reboot', undefined);
    expect(logAudit).toHaveBeenCalledWith(1, 42, 'action_executed', { action: 'reboot', params: undefined }, '192.168.0.50');
    expect(res.body).toEqual({ success: true, result: { ok: true } });
  });

  test('returns 400 when action is missing', async () => {
    const req = {
      params: { id: '42' },
      body: {},
      user: { id: 1, role: 'admin' },
    };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(agentCommunicator.executeAction).not.toHaveBeenCalled();
  });

  test('returns 400 when id is not a number', async () => {
    const req = {
      params: { id: 'abc' },
      body: { action: 'reboot' },
      user: { id: 1, role: 'admin' },
    };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(agentCommunicator.executeAction).not.toHaveBeenCalled();
  });

  test('returns 500 when agentCommunicator throws', async () => {
    agentCommunicator.executeAction.mockRejectedValue(new Error('Machine not found'));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const req = {
      params: { id: '42' },
      body: { action: 'reboot' },
      user: { id: 1, role: 'admin' },
    };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: 'Machine not found' });

    console.error.mockRestore();
  });
});

describe('POST /machines', () => {
  const handler = getHandler('/', 'post');

  const validBody = {
    name: 'test-box',
    hostname: 'test-box.local',
    ip_address: '192.168.0.50',
    ssh_username: 'admin',
    auth_method: 'password',
    password: 'secret123',
    control_server_url: 'http://192.168.0.10:5000',
  };

  function makeReq(body) {
    return { body, user: { id: 1, role: 'admin' }, ip: '192.168.0.50' };
  }

  test('inserts the machine with a validated ssh_port and starts installation', async () => {
    const sshInstaller = require('../../src/services/ssh-installer');
    db.query
      .mockResolvedValueOnce({ rows: [{ id: 42, name: 'test-box' }] }) // INSERT machines
      .mockResolvedValue({ rows: [] }); // INSERT ssh_credentials

    const res = makeRes();

    await handler(makeReq(validBody), res);

    expect(res.statusCode).toBe(201);
    expect(db.query).toHaveBeenCalledTimes(2);
    const [insertSql, insertParams] = db.query.mock.calls[0];
    expect(insertSql).toContain('INSERT INTO machines');
    // ssh_port defaults to 22 when the client omits it.
    expect(insertParams).toEqual([
      'test-box', 'test-box.local', '192.168.0.50', 22, 'admin',
      'installing', 1, 'http://192.168.0.10:5000',
    ]);
    expect(sshInstaller.installAgent).toHaveBeenCalledWith(42);
  });

  test('passes an explicit ssh_port through as a number', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [{ id: 43, name: 'test-box' }] })
      .mockResolvedValue({ rows: [] });

    const res = makeRes();

    await handler(makeReq({ ...validBody, ssh_port: '2222' }), res);

    expect(res.statusCode).toBe(201);
    expect(db.query.mock.calls[0][1][3]).toBe(2222);
  });

  test.each([
    ['a non-numeric port', 'abc'],
    ['port zero', '0'],
    ['a negative port', '-1'],
    ['a port above the valid range', '99999'],
    ['a fractional port', '22.5'],
  ])('returns 400 for %s without touching the database', async (_name, ssh_port) => {
    const res = makeRes();

    await handler(makeReq({ ...validBody, ssh_port }), res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'SSH port must be an integer between 1 and 65535' });
    expect(db.query).not.toHaveBeenCalled();
  });

  test('returns 400 when required fields are missing', async () => {
    const res = makeRes();

    await handler(makeReq({ ...validBody, name: undefined }), res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'Missing required fields' });
    expect(db.query).not.toHaveBeenCalled();
  });

  test('returns 400 when control_server_url is missing', async () => {
    const res = makeRes();

    await handler(makeReq({ ...validBody, control_server_url: '' }), res);

    expect(res.statusCode).toBe(400);
    expect(db.query).not.toHaveBeenCalled();
  });

  test('returns 500 when db.query throws', async () => {
    db.query.mockRejectedValue(new Error('connection lost'));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const res = makeRes();

    await handler(makeReq(validBody), res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: 'Failed to add machine' });

    console.error.mockRestore();
  });
});
