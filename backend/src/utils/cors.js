// CORS origin resolution.
//
// The `cors` middleware only reflects a single explicit origin (or the literal
// '*'). A comma-separated list such as "https://a.example,https://b.example"
// would otherwise be compared as one long string and never match any real
// Origin header, silently breaking cross-origin requests. This module parses
// CORS_ORIGIN into a proper allowlist and warns when a wildcard is combined
// with production mode (any website could then make credentialed requests).

const DEFAULT_ORIGIN = 'http://localhost:3000';

function parseCorsOrigins(raw) {
  if (!raw || typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

// Returns the value to hand to the cors middleware: '*' when explicitly
// configured, an array when one or more origins are listed, or the default
// localhost origin when CORS_ORIGIN is unset.
function resolveCorsOrigin(raw) {
  const origins = parseCorsOrigins(raw);
  if (origins.length === 0) return DEFAULT_ORIGIN;
  if (origins.includes('*')) return '*';
  if (origins.length === 1) return origins[0];
  return origins;
}

// Emits a loud warning when the API runs in production with CORS_ORIGIN=*,
// because any website can then issue credentialed cross-origin requests.
function warnWildcardCors(raw, nodeEnv) {
  if (nodeEnv === 'production' && parseCorsOrigins(raw).includes('*')) {
    console.warn(
      'WARNING: CORS_ORIGIN=* in production allows any origin to make ' +
        'credentialed cross-origin requests. Set CORS_ORIGIN to the frontend ' +
        'origin(s) when possible.'
    );
  }
}

module.exports = { parseCorsOrigins, resolveCorsOrigin, warnWildcardCors, DEFAULT_ORIGIN };
