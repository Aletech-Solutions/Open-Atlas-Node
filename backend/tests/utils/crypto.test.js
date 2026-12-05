const crypto = require('crypto');
const { encrypt, decrypt } = require('../../src/utils/crypto');

const SECRET = 'test-secret-that-is-long-enough-32chars';

// crypto.js reads CREDENTIAL_KEY / JWT_SECRET at call time, so these tests can
// set the environment directly. Save and restore it so cases stay isolated.
const ORIGINAL_ENV = {
  CREDENTIAL_KEY: process.env.CREDENTIAL_KEY,
  JWT_SECRET: process.env.JWT_SECRET,
};

beforeEach(() => {
  delete process.env.CREDENTIAL_KEY;
  delete process.env.JWT_SECRET;
  process.env.JWT_SECRET = SECRET;
});

afterEach(() => {
  for (const key of ['CREDENTIAL_KEY', 'JWT_SECRET']) {
    if (ORIGINAL_ENV[key] === undefined) delete process.env[key];
    else process.env[key] = ORIGINAL_ENV[key];
  }
});

// Builds a payload in the pre-GCM format: iv:ciphertext, AES-256-CBC, with the
// key derived as the raw secret bytes truncated to 32.
function makeLegacyCbcPayload(secret, plaintext) {
  const key = Buffer.from(secret).slice(0, 32);
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}:${data.toString('hex')}`;
}

describe('encrypt', () => {
  it('produces an iv:authTag:ciphertext payload of hex fields', () => {
    const payload = encrypt('ssh-password-123');
    const parts = payload.split(':');

    expect(parts).toHaveLength(3);
    for (const part of parts) {
      expect(part).toMatch(/^[0-9a-f]+$/);
    }
    // GCM IV is 12 bytes, auth tag is 16 bytes.
    expect(parts[0]).toHaveLength(24);
    expect(parts[1]).toHaveLength(32);
  });

  it('does not leak the plaintext into the payload', () => {
    const payload = encrypt('super-secret-value');
    expect(payload).not.toContain('super-secret-value');
  });

  it('uses a fresh IV each time so identical plaintexts differ', () => {
    const a = encrypt('same-input');
    const b = encrypt('same-input');

    expect(a).not.toBe(b);
    expect(a.split(':')[0]).not.toBe(b.split(':')[0]);
    // Both still decrypt to the same value.
    expect(decrypt(a)).toBe('same-input');
    expect(decrypt(b)).toBe('same-input');
  });

  it.each([
    ['ascii', 'plain-ascii'],
    ['empty string', ''],
    ['unicode', 'pässwörd-日本語-🔐'],
    ['newlines and colons', 'line1\nline2:with:colons'],
    ['long credential', 'x'.repeat(10000)],
  ])('round-trips %s', (_name, plaintext) => {
    expect(decrypt(encrypt(plaintext))).toBe(plaintext);
  });
});

describe('decrypt', () => {
  it('rejects payloads that are not 3 colon-separated fields', () => {
    expect(() => decrypt('only-one-field')).toThrow('Invalid encrypted payload format');
    expect(() => decrypt('a:b:c:d')).toThrow('Invalid encrypted payload format');
    expect(() => decrypt('')).toThrow('Invalid encrypted payload format');
  });

  it('rejects a payload whose IV or auth tag has the wrong byte length', () => {
    // 8-byte IV instead of 12.
    const shortIv = 'aabbccddeeff';
    const tag = 'a'.repeat(32);
    expect(() => decrypt(`${shortIv}:${tag}:${'ab'}`)).toThrow(
      'Invalid encrypted payload dimensions'
    );

    // 8-byte auth tag instead of 16.
    const iv = 'a'.repeat(24);
    const shortTag = 'a'.repeat(16);
    expect(() => decrypt(`${iv}:${shortTag}:${'ab'}`)).toThrow(
      'Invalid encrypted payload dimensions'
    );
  });

  it('throws when the payload was encrypted with a different key', () => {
    const payload = encrypt('secret');

    process.env.JWT_SECRET = 'a-completely-different-secret-of-32chars';

    expect(() => decrypt(payload)).toThrow();
  });

  it.each([
    ['ciphertext', (p) => `${p.split(':')[0]}:${p.split(':')[1]}:${flipHex(p.split(':')[2])}`],
    ['auth tag', (p) => `${p.split(':')[0]}:${flipHex(p.split(':')[1])}:${p.split(':')[2]}`],
    ['iv', (p) => `${flipHex(p.split(':')[0])}:${p.split(':')[1]}:${p.split(':')[2]}`],
  ])('refuses to authenticate a tampered %s (GCM tag check)', (_name, tamper) => {
    const payload = encrypt('do-not-tamper-with-me');
    expect(() => decrypt(tamper(payload))).toThrow();
  });
});

describe('key derivation', () => {
  it('requires a secret of at least 32 characters', () => {
    delete process.env.JWT_SECRET;
    expect(() => encrypt('x')).toThrow(
      'CREDENTIAL_KEY or JWT_SECRET (>= 32 chars) is required for credential encryption'
    );

    process.env.JWT_SECRET = 'too-short';
    expect(() => encrypt('x')).toThrow(/>= 32 chars/);
  });

  it('throws when neither CREDENTIAL_KEY nor JWT_SECRET is set', () => {
    delete process.env.JWT_SECRET;
    expect(() => decrypt('aa:bb:cc')).toThrow(/is required/);
  });

  it('prefers CREDENTIAL_KEY over JWT_SECRET', () => {
    process.env.CREDENTIAL_KEY = 'credential-key-override-of-32chars!!';
    const payload = encrypt('secret');

    // Changing only JWT_SECRET must not affect decryption.
    process.env.JWT_SECRET = 'some-other-jwt-secret-of-32chars-xx';
    expect(decrypt(payload)).toBe('secret');

    // Changing CREDENTIAL_KEY does.
    process.env.CREDENTIAL_KEY = 'yet-another-credential-key-32chars!';
    expect(() => decrypt(payload)).toThrow();
  });
});

describe('legacy AES-256-CBC payloads', () => {
  it('still decrypts records written before the GCM migration', () => {
    const payload = makeLegacyCbcPayload(SECRET, 'legacy-ssh-password');

    expect(payload.split(':')).toHaveLength(2);
    expect(decrypt(payload)).toBe('legacy-ssh-password');
  });

  it('derives the legacy key from the raw secret bytes, not scrypt', () => {
    // A payload built with the raw-secret key must fail under a different secret.
    const payload = makeLegacyCbcPayload(SECRET, 'legacy');
    process.env.JWT_SECRET = 'another-secret-of-at-least-32-chars';

    expect(() => decrypt(payload)).toThrow();
  });

  it('still honours CREDENTIAL_KEY for legacy records', () => {
    const key = 'legacy-credential-key-of-32chars!!!';
    const payload = makeLegacyCbcPayload(key, 'legacy-with-credential-key');

    process.env.JWT_SECRET = 'ignored-because-credential-key-is-set-xx';
    process.env.CREDENTIAL_KEY = key;

    expect(decrypt(payload)).toBe('legacy-with-credential-key');
  });
});

// Flips one nibble of a hex string, keeping it valid hex.
function flipHex(hex) {
  const first = hex[0] === '0' ? '1' : '0';
  return first + hex.slice(1);
}