import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { connections, preferences } from './db.js';
import {
  ENC_FIELD_PREFIX,
  VAULT_KEY_PREF,
  VaultLockedError,
  parseWrappedVaultKey,
  secureDeleteFile,
  tightenFilePermissions,
  unwrapDek,
  wrapDek,
} from './vault.js';

const DATA_DIR = process.env.DATA_DIR || '/data';
const KEY_PATH = path.join(DATA_DIR, 'encryption.key');

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
}

// AES-256-GCM provides authenticated encryption -- the auth tag ensures ciphertext
// hasn't been tampered with, unlike CBC which only guarantees confidentiality.
const ALGORITHM = 'aes-256-gcm';

let legacyKey: Buffer | null = null;
let activeDek: Buffer | null = null;
let vaultEpoch = 0;
let unlockQueue: Promise<void> = Promise.resolve();

function clearActiveDek(): void {
  if (activeDek) {
    activeDek.fill(0);
    activeDek = null;
  }
}

export function isVaultMode(): boolean {
  return process.env.DESKTOP_MODE === 'true';
}

export function isVaultUnlocked(): boolean {
  return isVaultMode() ? activeDek !== null : true;
}

function getLegacyEncryptionKey(): Buffer {
  if (legacyKey) {
    return legacyKey;
  }
  if (fs.existsSync(KEY_PATH)) {
    legacyKey = fs.readFileSync(KEY_PATH);
    return legacyKey;
  }
  const key = crypto.randomBytes(32);
  // 0o600 = owner read/write only -- keeps the key unreadable by other OS users
  // on the same host, which matters in shared-server or misconfigured Docker setups.
  fs.writeFileSync(KEY_PATH, key, { mode: 0o600 });
  legacyKey = key;
  return legacyKey;
}

function getActiveKey(): Buffer {
  if (!isVaultMode()) {
    return getLegacyEncryptionKey();
  }
  if (!activeDek) {
    throw new VaultLockedError();
  }
  return activeDek;
}

export async function initializeVault(password: string): Promise<void> {
  if (!isVaultMode()) {
    return;
  }
  if (preferences.get(VAULT_KEY_PREF)) {
    return;
  }
  const dek = crypto.randomBytes(32);
  try {
    const wrapped = await wrapDek(dek, password);
    preferences.set(VAULT_KEY_PREF, JSON.stringify(wrapped));
    preferences.delete('session_secret');
  } finally {
    dek.fill(0);
  }
}

export async function unlockVault(password: string): Promise<void> {
  if (!isVaultMode()) {
    return;
  }

  const requestedEpoch = vaultEpoch;

  const run = async () => {
    if (vaultEpoch !== requestedEpoch) {
      throw new VaultLockedError();
    }

    clearActiveDek();

    let candidateDek: Buffer;
    const storedWrapped = preferences.get(VAULT_KEY_PREF);
    if (storedWrapped) {
      const parsed = parseWrappedVaultKey(storedWrapped);
      candidateDek = await unwrapDek(parsed, password);
    } else if (fs.existsSync(KEY_PATH)) {
      const existingLegacyKey = fs.readFileSync(KEY_PATH);
      try {
        const wrapped = await wrapDek(existingLegacyKey, password);
        if (vaultEpoch !== requestedEpoch) {
          existingLegacyKey.fill(0);
          throw new VaultLockedError();
        }
        preferences.set(VAULT_KEY_PREF, JSON.stringify(wrapped));
        secureDeleteFile(KEY_PATH);
        candidateDek = existingLegacyKey;
      } catch (err) {
        existingLegacyKey.fill(0);
        throw err;
      }
    } else {
      const freshDek = crypto.randomBytes(32);
      try {
        const wrapped = await wrapDek(freshDek, password);
        if (vaultEpoch !== requestedEpoch) {
          freshDek.fill(0);
          throw new VaultLockedError();
        }
        preferences.set(VAULT_KEY_PREF, JSON.stringify(wrapped));
        candidateDek = freshDek;
      } catch (err) {
        freshDek.fill(0);
        throw err;
      }
    }

    if (vaultEpoch !== requestedEpoch) {
      candidateDek.fill(0);
      throw new VaultLockedError();
    }

    activeDek = candidateDek;
    preferences.delete('session_secret');

    // One-time migration: encrypt legacy plaintext endpoint/bucket fields in SQLite.
    for (const row of connections.getAll()) {
      if (vaultEpoch !== requestedEpoch) {
        clearActiveDek();
        throw new VaultLockedError();
      }
      const needsEndpoint = !row.endpoint.startsWith(ENC_FIELD_PREFIX);
      const needsBucket = row.bucket !== null && !row.bucket.startsWith(ENC_FIELD_PREFIX);
      if (needsEndpoint || needsBucket) {
        const encryptedEndpoint = needsEndpoint ? encryptField(row.endpoint) : row.endpoint;
        const encryptedBucket =
          row.bucket === null
            ? null
            : needsBucket
              ? encryptField(row.bucket)
              : row.bucket;
        connections.updateEncryptedFields(row.id, encryptedEndpoint, encryptedBucket);
      }
    }

    tightenFilePermissions(DATA_DIR, [
      path.join(DATA_DIR, 's3finder.db'),
      path.join(DATA_DIR, 's3finder.db-wal'),
      path.join(DATA_DIR, 's3finder.db-shm'),
    ]);
  };

  const next = unlockQueue.then(run, run);
  unlockQueue = next.catch(() => {});
  return next;
}

export function lockVault(): void {
  vaultEpoch += 1;
  clearActiveDek();
}

export function resetVaultStorage(): void {
  lockVault();
  secureDeleteFile(KEY_PATH);
}

export interface EncryptedData {
  encrypted: string;
  iv: string;
  tag: string;
}

export function encrypt(plaintext: string): EncryptedData {
  const key = getActiveKey();
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  let encrypted = cipher.update(plaintext, 'utf8', 'hex');
  encrypted += cipher.final('hex');

  return {
    encrypted,
    iv: iv.toString('hex'),
    tag: cipher.getAuthTag().toString('hex'),
  };
}

export function decrypt(data: EncryptedData): string {
  const key = getActiveKey();
  const decipher = crypto.createDecipheriv(
    ALGORITHM,
    key,
    Buffer.from(data.iv, 'hex')
  );
  decipher.setAuthTag(Buffer.from(data.tag, 'hex'));

  let decrypted = decipher.update(data.encrypted, 'hex', 'utf8');
  decrypted += decipher.final('utf8');

  return decrypted;
}

// pack/unpack serialize the {encrypted, iv, tag} triple into a single JSON string
// so each encrypted credential fits in one TEXT column instead of three.
export function pack(data: EncryptedData): string {
  return JSON.stringify(data);
}

export function unpack(packed: string): EncryptedData {
  return JSON.parse(packed);
}

// Convenience functions
export function encryptAndPack(plaintext: string): string {
  return pack(encrypt(plaintext));
}

export function unpackAndDecrypt(packed: string): string {
  return decrypt(unpack(packed));
}

export function encryptField(plaintext: string): string {
  if (!isVaultMode()) {
    return plaintext;
  }
  return `${ENC_FIELD_PREFIX}${encryptAndPack(plaintext)}`;
}

export function decryptField(value: string): string {
  if (!value.startsWith(ENC_FIELD_PREFIX)) {
    return value;
  }
  return unpackAndDecrypt(value.slice(ENC_FIELD_PREFIX.length));
}

export function decryptOptionalField(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  return decryptField(value);
}
