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

async function main() {
  try {
    // initialize() checks connectivity, then runs any pending migrations.
    await db.initialize();
    console.log('✓ Migrations applied');
    await db.close();
    process.exit(0);
  } catch (error) {
    console.error('✗ Migration failed:', error.message);
    // Do not let a lingering pool keep the process alive on failure.
    db.close().catch(() => {});
    process.exit(1);
  }
}

main();