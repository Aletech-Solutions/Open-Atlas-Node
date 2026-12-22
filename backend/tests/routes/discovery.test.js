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
    // A missing label is undefined, which now fails the string type-check
    // first; the empty/whitespace-only cases still get 'Label is required'.
    expect(res.body).toEqual({ error: 'Label must be a string' });
    expect(db.query).not.toHaveBeenCalled();
  });

  test('returns 400 when label is an empty or whitespace-only string', async () => {
    for (const label of ['', '   ']) {
      const req = { params: { id: '7', port: '22' }, body: { label } };
      const res = makeRes();

      await handler(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({ error: 'Label is required' });
    }
    expect(db.query).not.toHaveBeenCalled();
  });

  test.each([
    ['a number', 42],
    ['a boolean', true],
    ['an object', { text: 'SSH' }],
    ['an array', ['SSH']],
    ['null', null],
  ])('returns 400 for %s label instead of crashing on trim()', async (_name, label) => {
    const req = { params: { id: '7', port: '22' }, body: { label } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'Label must be a string' });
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

// Regression tests for the agent-facing report endpoints.
//
// These handlers used to pre-stamp every existing row's last_seen to
// NOW() - INTERVAL '5 minutes' before upserting the reported rows. Because the
// trailing DELETE removes rows older than 2 minutes, that stamp made every
// surviving row eligible for deletion: each agent report wiped all of the
// machine's sessions/ports, and the GET handlers (which hide rows older than
// 5 minutes) consequently never returned anything. The pre-stamp was also
// redundant — the agent sends the complete live set on every call, so the
// DELETE alone already drops anything that disappeared.
describe('POST /screens', () => {
  const handler = getHandler('/screens', 'post');

  // The machine id comes from authenticateAgent (req.machine), not the URL.
  function agentReq(screens) {
    return { machine: { id: 7, name: 'test-box' }, body: { screens } };
  }

  test('does not pre-stamp existing rows into the past', async () => {
    db.query.mockResolvedValue({ rows: [] });
    jest.spyOn(console, 'log').mockImplementation(() => {});

    await handler(agentReq([{ screen_id: '123.abc', name: 'work', state: 'attached' }]), makeRes());

    // No blanket UPDATE that ages out rows the agent just reported.
    const stampedStale = db.query.mock.calls.filter(
      ([sql]) => /UPDATE\s+screen_sessions/i.test(sql) && /NOW\(\)\s*-\s*INTERVAL/.test(sql)
    );
    expect(stampedStale).toHaveLength(0);

    console.log.mockRestore();
  });

  test('upserts each reported session with last_seen = NOW()', async () => {
    db.query.mockResolvedValue({ rows: [] });
    jest.spyOn(console, 'log').mockImplementation(() => {});

    await handler(
      agentReq([{ screen_id: '123.abc', name: 'work', state: 'attached', user: 'oem' }]),
      makeRes()
    );

    const upsert = db.query.mock.calls.find(([sql]) => /INSERT INTO screen_sessions/i.test(sql));
    expect(upsert).toBeDefined();
    expect(upsert[0]).toMatch(/last_seen\s*=\s*NOW\(\)/);
    expect(upsert[1]).toEqual([7, '123.abc', 'work', 'attached', 'oem', null]);

    console.log.mockRestore();
  });

  test('reports received and removed counts from the DELETE result', async () => {
    // `removed` is whatever the trailing DELETE actually found. On a database
    // that does not yet hold these rows it is 0 — the point is that the count
    // comes from the DELETE, not from a blanket pre-stamp that would age out
    // every row the agent just reported.
    db.query.mockResolvedValue({ rows: [] });
    jest.spyOn(console, 'log').mockImplementation(() => {});

    const res = makeRes();
    await handler(agentReq([{ screen_id: '123.abc', name: 'work', state: 'attached' }]), res);

    expect(res.body).toEqual({ success: true, received: 1, removed: 0 });

    console.log.mockRestore();
  });

  test('returns 400 when screens is not an array', async () => {
    const res = makeRes();
    await handler(agentReq('not-an-array'), res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'screens must be an array' });
    expect(db.query).not.toHaveBeenCalled();
  });

  test('returns 400 when screen_id is missing', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    const res = makeRes();
    await handler(agentReq([{ name: 'main', state: 'attached' }]), res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'Each screen must have a non-empty string screen_id' });
    expect(db.query).not.toHaveBeenCalled();

    console.log.mockRestore();
  });

  test('returns 400 when screen_id is not a string', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    const res = makeRes();
    await handler(agentReq([{ screen_id: 123, name: 'main' }]), res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'Each screen must have a non-empty string screen_id' });
    expect(db.query).not.toHaveBeenCalled();

    console.log.mockRestore();
  });

  test('rejects a partially invalid array without writing the valid prefix', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    const res = makeRes();
    await handler(agentReq([{ screen_id: 's1' }, { name: 'main' }]), res);

    expect(res.statusCode).toBe(400);
    expect(db.query).not.toHaveBeenCalled();

    console.log.mockRestore();
  });

  test.each([
    ['null', null],
    ['undefined', undefined],
    ['a number', 42],
    ['a string', 'session'],
    ['an array', []],
  ])('returns 400 for a %s element instead of crashing with a 500', async (_name, screen) => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    const res = makeRes();

    await handler(agentReq([screen]), res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'Each screen must be an object' });
    expect(db.query).not.toHaveBeenCalled();

    console.log.mockRestore();
  });

  test('returns 500 when db.query throws', async () => {
    db.query.mockRejectedValue(new Error('connection lost'));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const res = makeRes();
    await handler(agentReq([]), res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: 'Failed to update screen sessions' });

    console.error.mockRestore();
  });
});

