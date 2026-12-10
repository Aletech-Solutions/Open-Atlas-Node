// Unit tests for the agent-communicator service: verifies how executeAction
// builds requests to the remote agent. Regression coverage for three bugs:
//   - GET actions must not carry a request body (axios used to serialize the
//     empty params object as "{}" and attach Content-Type to GETs)
//   - a NULL agent_port in the database must fall back to the default 7777
//     instead of producing an "http://ip:undefined" URL
//   - the dead 'shell' action (no /action/shell endpoint exists on the agent)
//     must be rejected as unknown instead of forwarding a request that can
//     only 404

jest.mock('../../src/database', () => ({
  query: jest.fn(),
}));

jest.mock('axios', () => jest.fn());

const db = require('../../src/database');
const axios = require('axios');
const { executeAction } = require('../../src/services/agent-communicator');

const ONLINE_MACHINE = {
  id: 42,
  name: 'test-box',
  ip_address: '192.168.0.99',
  agent_port: 8123,
  agent_token: 'tok-abc',
  status: 'online',
};

function mockMachine(overrides = {}) {
  db.query.mockResolvedValue({ rows: [{ ...ONLINE_MACHINE, ...overrides }] });
}

beforeEach(() => {
  jest.clearAllMocks();
  axios.mockResolvedValue({ data: { ok: true } });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterAll(() => {
  console.error.mockRestore();
});

describe('executeAction request building', () => {
  test('POST actions send params as the request body', async () => {
    mockMachine();

    await executeAction(42, 'reboot', { delay: 5 });

    expect(axios).toHaveBeenCalledTimes(1);
    const config = axios.mock.calls[0][0];
    expect(config.method).toBe('POST');
    expect(config.url).toBe('http://192.168.0.99:8123/action/reboot');
    expect(config.data).toEqual({ delay: 5 });
    expect(config.headers['x-control-token']).toBe('tok-abc');
  });

  test('GET actions do not carry a request body', async () => {
    mockMachine();

    await executeAction(42, 'get_cpu');

    expect(axios).toHaveBeenCalledTimes(1);
    const config = axios.mock.calls[0][0];
    expect(config.method).toBe('GET');
    expect(config.url).toBe('http://192.168.0.99:8123/system/cpu');
    expect(config.data).toBeUndefined();
  });

  test('falls back to port 7777 when agent_port is null', async () => {
    mockMachine({ agent_port: null });

    await executeAction(42, 'get_info');

    const config = axios.mock.calls[0][0];
    expect(config.url).toBe('http://192.168.0.99:7777/system/info');
  });

  test("rejects the dead 'shell' action as unknown", async () => {
    mockMachine();

    await expect(executeAction(42, 'shell')).rejects.toThrow('Unknown action');
    expect(axios).not.toHaveBeenCalled();
  });
});

describe('executeAction preconditions', () => {
  test('throws when the machine does not exist', async () => {
    db.query.mockResolvedValue({ rows: [] });

    await expect(executeAction(99, 'reboot')).rejects.toThrow('Machine not found');
    expect(axios).not.toHaveBeenCalled();
  });

  test('throws when the machine is not online', async () => {
    mockMachine({ status: 'offline' });

    await expect(executeAction(42, 'reboot')).rejects.toThrow('Machine is not online');
    expect(axios).not.toHaveBeenCalled();
  });

  test('throws when the machine has no agent token', async () => {
    mockMachine({ agent_token: null });

    await expect(executeAction(42, 'reboot')).rejects.toThrow('Machine agent not configured');
    expect(axios).not.toHaveBeenCalled();
  });
});

describe('executeAction error handling', () => {
  test('marks the machine offline on ECONNREFUSED and reports reachability', async () => {
    mockMachine();
    const connError = new Error('connect ECONNREFUSED');
    connError.code = 'ECONNREFUSED';
    axios.mockRejectedValue(connError);

    await expect(executeAction(42, 'reboot')).rejects.toThrow(
      'Cannot reach agent - machine may be offline'
    );

    // Second db.query call marks the machine offline.
    expect(db.query).toHaveBeenCalledTimes(2);
    const [updateSql, updateParams] = db.query.mock.calls[1];
    expect(updateSql).toMatch(/UPDATE machines SET status/);
    expect(updateParams).toEqual(['offline', 42]);
  });

  test('rethrows other errors without touching the machine status', async () => {
    mockMachine();
    axios.mockRejectedValue(new Error('socket hang up'));

    await expect(executeAction(42, 'reboot')).rejects.toThrow('socket hang up');
    expect(db.query).toHaveBeenCalledTimes(1); // only the machine lookup
  });
});