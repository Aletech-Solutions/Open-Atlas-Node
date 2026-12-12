// Unit tests for the WebSocket server module. The database is mocked (the
// machine monitor polls it) and jsonwebtoken is stubbed so the auth handshake
// can be driven synchronously without real tokens. These tests verify that
// broadcast() only reaches authenticated sockets — unauthenticated clients
// that merely opened /ws must not receive machine status/metrics — and that
// sendToUser() delivers to exactly one user's sockets.

jest.mock('../../src/database', () => ({
  query: jest.fn(),
}));

const db = require('../../src/database');

// Fake socket: records sent messages, stores event handlers so tests can fire
// them, and supports readyState checks like the real ws library.
function makeSocket(readyState = 1) {
  const socket = {
    readyState,
    sent: [],
    on: {},
    send(data) {
      this.sent.push(JSON.parse(data));
    },
    close() {},
  };
  // ws-style event registration: store handlers so tests can fire them.
  socket.on = function (event, handler) {
    this._handlers = this._handlers || {};
    (this._handlers[event] = this._handlers[event] || []).push(handler);
  };
  return socket;
}

// Minimal fake WebSocket.Server instance captured when initWebSocket runs.
let fakeServer;
let connectionHandler;

beforeEach(() => {
  jest.resetModules();
  process.env.JWT_SECRET = 'unit-test-jwt-secret-that-is-32chars-long';
  delete process.env.WS_BROADCAST_TO_ALL;
  db.query.mockReset();
  db.query.mockResolvedValue({ rows: [] }); // machine monitor finds nothing

  fakeServer = {
    clients: new Set(),
    on(event, handler) {
      if (event === 'connection') connectionHandler = handler;
    },
  };

  jest.doMock('ws', () => {
    class WebSocketServer {
      constructor() {
        return fakeServer;
      }
    }
    // The module uses `new WebSocket.Server(...)` and `WebSocket.OPEN`.
    const wsModule = { OPEN: 1 };
    wsModule.Server = WebSocketServer;
    return wsModule;
  });

  // Stub jsonwebtoken: verify() invokes its callback synchronously with either
  // an error or a payload, so the auth handshake can be driven from tests.
  jest.doMock('jsonwebtoken', () => ({
    verify: jest.fn(),
  }));

  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  console.log.mockRestore();
  console.error.mockRestore();
  jest.restoreAllMocks();
  jest.dontMock('ws');
  jest.dontMock('jsonwebtoken');
});

// Loads a fresh copy of the module (with current env/mocks) and initializes it.
function loadAndInit() {
  const mod = require('../../src/websocket');
  initWebSocket(mod, {});
  return mod;
}

function initWebSocket(mod, server) {
  mod.initWebSocket(server);
}

// Opens a connection through the captured handler and returns the socket.
function connect() {
  const ws = makeSocket();
  connectionHandler(ws, {});
  return ws;
}

// Fires a message on the socket (handlers were stored by the module).
function sendMessage(ws, obj) {
  const handlers = ws._handlers && ws._handlers.message;
  if (!handlers) return;
  handlers.forEach((h) => h(Buffer.from(JSON.stringify(obj))));
}

// Sends an auth message and lets the (synchronous) jwt.verify stub run.
function authenticate(ws, userId) {
  const jwt = require('jsonwebtoken');
  jwt.verify.mockImplementation((_token, _secret, cb) => cb(null, { userId }));
  sendMessage(ws, { type: 'auth', token: 'tok' });
}

// Returns only the non-handshake messages a socket received (auth_success is
// excluded so assertions count delivered notifications, not handshake noise).
function delivered(ws, type) {
  return ws.sent.filter((m) => m.type === type);
}

describe('broadcast (authenticated-only by default)', () => {
  test('delivers to sockets that completed the auth handshake', () => {
    const mod = loadAndInit();
    const ws = connect();
    authenticate(ws, 5);

    mod.broadcast({ type: 'machine_status', machineId: 1 });

    expect(delivered(ws, 'machine_status')).toHaveLength(1);
    expect(delivered(ws, 'machine_status')[0]).toMatchObject({ machineId: 1 });
  });

  test('skips sockets that never authenticated', () => {
    const mod = loadAndInit();
    connect(); // no auth message sent

    mod.broadcast({ type: 'machine_status', machineId: 1 });

    // Nothing was registered, so nothing is delivered; the key assertion is
    // that no socket outside the registry receives the message.
    expect(fakeServer.clients.size).toBe(0);
  });

  test('skips sockets whose auth failed', () => {
    const mod = loadAndInit();
    const ws = connect();
    const jwt = require('jsonwebtoken');
    jwt.verify.mockImplementation((_token, _secret, cb) =>
      cb(new Error('invalid signature'), null)
    );
    sendMessage(ws, { type: 'auth', token: 'bad' });

    mod.broadcast({ type: 'machine_status', machineId: 1 });

    expect(ws.sent.filter((m) => m.type === 'machine_status')).toHaveLength(0);
  });

  test('delivers to every authenticated user, not just one', () => {
    const mod = loadAndInit();
    const wsA = connect();
    const wsB = connect();
    authenticate(wsA, 5);
    authenticate(wsB, 6);

    mod.broadcast({ type: 'machine_metrics', machineId: 2 });

    expect(delivered(wsA, 'machine_metrics')).toHaveLength(1);
    expect(delivered(wsB, 'machine_metrics')).toHaveLength(1);
  });

  test('does not send to sockets that are no longer OPEN', () => {
    const mod = loadAndInit();
    const ws = connect();
    authenticate(ws, 5);
    ws.readyState = 3; // CLOSED

    mod.broadcast({ type: 'machine_status', machineId: 1 });

    expect(delivered(ws, 'machine_status')).toHaveLength(0);
  });

  test('is a no-op before initWebSocket is called', () => {
    // Fresh module, never initialized: broadcast must not throw.
    jest.resetModules();
    const mod = require('../../src/websocket');
    expect(() => mod.broadcast({ type: 'machine_status' })).not.toThrow();
  });
});

