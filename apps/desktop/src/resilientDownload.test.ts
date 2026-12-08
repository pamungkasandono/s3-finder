import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import {
  DownloadCancelledError,
  IntegrityMismatchError,
  downloadFileWithResume,
} from './resilientDownload.js';
import {
  isWindowsPortableInstall,
  parseContentRangeStart,
  parseMacManifest,
  pickMacZipAsset,
  pickWindowsPortableZipAsset,
  resolveMacAppBundlePath,
} from './updaterUtils.js';

function sha512Base64(buf: Buffer): string {
  return crypto.createHash('sha512').update(buf).digest('base64');
}

async function withServer(
  handler: http.RequestListener,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('updaterUtils macOS helpers', () => {
  it('picks arch-matched macOS zip asset and excludes blockmap', () => {
    const assets = [
      { name: 'S3-Finder-0.2.4-arm64.zip.blockmap', browser_download_url: 'https://x/bm' },
      { name: 'S3-Finder-0.2.4-arm64.dmg', browser_download_url: 'https://x/dmg' },
      { name: 'S3-Finder-0.2.4-x64.zip', browser_download_url: 'https://x/x64' },
      { name: 'S3-Finder-0.2.4-arm64.zip', browser_download_url: 'https://x/arm64' },
    ];
    assert.equal(pickMacZipAsset(assets, 'arm64')?.name, 'S3-Finder-0.2.4-arm64.zip');
    assert.equal(pickMacZipAsset(assets, 'x64')?.name, 'S3-Finder-0.2.4-x64.zip');
  });

  it('parses latest-mac.yml manifest entries including quoted and padded sha512', () => {
    const yml = [
      'version: 0.2.4',
      'files:',
      '  - url: S3-Finder-0.2.4-arm64.zip',
      "    sha512: 'abcDEF123456=='",
      '    size: 127617510',
      '  - url: S3-Finder-0.2.4-arm64.dmg',
      '    sha512: otherHash==',
      '    size: 132857700',
      'path: S3-Finder-0.2.4-arm64.zip',
      "sha512: 'abcDEF123456=='",
    ].join('\n');

    const entry = parseMacManifest(yml, 'S3-Finder-0.2.4-arm64.zip');
    assert.deepEqual(entry, {
      url: 'S3-Finder-0.2.4-arm64.zip',
      sha512: 'abcDEF123456==',
      size: 127617510,
    });
    assert.equal(parseMacManifest(yml, 'missing.zip'), null);
  });

  it('resolves writable .app bundle paths and rejects DMG / AppTranslocation paths', () => {
    assert.equal(
      resolveMacAppBundlePath('/Applications/S3 Finder.app/Contents/MacOS/S3 Finder'),
      '/Applications/S3 Finder.app'
    );
    assert.equal(
      resolveMacAppBundlePath('/Volumes/S3 Finder 0.2.4/S3 Finder.app/Contents/MacOS/S3 Finder'),
      null
    );
    assert.equal(
      resolveMacAppBundlePath('/private/var/folders/xx/AppTranslocation/ABC/d/S3 Finder.app/Contents/MacOS/S3 Finder'),
      null
    );
  });

  it('parses valid Content-Range headers and rejects invalid ones', () => {
    assert.deepEqual(parseContentRangeStart('bytes 512-1023/2048'), { start: 512, total: 2048 });
    assert.deepEqual(parseContentRangeStart('bytes 0-99/*'), { start: 0 });
    assert.equal(parseContentRangeStart('bytes 500-400/1000'), null);
    assert.equal(parseContentRangeStart('invalid'), null);
    assert.equal(parseContentRangeStart(null), null);
  });

  it('excludes Windows portable zips when picking macOS zip assets', () => {
    const assets = [
      { name: 'S3-Finder-Portable-0.2.8-win-x64.zip', browser_download_url: 'https://x/win-zip' },
      { name: 'S3-Finder-Portable-0.2.8-win-x64.zip.blockmap', browser_download_url: 'https://x/win-bm' },
      { name: 'S3-Finder-0.2.8-arm64.zip', browser_download_url: 'https://x/mac-arm64' },
    ];
    assert.equal(pickMacZipAsset(assets, 'x64')?.name, 'S3-Finder-0.2.8-arm64.zip');
    assert.equal(pickMacZipAsset(assets, 'arm64')?.name, 'S3-Finder-0.2.8-arm64.zip');
    assert.equal(
      pickMacZipAsset(
        [{ name: 'S3-Finder-Portable-0.2.8-win-x64.zip', browser_download_url: 'https://x/win-zip' }],
        'x64'
      ),
      undefined
    );
  });

  it('picks Windows portable zip assets and ignores macOS zips and blockmaps', () => {
    const assets = [
      { name: 'S3-Finder-0.2.8-arm64.zip', browser_download_url: 'https://x/mac-arm64' },
      { name: 'S3-Finder-Portable-0.2.8-win-x64.zip.blockmap', browser_download_url: 'https://x/win-bm' },
      { name: 'S3-Finder-Portable-0.2.8-win-x64.zip', browser_download_url: 'https://x/win-x64' },
    ];
    assert.equal(pickWindowsPortableZipAsset(assets, 'x64')?.name, 'S3-Finder-Portable-0.2.8-win-x64.zip');
    assert.equal(
      pickWindowsPortableZipAsset(
        [{ name: 'S3-Finder-0.2.8-arm64.zip', browser_download_url: 'https://x/mac-arm64' }],
        'x64'
      ),
      undefined
    );
  });

  it('detects Windows portable mode vs NSIS vs unpackaged / other OSes', () => {
    assert.equal(
      isWindowsPortableInstall({
        platform: 'darwin',
        isPackaged: true,
        execPath: '/Applications/S3 Finder.app/Contents/MacOS/S3 Finder',
        dirEntries: ['S3 Finder'],
      }),
      false
    );
    assert.equal(
      isWindowsPortableInstall({
        platform: 'win32',
        isPackaged: false,
        execPath: 'C:\\repo\\node_modules\\electron\\dist\\electron.exe',
        dirEntries: ['electron.exe'],
      }),
      false
    );
    assert.equal(
      isWindowsPortableInstall({
        platform: 'win32',
        isPackaged: true,
        execPath: 'C:\\Users\\dev\\AppData\\Local\\Programs\\s3-finder\\S3 Finder.exe',
        dirEntries: ['S3 Finder.exe', 'Uninstall S3 Finder.exe'],
      }),
      false
    );
    assert.equal(
      isWindowsPortableInstall({
        platform: 'win32',
        isPackaged: true,
        execPath: 'D:\\Tools\\S3-Finder\\S3 Finder.exe',
        dirEntries: ['S3 Finder.exe', 'resources'],
      }),
      true
    );
    assert.equal(
      isWindowsPortableInstall({
        platform: 'win32',
        isPackaged: true,
        execPath: 'C:\\Temp\\S3 Finder.exe',
        env: { PORTABLE_EXECUTABLE_DIR: 'D:\\Tools' },
      }),
      true
    );
  });
});

describe('resilientDownload', () => {
  it('downloads full file, verifies SHA-512, and renames .part to destination', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 's3finder-dl-ok-'));
    const payload = crypto.randomBytes(128 * 1024);
    const expectedHash = sha512Base64(payload);

    try {
      await withServer((_req, res) => {
        res.writeHead(200, { 'Content-Length': String(payload.length) });
        res.end(payload);
      }, async (baseUrl) => {
        const destPath = path.join(tmpDir, 'update.zip');
        const partPath = `${destPath}.part`;
        const result = await downloadFileWithResume({
          url: `${baseUrl}/update.zip`,
          destPath,
          partPath,
          expectedSha512Base64: expectedHash,
          expectedSize: payload.length,
        });

        assert.equal(result, destPath);
        assert.equal(fs.existsSync(destPath), true);
        assert.equal(fs.existsSync(partPath), false);
        assert.deepEqual(fs.readFileSync(destPath), payload);
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('resumes after mid-stream disconnect using HTTP Range 206 and completes cleanly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 's3finder-dl-resume-'));
    const payload = crypto.randomBytes(120 * 1024);
    const expectedHash = sha512Base64(payload);
    const splitAt = 48 * 1024;
    let requestCount = 0;

    try {
      await withServer((req, res) => {
        requestCount += 1;
        const rangeHeader = req.headers.range;
        if (requestCount === 1 && !rangeHeader) {
          res.writeHead(200, { 'Content-Length': String(payload.length) });
          res.write(payload.subarray(0, splitAt));
          setTimeout(() => res.socket?.destroy(), 15);
          return;
        }

        const match = String(rangeHeader || '').match(/^bytes=(\d+)-$/);
        assert(match, `Expected Range header, got: ${String(rangeHeader)}`);
        const start = Number(match[1]);
        assert.equal(start, splitAt);
        const slice = payload.subarray(start);
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${payload.length - 1}/${payload.length}`,
          'Content-Length': String(slice.length),
        });
        res.end(slice);
      }, async (baseUrl) => {
        const destPath = path.join(tmpDir, 'update.zip');
        const statusDetails: Array<string | undefined> = [];
        await downloadFileWithResume({
          url: `${baseUrl}/update.zip`,
          destPath,
          expectedSha512Base64: expectedHash,
          expectedSize: payload.length,
          maxRetries: 2,
          retryDelaysMs: [20, 20],
          onStatusDetail: (d) => statusDetails.push(d),
        });

        assert.equal(requestCount, 2);
        assert.deepEqual(fs.readFileSync(destPath), payload);
        assert.ok(statusDetails.some((d) => typeof d === 'string' && d.includes('Retrying')));
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('recovers from stall timeout mid-stream and resumes from partial bytes', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 's3finder-dl-stall-'));
    const payload = crypto.randomBytes(64 * 1024);
    const expectedHash = sha512Base64(payload);
    const splitAt = 24 * 1024;
    let requestCount = 0;

    try {
      await withServer((req, res) => {
        requestCount += 1;
        if (requestCount === 1) {
          // Send first chunk then deliberately hang forever without closing
          res.writeHead(200, { 'Content-Length': String(payload.length) });
          res.write(payload.subarray(0, splitAt));
          return;
        }

        const match = String(req.headers.range || '').match(/^bytes=(\d+)-$/);
        assert(match);
        const start = Number(match[1]);
        const slice = payload.subarray(start);
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${payload.length - 1}/${payload.length}`,
          'Content-Length': String(slice.length),
        });
        res.end(slice);
      }, async (baseUrl) => {
        const destPath = path.join(tmpDir, 'update.zip');
        await downloadFileWithResume({
          url: `${baseUrl}/update.zip`,
          destPath,
          expectedSha512Base64: expectedHash,
          expectedSize: payload.length,
          stallTimeoutMs: 120,
          headerTimeoutMs: 200,
          maxRetries: 2,
          retryDelaysMs: [20, 20],
        });

        assert.equal(requestCount, 2);
        assert.deepEqual(fs.readFileSync(destPath), payload);
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('preserves .part when retries are exhausted and finishes on subsequent manual resume', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 's3finder-dl-manual-resume-'));
    const payload = crypto.randomBytes(64 * 1024);
    const expectedHash = sha512Base64(payload);
    const splitAt = 20 * 1024;
    let requestCount = 0;

    try {
      await withServer((req, res) => {
        requestCount += 1;
        if (requestCount === 1) {
          res.writeHead(200, { 'Content-Length': String(payload.length) });
          res.write(payload.subarray(0, splitAt));
          setTimeout(() => res.socket?.destroy(), 15);
          return;
        }
        if (requestCount === 2) {
          // Retry #1 fails with 503
          res.writeHead(503);
          res.end('Unavailable');
          return;
        }
        // Subsequent manual resume succeeds via Range
        const match = String(req.headers.range || '').match(/^bytes=(\d+)-$/);
        assert(match);
        const start = Number(match[1]);
        assert.equal(start, splitAt);
        const slice = payload.subarray(start);
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${payload.length - 1}/${payload.length}`,
          'Content-Length': String(slice.length),
        });
        res.end(slice);
      }, async (baseUrl) => {
        const destPath = path.join(tmpDir, 'update.zip');
        const partPath = `${destPath}.part`;

        await assert.rejects(() =>
          downloadFileWithResume({
            url: `${baseUrl}/update.zip`,
            destPath,
            partPath,
            expectedSha512Base64: expectedHash,
            expectedSize: payload.length,
            maxRetries: 1,
            retryDelaysMs: [15],
          })
        );

        assert.equal(fs.existsSync(partPath), true);
        assert.equal(fs.statSync(partPath).size, splitAt);

        await downloadFileWithResume({
          url: `${baseUrl}/update.zip`,
          destPath,
          partPath,
          expectedSha512Base64: expectedHash,
          expectedSize: payload.length,
          maxRetries: 1,
          retryDelaysMs: [15],
        });

        assert.deepEqual(fs.readFileSync(destPath), payload);
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects SHA-512 mismatch and deletes corrupted .part file', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 's3finder-dl-badhash-'));
    const payload = crypto.randomBytes(16 * 1024);
    const wrongHash = sha512Base64(Buffer.from('different-payload'));

    try {
      await withServer((_req, res) => {
        res.writeHead(200, { 'Content-Length': String(payload.length) });
        res.end(payload);
      }, async (baseUrl) => {
        const destPath = path.join(tmpDir, 'update.zip');
        const partPath = `${destPath}.part`;
        await assert.rejects(
          () =>
            downloadFileWithResume({
              url: `${baseUrl}/update.zip`,
              destPath,
              partPath,
              expectedSha512Base64: wrongHash,
              expectedSize: payload.length,
              maxRetries: 2,
              retryDelaysMs: [10],
            }),
          (err) => err instanceof IntegrityMismatchError
        );

        assert.equal(fs.existsSync(destPath), false);
        assert.equal(fs.existsSync(partPath), false);
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('aborts promptly during active download or retry backoff when cancelled', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 's3finder-dl-cancel-'));
    const payload = crypto.randomBytes(64 * 1024);
    const expectedHash = sha512Base64(payload);

    try {
      await withServer((_req, res) => {
        res.writeHead(503);
        res.end('Slow server retry test');
      }, async (baseUrl) => {
        const controller = new AbortController();
        const destPath = path.join(tmpDir, 'update.zip');

        setTimeout(() => controller.abort(), 50);
        const started = Date.now();
        await assert.rejects(
          () =>
            downloadFileWithResume({
              url: `${baseUrl}/update.zip`,
              destPath,
              expectedSha512Base64: expectedHash,
              signal: controller.signal,
              maxRetries: 3,
              retryDelaysMs: [10_000, 10_000, 10_000],
            }),
          (err) => err instanceof DownloadCancelledError
        );
        assert.ok(Date.now() - started < 2000, 'Expected abort during backoff to finish immediately');
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
