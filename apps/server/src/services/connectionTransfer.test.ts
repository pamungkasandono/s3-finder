import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  EXPORT_FORMAT,
  EXPORT_VERSION,
  InvalidExportPasswordError,
  decryptConnectionsExport,
  encryptConnectionsExport,
  validateExportPassword,
  type ExportedConnectionItem,
} from './connectionTransfer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_ROOT = path.resolve(__dirname, '..', '..');

const SAMPLE_ITEMS: ExportedConnectionItem[] = [
  {
    name: 'dev-minio',
    endpoint: 'http://127.0.0.1:9000',
    region: 'us-east-1',
    accessKey: 'AKIA_DEV_ACCESS',
    secretKey: 'SECRET_DEV_KEY',
    forcePathStyle: true,
    bucket: null,
  },
  {
    name: 'gcs-pinned',
    endpoint: 'https://storage.googleapis.com',
    region: 'asia-east1',
    accessKey: 'GOOG_ACCESS_1',
    secretKey: 'GOOG_SECRET_2',
    forcePathStyle: true,
    bucket: 'my-team-bucket',
  },
];

describe('validateExportPassword', () => {
  it('enforces 8+ chars with lower, upper, digit, and special character', () => {
    assert.equal(validateExportPassword('Ab1!xyz').valid, false); // 7 chars
    assert.equal(validateExportPassword('ABCDEFG1!').valid, false); // no lowercase
    assert.equal(validateExportPassword('abcdefg1!').valid, false); // no uppercase
    assert.equal(validateExportPassword('Abcdefg!!').valid, false); // no digit
    assert.equal(validateExportPassword('Abcdefg12').valid, false); // no special
    assert.equal(validateExportPassword('Ab1!xyzw').valid, true);
    assert.equal(validateExportPassword('TeamShare#2026').valid, true);
  });
});

describe('connectionTransfer encrypt/decrypt', () => {
  it('encrypts and decrypts connections round-trip with valid file password', async () => {
    const filePw = 'FilePass!2026';
    const envelope = await encryptConnectionsExport(SAMPLE_ITEMS, filePw);

    assert.equal(envelope.format, EXPORT_FORMAT);
    assert.equal(envelope.version, EXPORT_VERSION);
    assert.equal(envelope.algorithm, 'aes-256-gcm');
    assert.equal(envelope.kdf, 'scrypt');

    const serialized = JSON.stringify(envelope);
    assert.equal(serialized.includes('AKIA_DEV_ACCESS'), false);
    assert.equal(serialized.includes('SECRET_DEV_KEY'), false);

    const decoded = await decryptConnectionsExport(serialized, filePw);
    assert.ok(decoded.exportedAt);
    assert.deepEqual(decoded.connections, SAMPLE_ITEMS);
  });

  it('rejects weak file password during encryption', async () => {
    await assert.rejects(
      () => encryptConnectionsExport(SAMPLE_ITEMS, 'weak'),
      (err) => err instanceof InvalidExportPasswordError && err.status === 400
    );
  });

  it('rejects wrong file password during decryption', async () => {
    const envelope = await encryptConnectionsExport(SAMPLE_ITEMS, 'CorrectFile!1');
    await assert.rejects(
      () => decryptConnectionsExport(JSON.stringify(envelope), 'WrongFile!1'),
      (err) => err instanceof InvalidExportPasswordError && err.status === 400
    );
  });

  it('rejects tampered ciphertext, tampered auth tag, and invalid format', async () => {
    const envelope = await encryptConnectionsExport(SAMPLE_ITEMS, 'CorrectFile!1');

    const tamperedCipher = {
      ...envelope,
      ciphertext: (envelope.ciphertext.startsWith('A') ? 'B' : 'A') + envelope.ciphertext.slice(1),
    };
    await assert.rejects(
      () => decryptConnectionsExport(JSON.stringify(tamperedCipher), 'CorrectFile!1'),
      (err) => err instanceof InvalidExportPasswordError
    );

    const tamperedTag = {
      ...envelope,
      tag: (envelope.tag.startsWith('A') ? 'B' : 'A') + envelope.tag.slice(1),
    };
    await assert.rejects(
      () => decryptConnectionsExport(JSON.stringify(tamperedTag), 'CorrectFile!1'),
      (err) => err instanceof InvalidExportPasswordError
    );

    const badFormat = { ...envelope, format: 'other-app' };
    await assert.rejects(
      () => decryptConnectionsExport(JSON.stringify(badFormat), 'CorrectFile!1'),
      (err) => err instanceof InvalidExportPasswordError
    );
  });

  it('rejects oversized scrypt cost parameters to prevent DoS', async () => {
    const envelope = await encryptConnectionsExport(SAMPLE_ITEMS, 'CorrectFile!1');
    const oversizedN = { ...envelope, N: 262144 };
    await assert.rejects(
      () => decryptConnectionsExport(JSON.stringify(oversizedN), 'CorrectFile!1'),
      (err) => err instanceof InvalidExportPasswordError
    );
  });
});

