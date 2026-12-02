import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSemver, extractChangelogSection } from './release.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

test('validateSemver accepts valid X.Y.Z and vX.Y.Z', () => {
  assert.equal(validateSemver('0.1.0'), '0.1.0');
  assert.equal(validateSemver('v1.2.3'), '1.2.3');
  assert.throws(() => validateSemver('0.1'), /Invalid SemVer/);
  assert.throws(() => validateSemver('0.1.0-beta'), /Invalid SemVer/);
});

test('extractChangelogSection extracts 0.1.0 from CHANGELOG.md', () => {
  const md = fs.readFileSync(path.join(repoRoot, 'CHANGELOG.md'), 'utf8');
  const body = extractChangelogSection(md, '0.1.0');
  assert.match(body, /### Added/);
  assert.match(body, /In-App Updater/);
});

test('extractChangelogSection throws on missing or empty section', () => {
  const sample = `## [Unreleased]\n\n## [0.2.0] - 2026-12-03\n\n## [0.1.0] - 2026-12-02\n- Initial\n`;
  assert.throws(() => extractChangelogSection(sample, '0.2.0'), /is empty/);
  assert.throws(() => extractChangelogSection(sample, '9.9.9'), /missing section/);
});
