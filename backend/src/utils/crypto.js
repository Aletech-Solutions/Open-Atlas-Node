const crypto = require('crypto');

// Credential encryption helpers.
//
// SSH credentials (passwords, private keys, sudo passwords) are encrypted at
// rest with AES-256-GCM. The encryption key is derived from CREDENTIAL_KEY when
// set; otherwise it falls back to JWT_SECRET for backward compatibility with
// databases created before CREDENTIAL_KEY existed.
//
// IMPORTANT: rotating CREDENTIAL_KEY makes previously stored credentials
// undecryptable. Re-enter machine credentials after rotation, or keep
// CREDENTIAL_KEY equal to the old JWT_SECRET value.

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12; // GCM standard IV length
const AUTH_TAG_LENGTH = 16;

function getEncryptionKey() {
  const secret = process.env.CREDENTIAL_KEY || process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('CREDENTIAL_KEY or JWT_SECRET (>= 32 chars) is required for credential encryption');
  }
  // Derive a fixed-size key from the secret via scrypt (salted, deterministic).
  return crypto.scryptSync(secret, 'atlasnode-credentials', 32);
}

function encrypt(plaintext) {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  // Format: iv:authTag:ciphertext (all hex)
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decrypt(payload) {
  const key = getEncryptionKey();
  const parts = payload.split(':');

  // Legacy format: iv:ciphertext with AES-256-CBC (pre-GCM records).
  if (parts.length === 2) {
    return decryptLegacyCbc(parts[0], parts[1], key);
  }

  if (parts.length !== 3) {
    throw new Error('Invalid encrypted payload format');
  }

  const [ivHex, authTagHex, dataHex] = parts;
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');
  const data = Buffer.from(dataHex, 'hex');

  if (iv.length !== IV_LENGTH || authTag.length !== AUTH_TAG_LENGTH) {
    throw new Error('Invalid encrypted payload dimensions');
  }

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

// Legacy AES-256-CBC decryption for records encrypted before the GCM migration.
// Key derivation matches the old scheme: raw secret bytes truncated to 32.
function decryptLegacyCbc(ivHex, dataHex, _scryptKey) {
  const secret = process.env.CREDENTIAL_KEY || process.env.JWT_SECRET;
  const key = Buffer.from(secret).slice(0, 32);
  const iv = Buffer.from(ivHex, 'hex');
  const data = Buffer.from(dataHex, 'hex');
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

module.exports = { encrypt, decrypt };