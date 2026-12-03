import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export interface DownloadProgressInfo {
  percent: number;
  transferred: number;
  total: number;
  bytesPerSecond: number;
}

export interface ResilientDownloadOptions {
  url: string;
  destPath: string;
  partPath?: string;
  expectedSha512Base64: string;
  expectedSize?: number;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  stallTimeoutMs?: number;
  headerTimeoutMs?: number;
  maxRetries?: number;
  retryDelaysMs?: number[];
  onProgress?: (progress: DownloadProgressInfo) => void;
  onStatusDetail?: (detail: string | undefined) => void;
}

export class DownloadCancelledError extends Error {
  constructor(message = 'Download cancelled') {
    super(message);
    this.name = 'DownloadCancelledError';
  }
}

export class IntegrityMismatchError extends Error {
  constructor(message = 'Downloaded update failed SHA-512 verification') {
    super(message);
    this.name = 'IntegrityMismatchError';
  }
}

export class StallTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Download stalled (no data received for ${Math.round(timeoutMs / 1000)}s)`);
    this.name = 'StallTimeoutError';
  }
}

class NonRetryableHttpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NonRetryableHttpError';
  }
}

class RangeRestartRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RangeRestartRequiredError';
  }
}

const DEFAULT_STALL_TIMEOUT_MS = 30_000;
const DEFAULT_HEADER_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_DELAYS_MS = [2000, 4000, 8000];

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DownloadCancelledError();
  }
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DownloadCancelledError());
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DownloadCancelledError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function createAttemptSignal(
  parentSignal: AbortSignal | undefined,
  onTimeout: () => void,
  initialTimeoutMs: number
): {
  signal: AbortSignal;
  resetTimer: (ms: number) => void;
  cleanup: () => void;
} {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | null = null;

  const arm = (ms: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      onTimeout();
      controller.abort(new StallTimeoutError(ms));
    }, ms);
  };

  const onParentAbort = () => {
    if (timer) clearTimeout(timer);
    controller.abort(new DownloadCancelledError());
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(new DownloadCancelledError());
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  if (!controller.signal.aborted) {
    arm(initialTimeoutMs);
  }

  return {
    signal: controller.signal,
    resetTimer: arm,
    cleanup: () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      parentSignal?.removeEventListener('abort', onParentAbort);
    },
  };
}

function parseContentRangeStartLocal(headerValue: string | null): { start: number; total?: number } | null {
  if (!headerValue) return null;
  const match = headerValue.trim().match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) {
    return null;
  }
  if (match[3] === '*') {
    return { start };
  }
  const total = Number(match[3]);
  if (!Number.isSafeInteger(total) || total <= end) {
    return null;
  }
  return { start, total };
}

function isRetryableError(err: unknown): boolean {
  if (err instanceof DownloadCancelledError || err instanceof IntegrityMismatchError || err instanceof NonRetryableHttpError) {
    return false;
  }
  return true;
}

function getSafeFileSize(filePath: string): number {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

export function computeFileSha512Base64(filePath: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DownloadCancelledError());
      return;
    }

    const hash = crypto.createHash('sha512');
    const stream = fs.createReadStream(filePath);
    let settled = false;

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      stream.destroy();
      reject(new DownloadCancelledError());
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    stream.on('data', (chunk) => {
      hash.update(chunk);
    });

    stream.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    stream.on('end', () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(hash.digest('base64'));
    });
  });
}

function verifySha512(actualBase64: string, expectedBase64: string): boolean {
  try {
    const actual = Buffer.from(actualBase64.trim(), 'base64');
    const expected = Buffer.from(expectedBase64.trim(), 'base64');
    if (actual.length === 0 || actual.length !== expected.length) {
      return false;
    }
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

async function closeWriteStream(ws: fs.WriteStream): Promise<void> {
  await new Promise<void>((resolve) => {
    if (ws.closed || ws.destroyed) {
      resolve();
      return;
    }
    ws.once('close', () => resolve());
    ws.end();
  });
}

async function downloadOnce(
  options: ResilientDownloadOptions,
  partPath: string
): Promise<void> {
  throwIfAborted(options.signal);

  const stallTimeoutMs = options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;
  const headerTimeoutMs = options.headerTimeoutMs ?? DEFAULT_HEADER_TIMEOUT_MS;

  let existingBytes = getSafeFileSize(partPath);
  if (options.expectedSize && existingBytes > options.expectedSize) {
    fs.rmSync(partPath, { force: true });
    existingBytes = 0;
  }

  if (options.expectedSize && existingBytes === options.expectedSize) {
    options.onProgress?.({
      percent: 100,
      transferred: existingBytes,
      total: options.expectedSize,
      bytesPerSecond: 0,
    });
    return;
  }

  let timedOut = false;
  let lastTimeoutMs = headerTimeoutMs;
  const attempt = createAttemptSignal(
    options.signal,
    () => {
      timedOut = true;
    },
    headerTimeoutMs
  );

  let writeStream: fs.WriteStream | null = null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  try {
    const reqHeaders: Record<string, string> = { ...(options.headers ?? {}) };
    if (existingBytes > 0) {
      reqHeaders.Range = `bytes=${existingBytes}-`;
    }

    const res = await fetch(options.url, {
      headers: reqHeaders,
      redirect: 'follow',
      signal: attempt.signal,
    });

    throwIfAborted(options.signal);

    if (res.status === 416) {
      fs.rmSync(partPath, { force: true });
      throw new RangeRestartRequiredError('Server rejected byte range (HTTP 416)');
    }

    if (res.status === 408 || res.status === 429 || (res.status >= 500 && res.status <= 599)) {
      throw new Error(`HTTP ${res.status} while downloading update`);
    }

    if (!res.ok) {
      throw new NonRetryableHttpError(`Update download failed with HTTP ${res.status}`);
    }

    if (!res.body) {
      throw new Error('Empty response body from update server');
    }

    let appendMode = false;
    let baseOffset = 0;
    let totalBytes = options.expectedSize ?? 0;

    if (res.status === 206) {
      const rangeInfo = parseContentRangeStartLocal(res.headers.get('content-range'));
      if (rangeInfo && rangeInfo.start === existingBytes) {
        appendMode = existingBytes > 0;
        baseOffset = existingBytes;
        if (rangeInfo.total) {
          totalBytes = rangeInfo.total;
        } else {
          const contentLen = Number(res.headers.get('content-length') || 0);
          if (contentLen > 0) totalBytes = baseOffset + contentLen;
        }
      } else {
        fs.rmSync(partPath, { force: true });
        throw new RangeRestartRequiredError('Mismatched Content-Range from update server');
      }
    } else if (res.status === 200) {
      appendMode = false;
      baseOffset = 0;
      const contentLen = Number(res.headers.get('content-length') || 0);
      if (contentLen > 0) {
        totalBytes = contentLen;
      }
    } else {
      throw new NonRetryableHttpError(`Unexpected HTTP status ${res.status}`);
    }

    fs.mkdirSync(path.dirname(partPath), { recursive: true });
    writeStream = fs.createWriteStream(partPath, { flags: appendMode ? 'a' : 'w' });
    await new Promise<void>((resolve, reject) => {
      writeStream!.once('open', () => resolve());
      writeStream!.once('error', reject);
    });

    let transferred = baseOffset;
    let windowStartMs = Date.now();
    let windowBytes = 0;
    let lastEmitMs = 0;
    let bytesPerSecond = 0;

    options.onProgress?.({
      percent: totalBytes > 0 ? Math.min(99, Math.round((transferred / totalBytes) * 100)) : 0,
      transferred,
      total: totalBytes,
      bytesPerSecond: 0,
    });

    lastTimeoutMs = stallTimeoutMs;
    attempt.resetTimer(stallTimeoutMs);

    reader = res.body.getReader();
    while (true) {
      throwIfAborted(options.signal);
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      attempt.resetTimer(stallTimeoutMs);
      const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      if (!writeStream.write(buf)) {
        await new Promise<void>((resolve, reject) => {
          const onDrain = () => {
            writeStream?.removeListener('error', onErr);
            resolve();
          };
          const onErr = (err: Error) => {
            writeStream?.removeListener('drain', onDrain);
            reject(err);
          };
          writeStream!.once('drain', onDrain);
          writeStream!.once('error', onErr);
        });
      }

      transferred += buf.byteLength;
      windowBytes += buf.byteLength;
      const now = Date.now();
      const elapsedMs = now - windowStartMs;
      if (elapsedMs >= 500) {
        bytesPerSecond = Math.round((windowBytes * 1000) / elapsedMs);
        windowBytes = 0;
        windowStartMs = now;
      }
      if (now - lastEmitMs >= 150) {
        lastEmitMs = now;
        const percent = totalBytes > 0 ? Math.min(99, Math.round((transferred / totalBytes) * 100)) : 0;
        options.onProgress?.({
          percent,
          transferred,
          total: totalBytes,
          bytesPerSecond,
        });
      }
    }

    await closeWriteStream(writeStream);
    writeStream = null;

    if (options.expectedSize && transferred !== options.expectedSize) {
      throw new Error(`Incomplete download (${transferred} / ${options.expectedSize} bytes)`);
    }

    options.onProgress?.({
      percent: 100,
      transferred,
      total: totalBytes || transferred,
      bytesPerSecond,
    });
  } catch (err) {
    if (options.signal?.aborted) {
      throw new DownloadCancelledError();
    }
    if (timedOut) {
      throw new StallTimeoutError(lastTimeoutMs);
    }
    throw err;
  } finally {
    attempt.cleanup();
    if (reader) {
      await reader.cancel().catch(() => {});
    }
    if (writeStream) {
      writeStream.destroy();
      await new Promise<void>((resolve) => {
        if (writeStream!.closed) resolve();
        else writeStream!.once('close', () => resolve());
      }).catch(() => {});
    }
  }
}

export async function downloadFileWithResume(options: ResilientDownloadOptions): Promise<string> {
  const partPath = options.partPath ?? `${options.destPath}.part`;
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const retryDelays = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;

  fs.mkdirSync(path.dirname(options.destPath), { recursive: true });
  fs.mkdirSync(path.dirname(partPath), { recursive: true });

  // Fast path: if final destPath already exists and passes SHA-512, reuse it.
  if (fs.existsSync(options.destPath)) {
    const existingHash = await computeFileSha512Base64(options.destPath, options.signal).catch(() => null);
    if (existingHash && verifySha512(existingHash, options.expectedSha512Base64)) {
      const size = getSafeFileSize(options.destPath);
      options.onProgress?.({ percent: 100, transferred: size, total: size, bytesPerSecond: 0 });
      return options.destPath;
    }
    fs.rmSync(options.destPath, { force: true });
  }

  let retryCount = 0;
  let rangeResetCount = 0;

  while (true) {
    throwIfAborted(options.signal);

    try {
      await downloadOnce(options, partPath);

      options.onStatusDetail?.('Verifying package integrity (SHA-512)…');
      const actualSha512 = await computeFileSha512Base64(partPath, options.signal);
      if (!verifySha512(actualSha512, options.expectedSha512Base64)) {
        fs.rmSync(partPath, { force: true });
        throw new IntegrityMismatchError();
      }

      options.onStatusDetail?.(undefined);
      fs.renameSync(partPath, options.destPath);
      return options.destPath;
    } catch (err) {
      if (err instanceof RangeRestartRequiredError && rangeResetCount < 1) {
        rangeResetCount += 1;
        continue;
      }

      if (!isRetryableError(err) || retryCount >= maxRetries) {
        options.onStatusDetail?.(undefined);
        throw err;
      }

      retryCount += 1;
      const delayMs = retryDelays[Math.min(retryCount - 1, retryDelays.length - 1)] ?? 4000;
      const savedBytes = getSafeFileSize(partPath);
      const savedMb = (savedBytes / (1024 * 1024)).toFixed(1);
      options.onStatusDetail?.(
        `Connection interrupted (${savedMb} MB saved). Retrying (${retryCount}/${maxRetries}) in ${Math.round(delayMs / 1000)}s…`
      );

      await sleepAbortable(delayMs, options.signal);
      options.onStatusDetail?.(undefined);
    }
  }
}
