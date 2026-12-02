import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSemver,
  compareSemver,
  extractChangelogRange,
  pickMacDownloadUrl,
} from '../app/dist/updaterUtils.js';

test('parseSemver and compareSemver handle versions cleanly', () => {
  assert.deepEqual(parseSemver('v0.1.0'), [0, 1, 0]);
  assert.deepEqual(parseSemver('1.2.3-beta.1'), [1, 2, 3]);
  assert.equal(parseSemver('invalid'), null);
  assert.equal(compareSemver([0, 1, 0], [0, 2, 0]), -1);
  assert.equal(compareSemver([0, 2, 0], [0, 2, 0]), 0);
  assert.equal(compareSemver([1, 0, 0], [0, 9, 9]), 1);
});

test('extractChangelogRange returns all skipped versions newest-first', () => {
  const md = [
    '# Changelog',
    '## [Unreleased]',
    '- Upcoming item',
    '## [0.3.0] - 2026-12-10',
    '### Added',
    '- Feature C',
    '## [0.2.0] - 2026-12-05',
    '### Fixed',
    '- Bug B',
    '## [0.1.0] - 2026-12-02',
    '### Added',
    '- Initial A',
  ].join('\n');

  const range = extractChangelogRange(md, '0.1.0', '0.3.0');
  assert.equal(range.length, 2);
  assert.equal(range[0].version, '0.3.0');
  assert.equal(range[0].date, '2026-12-10');
  assert.match(range[0].body, /Feature C/);
  assert.equal(range[1].version, '0.2.0');
  assert.match(range[1].body, /Bug B/);
});

test('pickMacDownloadUrl prefers arm64 dmg, falls back to dmg then mac zip', () => {
  assert.equal(
    pickMacDownloadUrl([
      { name: 'S3-Explorer-0.2.0.zip', browser_download_url: 'https://example.com/app.zip' },
      { name: 'S3-Explorer-0.2.0-arm64.dmg', browser_download_url: 'https://example.com/arm64.dmg' },
    ]),
    'https://example.com/arm64.dmg',
  );
  assert.equal(
    pickMacDownloadUrl([
      { name: 'S3-Explorer-0.2.0-mac.zip', browser_download_url: 'https://example.com/mac.zip' },
    ]),
    'https://example.com/mac.zip',
  );
});
