import crypto from 'crypto';
import fs from 'fs';

export const VAULT_KEY_PREF = 'vault_wrapped_key';
export const ENC_FIELD_PREFIX = 'enc:v1:';

const VAULT_SCRYPT_N = 32768;
const VAULT_SCRYPT_R = 8;
const VAULT_SCRYPT_P = 1;
const VAULT_SCRYPT_MAXMEM = 128 * 1024 * 1024;
const VAULT_KEY_BYTES = 32;
const VAULT_SALT_BYTES = 16;
const VAULT_IV_BYTES = 12;

export interface WrappedVaultKey {
  version: 1;
  algorithm: 'aes-256-gcm';
  kdf: 'scrypt';
  N: number;
  r: number;
  p: number;
  salt: string;
  iv: string;
  tag: string;
  encrypted: string;
}

export class VaultLockedError extends Error {
  readonly code = 'VAULT_LOCKED';
  readonly status = 401;

  constructor(message = 'Vault is locked. Please log in again.') {
    super(message);
    this.name = 'VaultLockedError';
  }
}

export function deriveVaultKek(
  password: string,
  salt: Buffer,
  params: { N?: number; r?: number; p?: number } = {}
): Promise<Buffer> {
  const N = params.N ?? VAULT_SCRYPT_N;
  const r = params.r ?? VAULT_SCRYPT_R;
  const p = params.p ?? VAULT_SCRYPT_P;

  return new Promise((resolve, reject) => {
    crypto.scrypt(
      password,
      salt,
      VAULT_KEY_BYTES,
      { N, r, p, maxmem: VAULT_SCRYPT_MAXMEM },
      (err, derivedKey) => {
        if (err) {
          reject(err);
        } else {
          resolve(derivedKey);
        }
      }
    );
  });
}

export async function wrapDek(dek: Buffer, password: string): Promise<WrappedVaultKey> {
  if (dek.length !== VAULT_KEY_BYTES) {
    throw new Error(`Invalid DEK length: expected ${VAULT_KEY_BYTES} bytes, got ${dek.length}`);
  }

  const salt = crypto.randomBytes(VAULT_SALT_BYTES);
  const iv = crypto.randomBytes(VAULT_IV_BYTES);
  const kek = await deriveVaultKek(password, salt, {
    N: VAULT_SCRYPT_N,
    r: VAULT_SCRYPT_R,
    p: VAULT_SCRYPT_P,
  });

  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', kek, iv);
    const encrypted = Buffer.concat([cipher.update(dek), cipher.final()]);
    const tag = cipher.getAuthTag();

    return {
      version: 1,
      algorithm: 'aes-256-gcm',
      kdf: 'scrypt',
      N: VAULT_SCRYPT_N,
      r: VAULT_SCRYPT_R,
      p: VAULT_SCRYPT_P,
      salt: salt.toString('hex'),
      iv: iv.toString('hex'),
      tag: tag.toString('hex'),
      encrypted: encrypted.toString('hex'),
    };
  } finally {
    kek.fill(0);
  }
}

export async function unwrapDek(wrapped: WrappedVaultKey, password: string): Promise<Buffer> {
  const salt = Buffer.from(wrapped.salt, 'hex');
  const iv = Buffer.from(wrapped.iv, 'hex');
  const tag = Buffer.from(wrapped.tag, 'hex');
  const ciphertext = Buffer.from(wrapped.encrypted, 'hex');

  const kek = await deriveVaultKek(password, salt, {
    N: wrapped.N,
    r: wrapped.r,
    p: wrapped.p,
  });

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', kek, iv);
    decipher.setAuthTag(tag);
    const dek = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    if (dek.length !== VAULT_KEY_BYTES) {
      dek.fill(0);
      throw new Error('Unwrapped DEK has unexpected length');
    }
    return dek;
  } finally {
    kek.fill(0);
  }
}

export function parseWrappedVaultKey(raw: string): WrappedVaultKey {
  const parsed = JSON.parse(raw) as Partial<WrappedVaultKey>;
  if (
    !parsed ||
    parsed.version !== 1 ||
    parsed.algorithm !== 'aes-256-gcm' ||
    parsed.kdf !== 'scrypt' ||
    !Number.isInteger(parsed.N) ||
    !Number.isInteger(parsed.r) ||
    !Number.isInteger(parsed.p) ||
    typeof parsed.salt !== 'string' ||
    typeof parsed.iv !== 'string' ||
    typeof parsed.tag !== 'string' ||
    typeof parsed.encrypted !== 'string'
  ) {
    throw new Error('Corrupted or unsupported vault key format');
  }
  return parsed as WrappedVaultKey;
}

export function secureDeleteFile(filePath: string): void {
  if (!fs.existsSync(filePath)) {
    return;
  }

  try {
    const stat = fs.statSync(filePath);
    const size = Math.max(stat.size, 32);
    const fd = fs.openSync(filePath, 'r+');
    try {
      const randomBuf = crypto.randomBytes(size);
      fs.writeSync(fd, randomBuf, 0, randomBuf.length, 0);
      fs.fsyncSync(fd);

      const zeroBuf = Buffer.alloc(size, 0);
      fs.writeSync(fd, zeroBuf, 0, zeroBuf.length, 0);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // Best-effort overwrite; proceed to unlink regardless.
  }

  fs.unlinkSync(filePath);
}

export function tightenFilePermissions(dirPath: string, filePaths: string[]): void {
  try {
    if (fs.existsSync(dirPath)) {
      fs.chmodSync(dirPath, 0o700);
    }
  } catch {
    // Platform or filesystem may not support POSIX mode bits (e.g. Windows).
  }

  for (const filePath of filePaths) {
    try {
      if (fs.existsSync(filePath)) {
        fs.chmodSync(filePath, 0o600);
      }
    } catch {
      // Ignore unsupported permission operations.
    }
  }
}
