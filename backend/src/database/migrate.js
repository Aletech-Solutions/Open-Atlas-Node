// Standalone migration runner: `npm run migrate`.
//
// Migrations themselves live in database/index.js (runMigrations), which the
// server invokes automatically on startup via initialize(). This script exists
// for running them explicitly - e.g. against an already-running database, or
// to check a schema change before booting the whole API.
//
// It exits non-zero on failure so it is usable in CI and shell scripts.

require('dotenv').config();
const db = require('./index');

// Release the pool, but never let a hung close() block the exit code: this
// script is meant for CI and shell scripts, where the exit code is the
// contract. Whichever finishes first wins; the loser is ignored. The guard
// timer is unref'd so it cannot keep the process (or jest) alive either.
function closeWithTimeout() {
  const timer = setTimeout(() => {}, 2000);
  if (typeof timer.unref === 'function') timer.unref();
  return Promise.race([
    db.close(),
    new Promise((resolve) => {
      clearTimeout(timer);
      resolve();
    }),
  ]).catch(() => {});
}

async function main() {
  try {
    // initialize() checks connectivity, then runs any pending migrations.
    await db.initialize();
    console.log('✓ Migrations applied');
    await closeWithTimeout();
    process.exit(0);
  } catch (error) {
    console.error('✗ Migration failed:', error.message);
    // Release the pool before exiting, but do not let a hung close() keep
    // this short-lived CLI process alive or change the exit code.
    await closeWithTimeout();
    process.exit(1);
  }
}

main();
