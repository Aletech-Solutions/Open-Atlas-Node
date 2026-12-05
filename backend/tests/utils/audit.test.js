// utils/audit.js is a SQL builder plus a best-effort logger. The database is
// mocked so these tests assert on the query and parameters it produces rather
// than on real Postgres behaviour.
jest.mock('../../src/database', () => ({
  query: jest.fn(),
}));

const db = require('../../src/database');
const { logAudit, getAuditLogs } = require('../../src/utils/audit');

beforeEach(() => {
  db.query.mockReset();
  // Keep console noise out of the test output; the audit logger logs on error.
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  console.error.mockRestore();
});

describe('logAudit', () => {
  it('inserts one audit row with the details JSON-encoded', async () => {
    db.query.mockResolvedValue({ rows: [] });

    await logAudit(7, 42, 'machine.delete', { reason: 'decommissioned' }, '10.0.0.5');

    expect(db.query).toHaveBeenCalledTimes(1);
    const [sql, params] = db.query.mock.calls[0];

    expect(sql).toContain('INSERT INTO audit_logs');
    expect(sql).toContain('(user_id, machine_id, action, details, ip_address)');
    expect(sql).toContain('VALUES ($1, $2, $3, $4, $5)');
    expect(params).toEqual([
      7,
      42,
      'machine.delete',
      '{"reason":"decommissioned"}',
      '10.0.0.5',
    ]);
  });

  it('defaults details to an empty object and ip to null', async () => {
    db.query.mockResolvedValue({ rows: [] });

    await logAudit(1, 2, 'login');

    expect(db.query.mock.calls[0][1]).toEqual([1, 2, 'login', '{}', null]);
  });

  it('binds values as parameters instead of interpolating them', async () => {
    db.query.mockResolvedValue({ rows: [] });

    await logAudit(1, 2, "login'; DROP TABLE users; --", { a: 'b' });

    const [sql, params] = db.query.mock.calls[0];
    expect(sql).not.toContain('DROP TABLE');
    expect(params).toContain("login'; DROP TABLE users; --");
  });

  it('swallows database errors so logging never breaks the caller', async () => {
    db.query.mockRejectedValue(new Error('connection terminated'));

    // Documented behaviour: a failed audit write must not reject.
    await expect(logAudit(1, 2, 'login')).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalledWith(
      'Audit logging error:',
      expect.any(Error)
    );
  });
});

describe('getAuditLogs', () => {
  it('returns the rows from the query', async () => {
    const rows = [{ id: 1, action: 'login' }];
    db.query.mockResolvedValue({ rows });

    await expect(getAuditLogs()).resolves.toBe(rows);
  });

  it('defaults to a limit of 100 ordered newest first', async () => {
    db.query.mockResolvedValue({ rows: [] });

    await getAuditLogs();

    const [sql, params] = db.query.mock.calls[0];
    expect(sql).toContain('WHERE 1=1');
    expect(sql).toContain('ORDER BY al.created_at DESC');
    expect(sql).toContain('LIMIT $1');
    expect(params).toEqual([100]);
  });

  it.each([
    ['a negative limit', '-5', 1],
    ['a zero limit', '0', 100], // parseInt('0') is falsy, so it falls back to the default
    ['a non-numeric limit', 'abc', 100],
    ['an oversized limit', '5000', 1000],
    ['an exactly-at-limit value', '1000', 1000],
    ['a fractional limit', '2.9', 2],
    ['a normal limit', '50', 50],
  ])('clamps %s to %i', async (_name, limit, expected) => {
    db.query.mockResolvedValue({ rows: [] });

    await getAuditLogs({ limit });

    const [, params] = db.query.mock.calls[0];
    expect(params).toEqual([expected]);
  });

  it('never interpolates the limit into the SQL text', async () => {
    db.query.mockResolvedValue({ rows: [] });

    await getAuditLogs({ limit: '999999' });

    const [sql, params] = db.query.mock.calls[0];
    expect(sql).not.toContain('999999');
    expect(sql).toMatch(/LIMIT \$\d+$/);
    expect(params).toEqual([1000]);
  });

  it('numbers placeholders in the order the filters are applied', async () => {
    db.query.mockResolvedValue({ rows: [] });

    await getAuditLogs({
      userId: 11,
      machineId: 22,
      action: 'machine.ssh',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      limit: 25,
    });

    const [sql, params] = db.query.mock.calls[0];
    expect(params).toEqual([11, 22, 'machine.ssh', '2026-01-01', '2026-12-31', 25]);
    expect(sql).toContain('al.user_id = $1');
    expect(sql).toContain('al.machine_id = $2');
    expect(sql).toContain('al.action = $3');
    expect(sql).toContain('al.created_at >= $4');
    expect(sql).toContain('al.created_at <= $5');
    expect(sql).toContain('LIMIT $6');
  });

  it('applies only the filters that were supplied', async () => {
    db.query.mockResolvedValue({ rows: [] });

    await getAuditLogs({ action: 'logout' });

    const [sql, params] = db.query.mock.calls[0];
    expect(sql).toContain('AND al.action = $1');
    // The JOINs always mention al.user_id / al.machine_id, so assert on the
    // WHERE-clause fragments rather than the bare column names.
    expect(sql).not.toContain('AND al.user_id');
    expect(sql).not.toContain('AND al.machine_id');
    expect(sql).not.toContain('al.created_at >=');
    expect(sql).not.toContain('al.created_at <=');
    expect(params).toEqual(['logout', 100]);
  });

  it('ignores empty-string and zero filters rather than binding them', async () => {
    db.query.mockResolvedValue({ rows: [] });

    await getAuditLogs({ userId: 0, machineId: '', action: null });

    const [sql, params] = db.query.mock.calls[0];
    expect(sql).not.toContain('AND al.user_id');
    expect(sql).not.toContain('AND al.machine_id');
    expect(sql).not.toContain('AND al.action');
    expect(params).toEqual([100]);
  });

  it('rethrows database errors, unlike logAudit', async () => {
    db.query.mockRejectedValue(new Error('syntax error at or near "SELCT"'));

    await expect(getAuditLogs()).rejects.toThrow('syntax error at or near "SELCT"');
    expect(console.error).toHaveBeenCalledWith(
      'Error fetching audit logs:',
      expect.any(Error)
    );
  });

  it('joins users and machines so orphaned rows still surface', async () => {
    db.query.mockResolvedValue({ rows: [] });

    await getAuditLogs();

    const [sql] = db.query.mock.calls[0];
    expect(sql).toContain('LEFT JOIN users u ON al.user_id = u.id');
    expect(sql).toContain('LEFT JOIN machines m ON al.machine_id = m.id');
  });
});