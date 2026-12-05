jest.mock('../../src/database', () => ({
  query: jest.fn(),
}));

const jwt = require('jsonwebtoken');
const db = require('../../src/database');
const {
  authenticateToken,
  requireRole,
  authenticateAgent,
  safeEqual,
} = require('../../src/middleware/auth');

const SECRET = 'unit-test-jwt-secret-that-is-32chars-long';

// Builds a response object whose json() call settles the invoke() promise, so
// both the synchronous rejection paths and the async verify path resolve the
// same way.
function makeRes() {
  const res = { statusCode: undefined, body: undefined };
  res.status = jest.fn((code) => {
    res.statusCode = code;
    return res;
  });
  return res;
}

// Runs middleware to completion, resolving once it has responded or called next().
function invoke(middleware, req) {
  const res = makeRes();
  const state = { nexted: false, user: undefined, machine: undefined };

  let settle;
  const promise = new Promise((resolve) => {
    settle = () => resolve({ res, state });
  });
  let done = false;
  const finish = () => {
    if (!done) {
      done = true;
      settle();
    }
  };

  res.json = jest.fn((body) => {
    res.body = body;
    finish();
    return res;
  });

  const next = jest.fn(() => {
    state.nexted = true;
    state.user = req.user;
    state.machine = req.machine;
    finish();
  });

  middleware(req, res, next);
  return promise;
}

const bearer = (token) => ({ headers: { authorization: `Bearer ${token}` }, query: {} });

beforeEach(() => {
  db.query.mockReset();
  process.env.JWT_SECRET = SECRET;
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  console.error.mockRestore();
});

describe('safeEqual', () => {
  it('accepts identical strings', () => {
    expect(safeEqual('token-abc', 'token-abc')).toBe(true);
    expect(safeEqual('', '')).toBe(true);
  });

  it('rejects different strings, including ones of differing length', () => {
    expect(safeEqual('token-abc', 'token-abd')).toBe(false);
    expect(safeEqual('short', 'a-much-longer-string')).toBe(false);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a number', 42],
    ['a Buffer', Buffer.from('token-abc')],
    ['an object', {}],
  ])('rejects non-string input (%s) instead of throwing', (_name, value) => {
    expect(() => safeEqual(value, 'token-abc')).not.toThrow();
    expect(safeEqual(value, 'token-abc')).toBe(false);
    expect(safeEqual('token-abc', value)).toBe(false);
  });
});

describe('requireRole', () => {
  const run = (role, userRole) =>
    invoke(requireRole(role), { user: { role: userRole } });

  it('allows a user whose role matches', async () => {
    const { state } = await run('operator', 'operator');
    expect(state.nexted).toBe(true);
  });

  it('lets admins through any role check', async () => {
    const { state } = await run('operator', 'admin');
    expect(state.nexted).toBe(true);
  });

  it('rejects a role that does not match with 403', async () => {
    const { res, state } = await run('admin', 'operator');
    expect(state.nexted).toBe(false);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: 'Insufficient permissions' });
  });
});

