// Unit tests for the auth route: verifies that register and login reject
// non-string credentials with a 400 instead of letting validator/bcrypt throw
// (which used to surface as a generic 500), and that valid requests still
// pass through to the database.

jest.mock('../../src/database', () => ({
  query: jest.fn(),
}));

jest.mock('../../src/middleware/auth', () => ({
  authenticateToken: jest.fn((req, _res, next) => next()),
}));

const db = require('../../src/database');
const router = require('../../src/routes/auth');

const SECRET = 'unit-test-jwt-secret-that-is-32chars-long';

// Minimal express-like response helper (same pattern as the other route tests).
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
  process.env.JWT_SECRET = SECRET;
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  console.error.mockRestore();
});

describe('POST /auth/register', () => {
  const handler = getHandler('/register', 'post');

  test.each([
    ['a numeric email', { username: 'alice', email: 123, password: 'password123' }],
    ['a numeric username', { username: 12345, email: 'alice@example.com', password: 'password123' }],
    ['a numeric password', { username: 'alice', email: 'alice@example.com', password: 12345 }],
    ['an array email', { username: 'alice', email: ['a@b.com'], password: 'password123' }],
    ['an object password', { username: 'alice', email: 'alice@example.com', password: { p: 1 } }],
    ['a boolean username', { username: true, email: 'alice@example.com', password: 'password123' }],
  ])('returns 400 for %s without touching the database', async (_name, body) => {
    const req = { body };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'username, email and password must be strings' });
    expect(db.query).not.toHaveBeenCalled();
  });

  test('registers a valid user as admin when no users exist yet', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [] }) // existing-user check
      .mockResolvedValueOnce({ rows: [{ count: '0' }] }) // COUNT(*) -> first user
      .mockResolvedValueOnce({
        rows: [{ id: 1, username: 'alice', email: 'alice@example.com', role: 'admin' }],
      }); // INSERT ... RETURNING

    const req = { body: { username: 'alice', email: 'alice@example.com', password: 'password123' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(201);
    expect(res.body.user.role).toBe('admin');
    expect(res.body.token).toEqual(expect.any(String));
  });

  test('registers a valid user as viewer when users already exist', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [] }) // existing-user check
      .mockResolvedValueOnce({ rows: [{ count: '5' }] }) // COUNT(*) -> not first
      .mockResolvedValueOnce({
        rows: [{ id: 2, username: 'bob', email: 'bob@example.com', role: 'viewer' }],
      });

    const req = { body: { username: 'bob', email: 'bob@example.com', password: 'password123' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.body.user.role).toBe('viewer');
  });

  test('returns 409 when the username or email already exists', async () => {
    db.query.mockResolvedValueOnce({ rows: [{ id: 1 }] });

    const req = { body: { username: 'alice', email: 'alice@example.com', password: 'password123' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(409);
    expect(res.body).toEqual({ error: 'Username or email already exists' });
  });

  test('returns 500 when the database throws', async () => {
    db.query.mockRejectedValue(new Error('connection lost'));

    const req = { body: { username: 'alice', email: 'alice@example.com', password: 'password123' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: 'Registration failed' });
  });
});

describe('POST /auth/login', () => {
  const handler = getHandler('/login', 'post');

  test.each([
    ['a numeric password', { username: 'alice', password: 12345 }],
    ['a numeric username', { username: 12345, password: 'password123' }],
    ['an object password', { username: 'alice', password: { p: 1 } }],
    ['an array username', { username: ['alice'], password: 'password123' }],
  ])('returns 400 for %s without touching the database', async (_name, body) => {
    const req = { body };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: 'username and password must be strings' });
    expect(db.query).not.toHaveBeenCalled();
  });

  test('returns 401 when the user does not exist', async () => {
    db.query.mockResolvedValueOnce({ rows: [] });

    const req = { body: { username: 'ghost', password: 'password123' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: 'Invalid credentials' });
  });

  test('returns 401 when the password is wrong', async () => {
    // Real bcrypt hash of a different password; compare() returns false.
    const bcrypt = require('bcryptjs');
    const hash = await bcrypt.hash('correct-password', 4);
    db.query.mockResolvedValueOnce({
      rows: [{ id: 1, username: 'alice', email: 'alice@example.com', password_hash: hash, role: 'viewer' }],
    });

    const req = { body: { username: 'alice', password: 'wrong-password' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: 'Invalid credentials' });
  });

  test('returns a token for valid credentials', async () => {
    const bcrypt = require('bcryptjs');
    const hash = await bcrypt.hash('password123', 4);
    db.query.mockResolvedValueOnce({
      rows: [{ id: 1, username: 'alice', email: 'alice@example.com', password_hash: hash, role: 'admin' }],
    });

    const req = { body: { username: 'alice', password: 'password123' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBeUndefined();
    expect(res.body.token).toEqual(expect.any(String));
    expect(res.body.user).toEqual({ id: 1, username: 'alice', email: 'alice@example.com', role: 'admin' });
  });

  test('returns 500 when the database throws', async () => {
    db.query.mockRejectedValue(new Error('connection lost'));

    const req = { body: { username: 'alice', password: 'password123' } };
    const res = makeRes();

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: 'Login failed' });
  });
});