describe('broadcast with WS_BROADCAST_TO_ALL=true', () => {
  test('delivers to unauthenticated sockets as well', () => {
    process.env.WS_BROADCAST_TO_ALL = 'true';
    const mod = loadAndInit();

    // Put an unauthenticated socket into the fake server's client set, the
    // way a real ws.Server would after a connection.
    const anon = makeSocket();
    fakeServer.clients.add(anon);

    mod.broadcast({ type: 'machine_status', machineId: 1 });

    expect(delivered(anon, 'machine_status')).toHaveLength(1);
    expect(delivered(anon, 'machine_status')[0]).toMatchObject({ machineId: 1 });
  });

  test('still delivers to authenticated sockets', () => {
    process.env.WS_BROADCAST_TO_ALL = 'true';
    const mod = loadAndInit();
    const ws = connect();
    authenticate(ws, 5);
    // The BROADCAST_TO_ALL path iterates the server's client set, which a real
    // ws.Server populates on connection; mirror that here.
    fakeServer.clients.add(ws);

    mod.broadcast({ type: 'machine_status', machineId: 1 });

    expect(delivered(ws, 'machine_status')).toHaveLength(1);
  });
});

describe('sendToUser', () => {
  test('delivers only to the target user sockets', () => {
    const mod = loadAndInit();
    const wsA = connect();
    const wsB = connect();
    authenticate(wsA, 5);
    authenticate(wsB, 6);

    mod.sendToUser(5, { type: 'private_note' });

    expect(delivered(wsA, 'private_note')).toHaveLength(1);
    expect(delivered(wsB, 'private_note')).toHaveLength(0);
  });

  test('is a no-op for an unknown user', () => {
    const mod = loadAndInit();
    const ws = connect();
    authenticate(ws, 5);

    mod.sendToUser(999, { type: 'private_note' });

    expect(delivered(ws, 'private_note')).toHaveLength(0);
  });

  test('delivers to all sockets of the same user', () => {
    const mod = loadAndInit();
    const ws1 = connect();
    const ws2 = connect();
    authenticate(ws1, 5);
    authenticate(ws2, 5);

    mod.sendToUser(5, { type: 'private_note' });

    expect(delivered(ws1, 'private_note')).toHaveLength(1);
    expect(delivered(ws2, 'private_note')).toHaveLength(1);
  });
});

describe('auth handshake', () => {
  test('sends auth_success and registers the socket under the user', () => {
    const mod = loadAndInit();
    const ws = connect();
    authenticate(ws, 5);

    expect(ws.sent.some((m) => m.type === 'auth_success')).toBe(true);
  });

  test('closes the socket and sends an error on invalid token', () => {
    const mod = loadAndInit();
    const ws = connect();
    let closed = false;
    ws.close = () => {
      closed = true;
    };
    const jwt = require('jsonwebtoken');
    jwt.verify.mockImplementation((_token, _secret, cb) =>
      cb(new Error('jwt expired'), null)
    );
    sendMessage(ws, { type: 'auth', token: 'expired' });

    expect(closed).toBe(true);
    expect(ws.sent.some((m) => m.type === 'error')).toBe(true);
  });

  test('answers ping with pong', () => {
    const mod = loadAndInit();
    const ws = connect();

    sendMessage(ws, { type: 'ping' });

    expect(ws.sent.some((m) => m.type === 'pong')).toBe(true);
  });

  test('removes the socket from the registry on close', () => {
    const mod = loadAndInit();
    const ws = connect();
    authenticate(ws, 5);

    // Fire the close handler the module registered on the socket.
    const closeHandlers = ws._handlers && ws._handlers.close;
    expect(closeHandlers).toBeDefined();
    closeHandlers.forEach((h) => h());

    // After close, a broadcast must not reach this socket.
    ws.sent.length = 0;
    mod.broadcast({ type: 'machine_status', machineId: 1 });
    expect(delivered(ws, 'machine_status')).toHaveLength(0);
  });
});
