import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  wrapDek,
  unwrapDek,
  parseWrappedVaultKey,
  secureDeleteFile,
} from './vault.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_ROOT = path.resolve(__dirname, '..', '..');

describe('vault key wrapping', () => {
  it('wraps and unwraps a 32-byte DEK with the right password', async () => {
    const dek = crypto.randomBytes(32);
    const wrapped = await wrapDek(dek, 'StrongVaultPass!123');
    const serialized = JSON.stringify(wrapped);
    const parsed = parseWrappedVaultKey(serialized);
    const unwrapped = await unwrapDek(parsed, 'StrongVaultPass!123');
    assert.deepEqual(unwrapped, dek);
    dek.fill(0);
    unwrapped.fill(0);
  });

  it('rejects unwrapping with a wrong password', async () => {
    const dek = crypto.randomBytes(32);
    const wrapped = await wrapDek(dek, 'RightPass!1234');
    await assert.rejects(() => unwrapDek(wrapped, 'WrongPass!1234'));
    dek.fill(0);
  });

  it('rejects tampered auth tag or ciphertext', async () => {
    const dek = crypto.randomBytes(32);
    const wrapped = await wrapDek(dek, 'RightPass!1234');
    const tamperedTag = {
      ...wrapped,
      tag: (wrapped.tag.startsWith('ff') ? '00' : 'ff') + wrapped.tag.slice(2),
    };
    await assert.rejects(() => unwrapDek(tamperedTag, 'RightPass!1234'));

    const tamperedCipher = {
      ...wrapped,
      encrypted: (wrapped.encrypted.startsWith('ff') ? '00' : 'ff') + wrapped.encrypted.slice(2),
    };
    await assert.rejects(() => unwrapDek(tamperedCipher, 'RightPass!1234'));
    dek.fill(0);
  });

  it('rejects malformed wrapped vault key payloads', () => {
    assert.throws(() => parseWrappedVaultKey('{}'));
    assert.throws(() => parseWrappedVaultKey('{"version":2}'));
    assert.throws(() => parseWrappedVaultKey('not-json'));
  });
});

