// Regression tests for the standalone migration runner (src/database/migrate.js).
//
// `npm run migrate` used to point at src/database/migrate.js, which did not
// exist, so the script died with MODULE_NOT_FOUND. These tests pin the two
// behaviours that make the script usable outside a running server:
//   - it drives db.initialize() (which runs the migrations) and closes the pool
//   - it exits 0 on success and 1 on failure, so CI and shell scripts can rely
//     on the exit status

jest.mock('../../src/database', () => ({
  initialize: jest.fn(),
  close: jest.fn(),
}));

// The runner calls main() as a side effect of being required, so each test has
// to load it in a fresh module registry with process.exit stubbed out.
//
// Two details matter here:
//   - the database mock is re-required *inside* isolateModules(), because
//     jest.resetModules() invalidates module objects captured earlier;
//   - the exit stub records the code instead of throwing, so it does not unwind
//     main()'s promise chain and mask the assertions that follow.
function loadRunner(initializeImpl, closeImpl) {
  let exitCode;
  const exitSpy = jest.spyOn(process, 'exit').mockImplementation((code) => {
    exitCode = code;
  });

  let isolatedDb = null;
  jest.isolateModules(() => {
    isolatedDb = require('../../src/database');
    isolatedDb.initialize.mockImplementation(initializeImpl);
    isolatedDb.close.mockImplementation(closeImpl);
    require('../../src/database/migrate');
  });

  return { db: isolatedDb, getExitCode: () => exitCode, exitSpy };
}

// main() is async; flush the pending promise chain.
async function flush() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
}

beforeEach(() => {
  jest.clearAllMocks();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('npm run migrate', () => {
  test('runs migrations via db.initialize and exits 0 on success', async () => {
    const consoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});
    const { db, getExitCode } = loadRunner(
      async () => true,
      async () => undefined
    );

    await flush();

    expect(db.initialize).toHaveBeenCalledTimes(1);
    expect(db.close).toHaveBeenCalledTimes(1);
    expect(getExitCode()).toBe(0);
    consoleLog.mockRestore();
  });

  test('exits 1 when a migration fails', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { db, getExitCode } = loadRunner(
      async () => {
        throw new Error('connection refused');
      },
      async () => undefined
    );

    await flush();

    expect(getExitCode()).toBe(1);
    // The pool must still be released on the failure path.
    expect(db.close).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });

  test('a failing cleanup after an error does not crash the process', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { db, getExitCode } = loadRunner(
      async () => {
        throw new Error('boom');
      },
      // close() rejecting must not surface as an unhandled rejection.
      async () => {
        throw new Error('pool already ended');
      }
    );

    await flush();

    expect(getExitCode()).toBe(1);
    consoleError.mockRestore();
  });
});