describe('POST /ports', () => {
  const handler = getHandler('/ports', 'post');

  function agentReq(ports) {
    return { machine: { id: 7, name: 'test-box' }, body: { ports } };
  }

  test('does not pre-stamp existing rows into the past', async () => {
    db.query.mockResolvedValue({ rows: [] });
    jest.spyOn(console, 'log').mockImplementation(() => {});

    await handler(agentReq([{ port: 22, protocol: 'tcp', address: '0.0.0.0' }]), makeRes());

    const stampedStale = db.query.mock.calls.filter(
      ([sql]) => /UPDATE\s+open_ports/i.test(sql) && /NOW\(\)\s*-\s*INTERVAL/.test(sql)
    );
    expect(stampedStale).toHaveLength(0);

    console.log.mockRestore();
  });

  test('upserts each reported port with last_seen = NOW()', async () => {
    db.query.mockResolvedValue({ rows: [] });
    jest.spyOn(console, 'log').mockImplementation(() => {});

    await handler(
      agentReq([{ port: 22, protocol: 'tcp', address: '0.0.0.0', pid: 900, process: 'sshd', user: 'root' }]),
      makeRes()
    );

    const upsert = db.query.mock.calls.find(([sql]) => /INSERT INTO open_ports/i.test(sql));
    expect(upsert).toBeDefined();
    expect(upsert[0]).toMatch(/last_seen\s*=\s*NOW\(\)/);
    expect(upsert[1]).toEqual([7, 22, 'tcp', '0.0.0.0', 900, 'sshd', 'root']);

    console.log.mockRestore();
  });

  test('applies defaults for missing protocol and address', async () => {
    db.query.mockResolvedValue({ rows: [] });
    jest.spyOn(console, 'log').mockImplementation(() => {});

    await handler(agentReq([{ port: 8080 }]), makeRes());

    const upsert = db.query.mock.calls.find(([sql]) => /INSERT INTO open_ports/i.test(sql));
    expect(upsert[1]).toEqual([7, 8080, 'tcp', '0.0.0.0', null, null, null]);

    console.log.mockRestore();
  });

  test('reports received and removed counts from the DELETE result', async () => {
    // See the /screens note: `removed` reflects what the trailing DELETE found,
    // which is 0 here because the mocked database starts empty.
    db.query.mockResolvedValue({ rows: [] });
    jest.spyOn(console, 'log').mockImplementation(() => {});

    const res = makeRes();
    await handler(agentReq([{ port: 80, protocol: 'tcp', address: '0.0.0.0' }]), res);

    expect(res.body).toEqual({ success: true, received: 1, removed: 0 });

    console.log.mockRestore();
  });

  test('returns 400 when ports is not an array', async () => {
    const res = makeRes();
    await handler(agentReq({ port: 22 }), res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'ports must be an array' });
    expect(db.query).not.toHaveBeenCalled();
  });

  test('returns 400 when port is not a valid integer', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    const res = makeRes();
    await handler(agentReq([{ port: 'abc', protocol: 'tcp' }]), res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'Each port must be an integer between 1 and 65535' });
    expect(db.query).not.toHaveBeenCalled();

    console.log.mockRestore();
  });

  test('returns 400 when port is out of range', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    const res = makeRes();
    await handler(agentReq([{ port: 99999, protocol: 'tcp' }]), res);

    expect(res.statusCode).toBe(400);
    expect(db.query).not.toHaveBeenCalled();

    console.log.mockRestore();
  });

  test('returns 400 when port is a boolean (Number(true) === 1 must not slip through)', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    const res = makeRes();
    await handler(agentReq([{ port: true, protocol: 'tcp' }]), res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'Each port must be an integer between 1 and 65535' });
    expect(db.query).not.toHaveBeenCalled();

    console.log.mockRestore();
  });

  test('coerces numeric-string ports and inserts the validated value', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [] }) // INSERT port "22" -> 22
      .mockResolvedValueOnce({ rows: [] }); // DELETE stale
    jest.spyOn(console, 'log').mockImplementation(() => {});

    const res = makeRes();
    await handler(agentReq([{ port: '22', protocol: 'tcp' }]), res);

    expect(res.body).toEqual({ success: true, received: 1, removed: 0 });
    const insertCall = db.query.mock.calls[0];
    expect(insertCall[0]).toContain('INSERT INTO open_ports');
    expect(insertCall[1][1]).toBe(22);
    expect(typeof insertCall[1][1]).toBe('number');

    console.log.mockRestore();
  });

  test('rejects a partially invalid array without writing the valid prefix', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    const res = makeRes();
    await handler(agentReq([{ port: 22 }, { port: 'abc' }]), res);

    expect(res.statusCode).toBe(400);
    expect(db.query).not.toHaveBeenCalled();

    console.log.mockRestore();
  });

  test.each([
    ['null', null],
    ['undefined', undefined],
    ['a number', 42],
    ['a string', 'tcp'],
    ['an array', []],
  ])('returns 400 for a %s element instead of crashing with a 500', async (_name, port) => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    const res = makeRes();

    await handler(agentReq([port]), res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'Each port must be an object' });
    expect(db.query).not.toHaveBeenCalled();

    console.log.mockRestore();
  });

  test('returns 500 when db.query throws', async () => {
    db.query.mockRejectedValue(new Error('connection lost'));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const res = makeRes();
    await handler(agentReq([]), res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: 'Failed to update ports' });

    console.error.mockRestore();
  });
});
