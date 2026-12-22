// Unit tests only. These must not touch Postgres, SSH or the network, so the
// database module is mocked inside the tests that need it.
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  // Listed explicitly rather than globbed across src/: requiring src/index.js
  // would start the HTTP server and open a database pool during coverage.
  collectCoverageFrom: [
    'src/utils/crypto.js',
    'src/utils/audit.js',
    'src/utils/cors.js',
    'src/middleware/auth.js',
  ],
  coverageDirectory: 'coverage',
  clearMocks: true,
  verbose: false,
};