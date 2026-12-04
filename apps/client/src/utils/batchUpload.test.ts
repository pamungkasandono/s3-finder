import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveUploadConflicts } from './uniqueName.js';
import { buildUploadBatches, runBatchUpload } from './batchUpload.js';
import { UPLOAD_BATCH } from '../constants/index.js';

test('resolveUploadConflicts handles 4,000 files including 1,500 duplicates in O(N) without collisions', () => {
  const existing = new Set(['photo.jpg', 'photo (1).jpg', 'Document.pdf']);
  const files: Array<{ name: string; size: number }> = [];

  for (let i = 0; i < 1500; i++) {
    files.push({ name: i % 2 === 0 ? 'photo.jpg' : 'PHOTO.JPG', size: 1024 });
  }
  for (let i = 0; i < 2500; i++) {
    files.push({ name: `file-${i}.txt`, size: 1024 });
  }

  const startedAt = Date.now();
  const resolved = resolveUploadConflicts(files, existing);
  const elapsedMs = Date.now() - startedAt;

  assert.equal(resolved.size, 4000);
  const outputNamesLower = new Set(Array.from(resolved.values()).map(name => name.toLowerCase()));
  assert.equal(outputNamesLower.size, 4000, 'all 4,000 resolved filenames must be unique');
  for (const existingName of existing) {
    assert.equal(outputNamesLower.has(existingName.toLowerCase()), false);
  }
  assert.ok(elapsedMs < 1000, `expected fast O(N) conflict resolution, took ${elapsedMs}ms`);
});

test('buildUploadBatches packs 4,000 x 1KB files into 200 batches of 20 and enforces byte/size limits', () => {
  const files = Array.from({ length: 4000 }, (_, i) => ({ name: `f-${i}.txt`, size: 1024 }));
  const renamed = new Map(files.map(f => [f, f.name]));

  const { batches, preFailed } = buildUploadBatches(files, renamed);
  assert.equal(preFailed.length, 0);
  assert.equal(batches.length, 200);
  assert.ok(batches.every(b => b.files.length === UPLOAD_BATCH.MAX_FILES_PER_BATCH));

  const largeFiles = [
    { name: 'a.bin', size: 15 * 1024 * 1024 },
    { name: 'b.bin', size: 15 * 1024 * 1024 },
    { name: 'single-large.bin', size: 200 * 1024 * 1024 },
    { name: 'too-big.bin', size: 600 * 1024 * 1024 },
    { name: 'empty.txt', size: 0 },
  ];
  const largeRenamed = new Map(largeFiles.map(f => [f, f.name]));
  const largePlan = buildUploadBatches(largeFiles, largeRenamed);

  assert.equal(largePlan.preFailed.length, 1);
  assert.equal(largePlan.preFailed[0].name, 'too-big.bin');
  assert.equal(largePlan.batches.length, 4); // a.bin, b.bin, single-large.bin, empty.txt
  assert.equal(largePlan.batches[2].files[0].name, 'single-large.bin');
  assert.equal(largePlan.batches[3].files[0].name, 'empty.txt');
});

test('runBatchUpload uploads 4,000 x 1KB files across 200 sequential batches with monotonic progress', async () => {
  const files = Array.from({ length: 4000 }, (_, i) => ({ name: `item-${i}.txt`, size: 1024 }));
  const renamed = new Map(files.map(f => [f, f.name]));
  const progresses: number[] = [];
  let inFlightBatches = 0;
  let maxInFlightBatches = 0;
  let batchCalls = 0;

  const summary = await runBatchUpload({
    files,
    renamedNames: renamed,
    onProgress: (snap) => {
      assert.equal(Number.isNaN(snap.percent), false);
      progresses.push(snap.percent);
    },
    uploadBatch: async (batchFiles, batchRenamed, onProgress) => {
      inFlightBatches++;
      maxInFlightBatches = Math.max(maxInFlightBatches, inFlightBatches);
      batchCalls++;
      onProgress(50);
      onProgress(100);
      inFlightBatches--;
      return {
        success: true,
        uploaded: batchFiles.map(f => ({ key: batchRenamed.get(f) || f.name, size: f.size })),
        failed: [],
      };
    },
  });

  assert.equal(batchCalls, 200);
  assert.equal(maxInFlightBatches, 1);
  assert.equal(summary.uploadedCount, 4000);
  assert.equal(summary.failed.length, 0);
  assert.equal(summary.cancelled, false);
  assert.equal(summary.fatalError, undefined);
  assert.equal(progresses[progresses.length - 1], 100);
  for (let i = 1; i < progresses.length; i++) {
    assert.ok(progresses[i] >= progresses[i - 1], `progress decreased at index ${i}`);
  }
});

