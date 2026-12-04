import test from 'node:test';
import assert from 'node:assert/strict';
import {
  UPLOAD_FILE_CONCURRENCY,
  LARGE_FILE_CONCURRENCY_THRESHOLD,
  MAX_CONCURRENT_BATCH_BYTES,
  computeUploadConcurrency,
  isFatalUploadError,
  runUploadWorkerPool,
} from './uploadBatch.js';

test('computeUploadConcurrency scales up to 5 for small files and drops to 1 for large files/batches', () => {
  assert.equal(computeUploadConcurrency([]), 1);
  assert.equal(computeUploadConcurrency([{ size: 1024 }]), 1);
  assert.equal(computeUploadConcurrency([{ size: 1024 }, { size: 1024 }, { size: 1024 }]), 3);
  assert.equal(
    computeUploadConcurrency(Array.from({ length: 20 }, () => ({ size: 1024 }))),
    UPLOAD_FILE_CONCURRENCY
  );
  assert.equal(
    computeUploadConcurrency([{ size: 1024 }, { size: LARGE_FILE_CONCURRENCY_THRESHOLD + 1 }]),
    1
  );
  assert.equal(
    computeUploadConcurrency([
      { size: Math.floor(MAX_CONCURRENT_BATCH_BYTES / 2) + 1 },
      { size: Math.floor(MAX_CONCURRENT_BATCH_BYTES / 2) + 1 },
    ]),
    1
  );
});

test('runUploadWorkerPool bounds concurrent workers to 5 across 200 items', async () => {
  const items = Array.from({ length: 200 }, (_, i) => i);
  const completed: number[] = [];
  let inFlight = 0;
  let maxInFlight = 0;

  await runUploadWorkerPool({
    items,
    concurrency: 5,
    worker: async (item) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(resolve => setTimeout(resolve, 1));
      completed.push(item);
      inFlight--;
    },
  });

  assert.equal(completed.length, 200);
  assert.ok(maxInFlight <= 5, `expected maxInFlight <= 5, got ${maxInFlight}`);
  assert.equal(maxInFlight, 5);
});

test('runUploadWorkerPool stops pulling new items immediately on AbortSignal', async () => {
  const controller = new AbortController();
  const items = Array.from({ length: 100 }, (_, i) => i);
  let started = 0;

  await runUploadWorkerPool({
    items,
    concurrency: 5,
    signal: controller.signal,
    worker: async () => {
      started++;
      if (started >= 8) {
        controller.abort();
      }
      await new Promise(resolve => setTimeout(resolve, 2));
    },
  });

  assert.ok(started < 20, `expected early abort stop, started=${started}`);
});

test('runUploadWorkerPool stops pulling new items when shouldStop becomes true', async () => {
  const items = Array.from({ length: 50 }, (_, i) => i);
  let stop = false;
  let started = 0;

  await runUploadWorkerPool({
    items,
    concurrency: 4,
    shouldStop: () => stop,
    worker: async (item) => {
      started++;
      if (item === 6) {
        stop = true;
      }
      await new Promise(resolve => setTimeout(resolve, 2));
    },
  });

  assert.ok(started < 20, `expected early stop on shouldStop, started=${started}`);
});

test('isFatalUploadError distinguishes fatal auth/bucket errors from transient errors', () => {
  assert.equal(isFatalUploadError({ code: 'VAULT_LOCKED' }), true);
  assert.equal(isFatalUploadError({ name: 'AbortError' }), true);
  assert.equal(isFatalUploadError({ status: 401 }), true);
  assert.equal(isFatalUploadError({ status: 403 }), true);
  assert.equal(isFatalUploadError({ status: 404 }), true);
  assert.equal(isFatalUploadError({ $metadata: { httpStatusCode: 403 } }), true);
  assert.equal(isFatalUploadError({ name: 'NoSuchBucket' }), true);
  assert.equal(isFatalUploadError({ Code: 'AccessDenied' }), true);

  assert.equal(isFatalUploadError({ status: 500, name: 'InternalError' }), false);
  assert.equal(isFatalUploadError({ status: 503, Code: 'SlowDown' }), false);
  assert.equal(isFatalUploadError(null), false);
});