describe('connectionTransfer HTTP & atomic DB transaction (isolated subprocess)', () => {
  it('exports from sender vault, imports atomically into recipient vault, handles conflicts, and rolls back on error', () => {
    const senderDir = fs.mkdtempSync(path.join(os.tmpdir(), 's3finder-export-sender-'));
    const recipientDir = fs.mkdtempSync(path.join(os.tmpdir(), 's3finder-import-recip-'));
    const tsxBin = path.join(
      SERVER_ROOT,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'tsx.cmd' : 'tsx'
    );

    try {
      const senderScript = `
        import assert from 'node:assert/strict';
        import express from 'express';
        import session from 'express-session';
        import http from 'node:http';
        import { connections, closeDb } from './src/services/db.ts';
        import { encryptAndPack, encryptField } from './src/services/crypto.ts';
        import { setAdminPassword, login, requireAuth } from './src/middleware/auth.ts';
        import connectionsRouter from './src/routes/connections.ts';

        await setAdminPassword('SenderMaster!2026');
        const app = express();
        app.use(express.json());
        app.use(session({ secret: 'test-secret', resave: false, saveUninitialized: false }));
        app.post('/api/auth/login', login);
        app.use('/api/connections', requireAuth, connectionsRouter);

        const server = http.createServer(app);
        await new Promise((r) => server.listen(0, '127.0.0.1', r));
        const port = server.address().port;
        const base = 'http://127.0.0.1:' + port;

        const loginRes = await fetch(base + '/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: 'SenderMaster!2026' }),
        });
        assert.equal(loginRes.status, 200);
        const cookie = loginRes.headers.get('set-cookie').split(';')[0];

        connections.create(
          'shared-minio',
          encryptField('http://127.0.0.1:9000'),
          'us-east-1',
          encryptAndPack('AKIA_SENDER'),
          encryptAndPack('SECRET_SENDER'),
          1,
          encryptField('team-bucket')
        );

        const badMaster = await fetch(base + '/api/connections/export', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ masterPassword: 'WrongMaster!2026', filePassword: 'FileShare!2026' }),
        });
        assert.equal(badMaster.status, 403);

        const goodExport = await fetch(base + '/api/connections/export', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ masterPassword: 'SenderMaster!2026', filePassword: 'FileShare!2026' }),
        });
        assert.equal(goodExport.status, 200);
        const exported = await goodExport.json();
        assert.equal(exported.filename.endsWith('.s3finder'), true);
        assert.equal(exported.count, 1);
        const fsMod = await import('node:fs');
        fsMod.writeFileSync(${JSON.stringify(path.join(senderDir, 'exported.json'))}, JSON.stringify(exported), 'utf8');

        await new Promise((r) => server.close(r));
        closeDb();
      `;

      execFileSync(tsxBin, ['--input-type=module', '-e', senderScript], {
        cwd: SERVER_ROOT,
        env: { ...process.env, DATA_DIR: senderDir, DESKTOP_MODE: 'true' },
        stdio: 'pipe',
      });
      const exportedJson = JSON.parse(fs.readFileSync(path.join(senderDir, 'exported.json'), 'utf8'));

      const recipientScript = `
        import assert from 'node:assert/strict';
        import express from 'express';
        import session from 'express-session';
        import http from 'node:http';
        import { connections, closeDb, runInTransaction } from './src/services/db.ts';
        import { encryptAndPack, encryptField, decryptField, decryptOptionalField, unpackAndDecrypt } from './src/services/crypto.ts';
        import { encryptConnectionsExport } from './src/services/connectionTransfer.ts';
        import { setAdminPassword, login, requireAuth } from './src/middleware/auth.ts';
        import connectionsRouter from './src/routes/connections.ts';

        await setAdminPassword('RecipMaster!2026');
        const app = express();
        app.use(express.json());
        app.use(session({ secret: 'test-secret-2', resave: false, saveUninitialized: false }));
        app.post('/api/auth/login', login);
        app.use('/api/connections', requireAuth, connectionsRouter);

        const server = http.createServer(app);
        await new Promise((r) => server.listen(0, '127.0.0.1', r));
        const port = server.address().port;
        const base = 'http://127.0.0.1:' + port;

        const loginRes = await fetch(base + '/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: 'RecipMaster!2026' }),
        });
        assert.equal(loginRes.status, 200);
        const cookie = loginRes.headers.get('set-cookie').split(';')[0];

        const exportContent = ${JSON.stringify(exportedJson.content)};

        // 1. Fresh import succeeds and re-encrypts with recipient vault key
        const res1 = await fetch(base + '/api/connections/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ fileContent: exportContent, filePassword: 'FileShare!2026', conflictStrategy: 'skip' }),
        });
        assert.equal(res1.status, 200);
        const json1 = await res1.json();
        assert.equal(json1.imported, 1);

        const row = connections.getAll()[0];
        assert.equal(row.name, 'shared-minio');
        assert.ok(row.endpoint.startsWith('enc:v1:'));
        assert.equal(decryptField(row.endpoint), 'http://127.0.0.1:9000');
        assert.equal(decryptOptionalField(row.bucket), 'team-bucket');
        assert.equal(unpackAndDecrypt(row.access_key_enc), 'AKIA_SENDER');
        assert.equal(unpackAndDecrypt(row.secret_key_enc), 'SECRET_SENDER');

        // 2. Skip vs Rename vs Overwrite conflict strategies
        const resSkip = await fetch(base + '/api/connections/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ fileContent: exportContent, filePassword: 'FileShare!2026', conflictStrategy: 'skip' }),
        });
        assert.equal((await resSkip.json()).skipped, 1);

        const resRename = await fetch(base + '/api/connections/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ fileContent: exportContent, filePassword: 'FileShare!2026', conflictStrategy: 'rename' }),
        });
        assert.equal((await resRename.json()).imported, 1);
        assert.equal(connections.count(), 2);

        const resOverwrite = await fetch(base + '/api/connections/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ fileContent: exportContent, filePassword: 'FileShare!2026', conflictStrategy: 'overwrite' }),
        });
        assert.equal((await resOverwrite.json()).updated, 1);
        assert.equal(connections.count(), 2);

        // 3. Invalid URL and empty export rejection
        const emptyEnv = await encryptConnectionsExport([], 'FileShare!2026');
        const resEmpty = await fetch(base + '/api/connections/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ fileContent: JSON.stringify(emptyEnv), filePassword: 'FileShare!2026' }),
        });
        assert.equal(resEmpty.status, 400);

        const badUrlEnv = await encryptConnectionsExport([
          { name: 'bad-proto', endpoint: 'javascript:alert(1)', region: 'us-east-1', accessKey: 'A', secretKey: 'B', forcePathStyle: true, bucket: null }
        ], 'FileShare!2026');
        const resBadUrl = await fetch(base + '/api/connections/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ fileContent: JSON.stringify(badUrlEnv), filePassword: 'FileShare!2026' }),
        });
        const jsonBadUrl = await resBadUrl.json();
        assert.equal(jsonBadUrl.imported, 0);
        assert.equal(jsonBadUrl.failed.length, 1);

        // 4. Transaction rollback guarantees no partial DB write on failure
        const countBefore = connections.count();
        assert.throws(() => {
          runInTransaction(() => {
            connections.create('temp-rollback', encryptField('https://example.com'), 'us-east-1', encryptAndPack('A'), encryptAndPack('B'), 1, null);
            throw new Error('forced rollback');
          });
        });
        assert.equal(connections.count(), countBefore);

        await new Promise((r) => server.close(r));
        closeDb();
      `;

      execFileSync(tsxBin, ['--input-type=module', '-e', recipientScript], {
        cwd: SERVER_ROOT,
        env: { ...process.env, DATA_DIR: recipientDir, DESKTOP_MODE: 'true' },
        stdio: 'pipe',
      });
    } finally {
      fs.rmSync(senderDir, { recursive: true, force: true });
      fs.rmSync(recipientDir, { recursive: true, force: true });
    }
  });
});