describe('secureDeleteFile', () => {
  it('deletes an existing file and is a no-op if missing', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 's3finder-sec-del-'));
    try {
      const target = path.join(tmpDir, 'secret.key');
      fs.writeFileSync(target, crypto.randomBytes(32));
      assert.equal(fs.existsSync(target), true);

      secureDeleteFile(target);
      assert.equal(fs.existsSync(target), false);

      // Should not throw if already deleted
      secureDeleteFile(target);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('desktop vault migration & lifecycle (isolated subprocess)', () => {
  it('migrates legacy encryption.key + plaintext endpoint/bucket, locks, and re-unlocks', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 's3finder-vault-e2e-'));
    try {
      const legacyKeyPath = path.join(tmpDir, 'encryption.key');
      const legacyKey = crypto.randomBytes(32);
      fs.writeFileSync(legacyKeyPath, legacyKey, { mode: 0o600 });

      const encryptLegacy = (plaintext: string): string => {
        const iv = crypto.randomBytes(16);
        const cipher = crypto.createCipheriv('aes-256-gcm', legacyKey, iv);
        let encrypted = cipher.update(plaintext, 'utf8', 'hex');
        encrypted += cipher.final('hex');
        return JSON.stringify({
          encrypted,
          iv: iv.toString('hex'),
          tag: cipher.getAuthTag().toString('hex'),
        });
      };

      const accessEnc = encryptLegacy('AKIA_TEST_ACCESS');
      const secretEnc = encryptLegacy('SECRET_TEST_KEY');

      const tsxBin = path.join(
        SERVER_ROOT,
        'node_modules',
        '.bin',
        process.platform === 'win32' ? 'tsx.cmd' : 'tsx'
      );

      // Step 1: Seed legacy DB & plaintext connection before DESKTOP_MODE is enabled
      const seedScript = `
        import { connections, preferences, closeDb } from './src/services/db.ts';
        preferences.set('session_secret', 'legacy-persisted-secret');
        connections.create('prod-minio', 'https://s3.internal.example', 'ap-southeast-1', ${JSON.stringify(accessEnc)}, ${JSON.stringify(secretEnc)}, 1, 'my-pinned-bucket');
        closeDb();
      `;
      execFileSync(tsxBin, ['--input-type=module', '-e', seedScript], {
        cwd: SERVER_ROOT,
        env: { ...process.env, DATA_DIR: tmpDir, DESKTOP_MODE: 'false' },
        stdio: 'pipe',
      });

      // Step 2: Boot in DESKTOP_MODE=true and verify locked state, migration, lock, wrong pass, re-unlock
      const testScript = `
        import assert from 'node:assert/strict';
        import fs from 'node:fs';
        import path from 'node:path';
        import db, { connections, preferences, rateLimits, closeDb, resetAllData } from './src/services/db.ts';
        import {
          isVaultMode,
          isVaultUnlocked,
          initializeVault,
          unlockVault,
          lockVault,
          resetVaultStorage,
          unpackAndDecrypt,
          decryptField,
          decryptOptionalField,
        } from './src/services/crypto.ts';
        import { ENC_FIELD_PREFIX, VAULT_KEY_PREF } from './src/services/vault.ts';

        assert.equal(isVaultMode(), true);
        assert.equal(isVaultUnlocked(), false);
        assert.equal(fs.existsSync(path.join(process.env.DATA_DIR, 'encryption.key')), true);

        const rowBefore = connections.getAll()[0];
        assert.throws(
          () => unpackAndDecrypt(rowBefore.access_key_enc),
          (err) => err && err.code === 'VAULT_LOCKED'
        );

        await unlockVault('CorrectMaster!2026');
        assert.equal(isVaultUnlocked(), true);
        assert.equal(fs.existsSync(path.join(process.env.DATA_DIR, 'encryption.key')), false);
        assert.ok(preferences.get(VAULT_KEY_PREF));
        assert.equal(preferences.get('session_secret'), null);

        const rowAfter = connections.getAll()[0];
        assert.ok(rowAfter.endpoint.startsWith(ENC_FIELD_PREFIX));
        assert.ok(rowAfter.bucket && rowAfter.bucket.startsWith(ENC_FIELD_PREFIX));
        assert.equal(decryptField(rowAfter.endpoint), 'https://s3.internal.example');
        assert.equal(decryptOptionalField(rowAfter.bucket), 'my-pinned-bucket');
        assert.equal(unpackAndDecrypt(rowAfter.access_key_enc), 'AKIA_TEST_ACCESS');
        assert.equal(unpackAndDecrypt(rowAfter.secret_key_enc), 'SECRET_TEST_KEY');

        lockVault();
        assert.equal(isVaultUnlocked(), false);
        assert.throws(
          () => decryptField(rowAfter.endpoint),
          (err) => err && err.code === 'VAULT_LOCKED'
        );
        assert.throws(
          () => unpackAndDecrypt(rowAfter.access_key_enc),
          (err) => err && err.code === 'VAULT_LOCKED'
        );

        await assert.rejects(() => unlockVault('WrongMaster!2026'));
        assert.equal(isVaultUnlocked(), false);

        await unlockVault('CorrectMaster!2026');
        assert.equal(isVaultUnlocked(), true);
        assert.equal(decryptField(rowAfter.endpoint), 'https://s3.internal.example');
        assert.equal(unpackAndDecrypt(rowAfter.secret_key_enc), 'SECRET_TEST_KEY');

        // Race check: lockVault() while unlockVault() is awaiting scrypt must cancel unlock
        lockVault();
        const inFlightUnlock = unlockVault('CorrectMaster!2026');
        lockVault();
        await assert.rejects(
          () => inFlightUnlock,
          (err) => err && err.code === 'VAULT_LOCKED'
        );
        assert.equal(isVaultUnlocked(), false);

        // Concurrent double-submit unlockVault() calls must serialize cleanly
        await Promise.all([
          unlockVault('CorrectMaster!2026'),
          unlockVault('CorrectMaster!2026'),
        ]);
        assert.equal(isVaultUnlocked(), true);
        assert.equal(decryptField(rowAfter.endpoint), 'https://s3.internal.example');

        // Seed rate limit & session rows then test full vault reset -> setup flow
        rateLimits.upsert('127.0.0.1', 3, Date.now(), null, 3, Date.now(), null);
        db.prepare('INSERT INTO sessions (sid, sess, expired) VALUES (?, ?, ?)').run('sid-1', '{}', Date.now() + 60000);
        resetVaultStorage();
        resetAllData();

        assert.equal(isVaultUnlocked(), false);
        assert.equal(connections.count(), 0);
        assert.equal(preferences.get(VAULT_KEY_PREF), null);
        assert.equal(rateLimits.get('127.0.0.1'), undefined);
        assert.equal((db.prepare('SELECT COUNT(*) as c FROM sessions').get()).c, 0);

        await initializeVault('BrandNewPass!2026');
        await unlockVault('BrandNewPass!2026');
        assert.equal(isVaultUnlocked(), true);
        assert.ok(preferences.get(VAULT_KEY_PREF));

        closeDb();
      `;
      execFileSync(tsxBin, ['--input-type=module', '-e', testScript], {
        cwd: SERVER_ROOT,
        env: { ...process.env, DATA_DIR: tmpDir, DESKTOP_MODE: 'true' },
        stdio: 'pipe',
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