test('runBatchUpload supports zero-byte files without NaN', async () => {
  const files = [{ name: 'zero-1.txt', size: 0 }, { name: 'zero-2.txt', size: 0 }];
  const renamed = new Map(files.map(f => [f, f.name]));
  const percents: number[] = [];

  const summary = await runBatchUpload({
    files,
    renamedNames: renamed,
    onProgress: (snap) => percents.push(snap.percent),
    uploadBatch: async (batchFiles, _, onProgress) => {
      onProgress(100);
      return {
        success: true,
        uploaded: batchFiles.map(f => ({ key: f.name, size: 0 })),
        failed: [],
      };
    },
  });

  assert.equal(summary.uploadedCount, 2);
  assert.ok(percents.every(p => !Number.isNaN(p) && p >= 0 && p <= 100));
  assert.equal(percents[percents.length - 1], 100);
});

test('runBatchUpload cancels mid-flight immediately and suppresses stale progress callbacks', async () => {
  const files = Array.from({ length: 100 }, (_, i) => ({ name: `f-${i}.txt`, size: 1024 }));
  const renamed = new Map(files.map(f => [f, f.name]));
  const controller = new AbortController();
  let calls = 0;
  let progressAfterAbort = false;

  const summary = await runBatchUpload({
    files,
    renamedNames: renamed,
    signal: controller.signal,
    onProgress: () => {
      if (controller.signal.aborted) {
        progressAfterAbort = true;
      }
    },
    uploadBatch: async (batchFiles, _, onProgress, signal) => {
      calls++;
      onProgress(50);
      if (calls === 2) {
        controller.abort();
        onProgress(100); // Simulate late XHR callback firing after abort
        const err: any = new Error('Upload cancelled');
        err.code = 'CANCELLED';
        throw err;
      }
      assert.equal(signal, controller.signal);
      return {
        success: true,
        uploaded: batchFiles.map(f => ({ key: f.name, size: f.size })),
        failed: [],
      };
    },
  });

  assert.equal(calls, 2);
  assert.equal(summary.cancelled, true);
  assert.equal(summary.uploadedCount, 20);
  assert.equal(progressAfterAbort, false);
});

test('runBatchUpload isolates per-file and transient batch failures while halting on fatal errors', async () => {
  const files = Array.from({ length: 60 }, (_, i) => ({ name: `f-${i}.txt`, size: 1024 }));
  const renamed = new Map(files.map(f => [f, f.name]));
  let callNum = 0;

  // Partial per-file failure in batch 1, transient 500 in batch 2, success in batch 3
  const partialSummary = await runBatchUpload({
    files,
    renamedNames: renamed,
    uploadBatch: async (batchFiles) => {
      callNum++;
      if (callNum === 1) {
        return {
          success: false,
          uploaded: batchFiles.slice(0, 19).map(f => ({ key: f.name, size: f.size })),
          failed: [{ name: batchFiles[19].name, error: 'Invalid file name' }],
        };
      }
      if (callNum === 2) {
        const err: any = new Error('Temporary 500');
        err.status = 500;
        throw err;
      }
      return {
        success: true,
        uploaded: batchFiles.map(f => ({ key: f.name, size: f.size })),
        failed: [],
      };
    },
  });

  assert.equal(callNum, 3);
  assert.equal(partialSummary.uploadedCount, 39);
  assert.equal(partialSummary.failed.length, 21);
  assert.equal(partialSummary.fatalError, undefined);

  // Fatal 403 stops on batch 1 immediately
  let fatalCalls = 0;
  const fatalSummary = await runBatchUpload({
    files,
    renamedNames: renamed,
    uploadBatch: async () => {
      fatalCalls++;
      const err: any = new Error('Access denied');
      err.status = 403;
      throw err;
    },
  });

  assert.equal(fatalCalls, 1);
  assert.equal(fatalSummary.fatalError, 'Access denied');
  assert.equal(fatalSummary.uploadedCount, 0);
});

test('runBatchUpload skips network calls when all files exceed 500 MB limit', async () => {
  const files = [{ name: 'huge.iso', size: UPLOAD_BATCH.MAX_FILE_SIZE + 1 }];
  const renamed = new Map(files.map(f => [f, f.name]));
  let calls = 0;

  const summary = await runBatchUpload({
    files,
    renamedNames: renamed,
    uploadBatch: async () => {
      calls++;
      return { success: true, uploaded: [], failed: [] };
    },
  });

  assert.equal(calls, 0);
  assert.equal(summary.uploadedCount, 0);
  assert.equal(summary.failed.length, 1);
  assert.match(summary.failed[0].error, /500 MB/);
});
