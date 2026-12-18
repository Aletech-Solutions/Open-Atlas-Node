const {
  parseCorsOrigins,
  resolveCorsOrigin,
  warnWildcardCors,
  DEFAULT_ORIGIN,
} = require('../../src/utils/cors');

describe('parseCorsOrigins', () => {
  it('splits a comma-separated list and trims whitespace', () => {
    expect(parseCorsOrigins('https://a.example, https://b.example')).toEqual([
      'https://a.example',
      'https://b.example',
    ]);
  });

  it('returns an empty array for unset or blank values', () => {
    expect(parseCorsOrigins(undefined)).toEqual([]);
    expect(parseCorsOrigins('')).toEqual([]);
    expect(parseCorsOrigins(' , ,')).toEqual([]);
  });

  it('handles a single origin', () => {
    expect(parseCorsOrigins('http://localhost:3000')).toEqual(['http://localhost:3000']);
  });
});

describe('resolveCorsOrigin', () => {
  it('falls back to the default localhost origin when unset', () => {
    expect(resolveCorsOrigin(undefined)).toBe(DEFAULT_ORIGIN);
    expect(resolveCorsOrigin('')).toBe(DEFAULT_ORIGIN);
  });

  it('passes a single origin through unchanged', () => {
    expect(resolveCorsOrigin('https://dash.example.com')).toBe('https://dash.example.com');
  });

  it('returns an array when multiple origins are listed', () => {
    expect(resolveCorsOrigin('https://a.example,https://b.example')).toEqual([
      'https://a.example',
      'https://b.example',
    ]);
  });

  it('keeps the wildcard as-is', () => {
    expect(resolveCorsOrigin('*')).toBe('*');
  });
});

describe('warnWildcardCors', () => {
  let warnSpy;

  beforeEach(() => {
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('warns when wildcard is combined with production', () => {
    warnWildcardCors('*', 'production');
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toContain('CORS_ORIGIN=*');
  });

  it('does not warn for a wildcard outside production', () => {
    warnWildcardCors('*', 'development');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('does not warn for explicit origins in production', () => {
    warnWildcardCors('https://dash.example.com', 'production');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('does not warn when CORS_ORIGIN is unset', () => {
    warnWildcardCors(undefined, 'production');
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
