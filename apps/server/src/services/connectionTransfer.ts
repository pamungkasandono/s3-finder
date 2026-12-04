import crypto from 'crypto';
import { deriveVaultKek } from './vault.js';

export const EXPORT_FORMAT = 's3finder-connections';
export const EXPORT_VERSION = 1;
export const EXPORT_EXTENSION = '.s3finder';

const EXPORT_SCRYPT_N = 32768;
const EXPORT_SCRYPT_R = 8;
const EXPORT_SCRYPT_P = 1;
const MAX_ALLOWED_SCRYPT_N = 131072;
const MAX_ALLOWED_SCRYPT_R = 16;
const MAX_ALLOWED_SCRYPT_P = 4;
const EXPORT_SALT_BYTES = 16;
const EXPORT_IV_BYTES = 12;
const EXPORT_AAD = Buffer.from(`${EXPORT_FORMAT}:v${EXPORT_VERSION}`, 'utf8');

export class InvalidExportPasswordError extends Error {
  readonly code = 'INVALID_EXPORT_PASSWORD';
  readonly status = 400;

  constructor(message = 'Invalid file password or corrupted export file') {
    super(message);
    this.name = 'InvalidExportPasswordError';
  }
}

export interface ExportedConnectionItem {
  name: string;
  endpoint: string;
  region: string;
  accessKey: string;
  secretKey: string;
  forcePathStyle: boolean;
  bucket: string | null;
}

export interface ExportedConnectionsPayload {
  exportedAt: string;
  connections: ExportedConnectionItem[];
}

export interface S3FinderExportEnvelope {
  format: typeof EXPORT_FORMAT;
  version: typeof EXPORT_VERSION;
  algorithm: 'aes-256-gcm';
  kdf: 'scrypt';
  N: number;
  r: number;
  p: number;
  salt: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

export function validateExportPassword(password: string): { valid: boolean; reason?: string } {
  if (typeof password !== 'string' || password.length < 8) {
    return { valid: false, reason: 'File password must be at least 8 characters' };
  }
  if (!/[a-z]/.test(password)) {
    return { valid: false, reason: 'File password must contain a lowercase letter' };
  }
  if (!/[A-Z]/.test(password)) {
    return { valid: false, reason: 'File password must contain an uppercase letter' };
  }
  if (!/[0-9]/.test(password)) {
    return { valid: false, reason: 'File password must contain a number' };
  }
  if (!/[^a-zA-Z0-9]/.test(password)) {
    return { valid: false, reason: 'File password must contain a special character' };
  }
  return { valid: true };
}

export async function encryptConnectionsExport(
  items: ExportedConnectionItem[],
  filePassword: string
): Promise<S3FinderExportEnvelope> {
  const pwCheck = validateExportPassword(filePassword);
  if (!pwCheck.valid) {
    throw new InvalidExportPasswordError(pwCheck.reason);
  }

  const salt = crypto.randomBytes(EXPORT_SALT_BYTES);
  const iv = crypto.randomBytes(EXPORT_IV_BYTES);
  const key = await deriveVaultKek(filePassword, salt, {
    N: EXPORT_SCRYPT_N,
    r: EXPORT_SCRYPT_R,
    p: EXPORT_SCRYPT_P,
  });

  try {
    const payload: ExportedConnectionsPayload = {
      exportedAt: new Date().toISOString(),
      connections: items,
    };
    const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(EXPORT_AAD);
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();

    return {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      algorithm: 'aes-256-gcm',
      kdf: 'scrypt',
      N: EXPORT_SCRYPT_N,
      r: EXPORT_SCRYPT_R,
      p: EXPORT_SCRYPT_P,
      salt: salt.toString('base64'),
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: encrypted.toString('base64'),
    };
  } finally {
    key.fill(0);
  }
}

function isPowerOfTwo(n: number): boolean {
  return n > 1 && (n & (n - 1)) === 0;
}

function parseEnvelope(rawContent: string): S3FinderExportEnvelope {
  let parsed: Partial<S3FinderExportEnvelope>;
  try {
    parsed = JSON.parse(rawContent) as Partial<S3FinderExportEnvelope>;
  } catch {
    throw new InvalidExportPasswordError('Invalid .s3finder export file format');
  }

  if (
    !parsed ||
    parsed.format !== EXPORT_FORMAT ||
    parsed.version !== EXPORT_VERSION ||
    parsed.algorithm !== 'aes-256-gcm' ||
    parsed.kdf !== 'scrypt' ||
    !Number.isInteger(parsed.N) ||
    !Number.isInteger(parsed.r) ||
    !Number.isInteger(parsed.p) ||
    typeof parsed.salt !== 'string' ||
    typeof parsed.iv !== 'string' ||
    typeof parsed.tag !== 'string' ||
    typeof parsed.ciphertext !== 'string'
  ) {
    throw new InvalidExportPasswordError('Unsupported or corrupted .s3finder export file');
  }

  if (
    !isPowerOfTwo(parsed.N!) ||
    parsed.N! < 1024 ||
    parsed.N! > MAX_ALLOWED_SCRYPT_N ||
    parsed.r! < 1 ||
    parsed.r! > MAX_ALLOWED_SCRYPT_R ||
    parsed.p! < 1 ||
    parsed.p! > MAX_ALLOWED_SCRYPT_P
  ) {
    throw new InvalidExportPasswordError('Unsupported encryption parameters in export file');
  }

  return parsed as S3FinderExportEnvelope;
}

export async function decryptConnectionsExport(
  rawContent: string,
  filePassword: string
): Promise<ExportedConnectionsPayload> {
  if (typeof filePassword !== 'string' || !filePassword) {
    throw new InvalidExportPasswordError('File password is required');
  }

  const envelope = parseEnvelope(rawContent);
  const salt = Buffer.from(envelope.salt, 'base64');
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');

  if (salt.length < 8 || iv.length !== EXPORT_IV_BYTES || tag.length !== 16 || ciphertext.length === 0) {
    throw new InvalidExportPasswordError('Corrupted .s3finder export file');
  }

  const key = await deriveVaultKek(filePassword, salt, {
    N: envelope.N,
    r: envelope.r,
    p: envelope.p,
  });

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(EXPORT_AAD);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const payload = JSON.parse(decrypted.toString('utf8')) as Partial<ExportedConnectionsPayload>;
    if (!payload || !Array.isArray(payload.connections)) {
      throw new InvalidExportPasswordError('Corrupted export payload');
    }
    return {
      exportedAt: typeof payload.exportedAt === 'string' ? payload.exportedAt : '',
      connections: payload.connections,
    };
  } catch (err) {
    if (err instanceof InvalidExportPasswordError) {
      throw err;
    }
    throw new InvalidExportPasswordError('Invalid file password or corrupted export file');
  } finally {
    key.fill(0);
  }
}