describe('authenticateToken', () => {
  const user = { id: 5, username: 'alice', email: 'alice@example.com', role: 'operator' };

  it('rejects a request with no token at all', async () => {
    const { res, state } = await invoke(authenticateToken, { headers: {}, query: {} });

    expect(state.nexted).toBe(false);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: 'Access token required' });
    expect(db.query).not.toHaveBeenCalled();
  });

  it('rejects an Authorization header without a Bearer token', async () => {
    // split(' ')[1] is undefined for a bare value, so it never becomes a token.
    const { res } = await invoke(authenticateToken, {
      headers: { authorization: SECRET },
      query: {},
    });

    expect(res.statusCode).toBe(401);
    expect(db.query).not.toHaveBeenCalled();
  });

  it('accepts a valid token and loads the user into req.user', async () => {
    db.query.mockResolvedValue({ rows: [user] });
    const token = jwt.sign({ userId: 5 }, SECRET, { expiresIn: '1h' });

    const { res, state } = await invoke(authenticateToken, bearer(token));

    expect(state.nexted).toBe(true);
    expect(state.user).toEqual(user);
    expect(res.statusCode).toBeUndefined();
    expect(db.query).toHaveBeenCalledWith(
      'SELECT id, username, email, role FROM users WHERE id = $1',
      [5]
    );
  });

  it('accepts a token passed as a ?token= query parameter', async () => {
    db.query.mockResolvedValue({ rows: [user] });
    const token = jwt.sign({ userId: 5 }, SECRET, { expiresIn: '1h' });

    const { state } = await invoke(authenticateToken, {
      headers: {},
      query: { token },
    });

    expect(state.nexted).toBe(true);
  });

  it('prefers the Authorization header over the query parameter', async () => {
    db.query.mockResolvedValue({ rows: [user] });
    const token = jwt.sign({ userId: 99 }, SECRET, { expiresIn: '1h' });

    await invoke(authenticateToken, {
      headers: { authorization: `Bearer ${token}` },
      query: { token: 'not-a-real-token' },
    });

    expect(db.query).toHaveBeenCalledWith(expect.any(String), [99]);
  });

  it('rejects a token signed with a different secret', async () => {
    const token = jwt.sign({ userId: 5 }, 'a-totally-different-secret-of-32chars', {
      expiresIn: '1h',
    });

    const { res, state } = await invoke(authenticateToken, bearer(token));

    expect(state.nexted).toBe(false);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: 'Invalid or expired token' });
    expect(db.query).not.toHaveBeenCalled();
  });

  it('rejects an expired token', async () => {
    // expiresIn takes a duration, not an absolute timestamp, so the expiry has
    // to be set on the payload itself.
    const token = jwt.sign(
      { userId: 5, exp: Math.floor(Date.now() / 1000) - 60 },
      SECRET
    );

    const { res, state } = await invoke(authenticateToken, bearer(token));

    expect(state.nexted).toBe(false);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: 'Invalid or expired token' });
    expect(db.query).not.toHaveBeenCalled();
  });

  it('rejects a malformed token', async () => {
    const { res } = await invoke(authenticateToken, bearer('this.is.not.a.jwt'));

    expect(res.statusCode).toBe(403);
    expect(db.query).not.toHaveBeenCalled();
  });

  it('rejects when no JWT_SECRET is configured', async () => {
    delete process.env.JWT_SECRET;
    const token = jwt.sign({ userId: 5 }, SECRET, { expiresIn: '1h' });

    const { res } = await invoke(authenticateToken, bearer(token));

    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: 'Invalid or expired token' });
  });

  it('rejects a valid token whose user no longer exists', async () => {
    db.query.mockResolvedValue({ rows: [] });
    const token = jwt.sign({ userId: 404 }, SECRET, { expiresIn: '1h' });

    const { res, state } = await invoke(authenticateToken, bearer(token));

    expect(state.nexted).toBe(false);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: 'User not found' });
  });

  it('returns 500 when the user lookup fails', async () => {
    db.query.mockRejectedValue(new Error('ECONNREFUSED'));
    const token = jwt.sign({ userId: 5 }, SECRET, { expiresIn: '1h' });

    const { res, state } = await invoke(authenticateToken, bearer(token));

    expect(state.nexted).toBe(false);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: 'Authentication failed' });
    expect(console.error).toHaveBeenCalled();
  });
});

describe('authenticateAgent', () => {
  const machine = { id: 3, name: 'box-3', status: 'online' };
  const withToken = (token) => ({ headers: { 'x-agent-token': token }, query: {} });

  it('rejects a request with no agent token', async () => {
    const { res, state } = await invoke(authenticateAgent, { headers: {}, query: {} });

    expect(state.nexted).toBe(false);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: 'Agent token required' });
    expect(db.query).not.toHaveBeenCalled();
  });

  it('does not accept an agent token from the query string', async () => {
    // Unlike user tokens, agent tokens are header-only: falling back to
    // req.query.token would put a credential in URLs and access logs.
    const { res, state } = await invoke(authenticateAgent, {
      headers: {},
      query: { token: 'agent-token-abc' },
    });

    expect(state.nexted).toBe(false);
    expect(res.statusCode).toBe(401);
    expect(db.query).not.toHaveBeenCalled();
  });

  it('looks the machine up by token and attaches it to the request', async () => {
    db.query.mockResolvedValue({ rows: [machine] });

    const { res, state } = await invoke(authenticateAgent, withToken('agent-token-abc'));

    expect(state.nexted).toBe(true);
    expect(state.machine).toEqual(machine);
    expect(res.statusCode).toBeUndefined();
    expect(db.query).toHaveBeenCalledWith(
      'SELECT id, name, status FROM machines WHERE agent_token = $1',
      ['agent-token-abc']
    );
  });

  it('rejects an unrecognised agent token', async () => {
    db.query.mockResolvedValue({ rows: [] });

    const { res, state } = await invoke(authenticateAgent, withToken('unknown-token'));

    expect(state.nexted).toBe(false);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: 'Invalid agent token' });
  });

  it('returns 500 when the machine lookup fails', async () => {
    db.query.mockRejectedValue(new Error('relation "machines" does not exist'));

    const { res, state } = await invoke(authenticateAgent, withToken('agent-token-abc'));

    expect(state.nexted).toBe(false);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: 'Authentication failed' });
  });
});