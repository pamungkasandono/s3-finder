import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeFolderPrefix,
  isBucketLockedByUpload,
  isObjectLockedByUpload,
  hasAnyLockedObject,
} from './transferGuards.js';

test('normalizeFolderPrefix trims leading slashes and ensures trailing slash when non-empty', () => {
  assert.equal(normalizeFolderPrefix(''), '');
  assert.equal(normalizeFolderPrefix('/'), '');
  assert.equal(normalizeFolderPrefix('photos'), 'photos/');
  assert.equal(normalizeFolderPrefix('/photos/2026/'), 'photos/2026/');
});

test('isBucketLockedByUpload matches only the active upload target bucket', () => {
  const target = { bucket: 'prod-assets', prefix: 'invoices/' };
  assert.equal(isBucketLockedByUpload('prod-assets', target), true);
  assert.equal(isBucketLockedByUpload('staging-assets', target), false);
  assert.equal(isBucketLockedByUpload(null, target), false);
  assert.equal(isBucketLockedByUpload('prod-assets', null), false);
});

test('isObjectLockedByUpload locks target folder and ancestor folders while allowing siblings, subfolders, files, and root uploads', () => {
  const target = { bucket: 'prod-assets', prefix: 'reports/2026/q4/' };

  // Target folder and ancestors are locked
  assert.equal(isObjectLockedByUpload('prod-assets', 'reports/2026/q4/', true, target), true);
  assert.equal(isObjectLockedByUpload('prod-assets', 'reports/2026/', true, target), true);
  assert.equal(isObjectLockedByUpload('prod-assets', 'reports/', true, target), true);

  // Sibling boundary check ("reports2/" must NOT match "reports/")
  assert.equal(isObjectLockedByUpload('prod-assets', 'reports2/', true, target), false);
  assert.equal(isObjectLockedByUpload('prod-assets', 'reports/2025/', true, target), false);
  assert.equal(isObjectLockedByUpload('prod-assets', 'reports/2026/q4/sub/', true, target), false);

  // Regular files are not folder targets
  assert.equal(isObjectLockedByUpload('prod-assets', 'reports/2026/q4/summary.csv', false, target), false);
  assert.equal(isObjectLockedByUpload('prod-assets', 'reports/', false, target), false);

  // Different bucket is not locked
  assert.equal(isObjectLockedByUpload('other-bucket', 'reports/', true, target), false);

  // Root-level upload only locks bucket deletion, not individual folders
  const rootTarget = { bucket: 'prod-assets', prefix: '' };
  assert.equal(isObjectLockedByUpload('prod-assets', 'reports/', true, rootTarget), false);
});

test('hasAnyLockedObject detects when a batch selection contains any locked target or ancestor folder', () => {
  const target = { bucket: 'prod-assets', prefix: 'a/b/' };
  assert.equal(
    hasAnyLockedObject(
      'prod-assets',
      [
        { key: 'a/b/c.txt', isFolder: false },
        { key: 'other/', isFolder: true },
      ],
      target
    ),
    false
  );
  assert.equal(
    hasAnyLockedObject(
      'prod-assets',
      [
        { key: 'other/', isFolder: true },
        { key: 'a/', isFolder: true },
      ],
      target
    ),
    true
  );
});
