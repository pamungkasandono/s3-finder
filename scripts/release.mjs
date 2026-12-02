import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

export const PACKAGE_JSON_PATHS = [
  'package.json',
  'apps/client/package.json',
  'apps/server/package.json',
  'apps/desktop/package.json',
  'apps/desktop/app/package.json',
];

/**
 * Strip optional leading "v" and validate strict X.Y.Z SemVer.
 */
export function validateSemver(raw) {
  const cleaned = String(raw ?? '').trim().replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+$/.test(cleaned)) {
    throw new Error(`Invalid SemVer "${raw}". Expected X.Y.Z (e.g. 0.1.0).`);
  }
  return cleaned;
}

/**
 * Extract the non-empty body of `## [<version>]` from CHANGELOG.md.
 */
export function extractChangelogSection(markdown, version) {
  const ver = validateSemver(version);
  const lines = markdown.split(/\r?\n/);
  const headerRe = new RegExp(`^##\\s+\\[${ver.replace(/\./g, '\\.')}\\](?:\\s|$)`);

  let capturing = false;
  const bodyLines = [];
  for (const line of lines) {
    if (!capturing) {
      if (headerRe.test(line)) {
        capturing = true;
      }
      continue;
    }
    if (/^##\s+\[/.test(line)) {
      break;
    }
    bodyLines.push(line);
  }

  if (!capturing) {
    throw new Error(`CHANGELOG.md is missing section "## [${ver}]".`);
  }

  const body = bodyLines.join('\n').trim();
  if (!body) {
    throw new Error(`CHANGELOG.md section "## [${ver}]" is empty.`);
  }
  return body;
}

function run(cmd, args, cwd = REPO_ROOT) {
  const needsShell = process.platform === 'win32' && (cmd === 'npm' || cmd === 'npx');
  const resolved = needsShell ? `${cmd}.cmd` : cmd;
  return execFileSync(resolved, args, { cwd, stdio: 'inherit', shell: needsShell });
}

function runCapture(cmd, args, cwd = REPO_ROOT) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8' }).trim();
}

function syncPackageVersions(version) {
  const updated = [];
  for (const relPath of PACKAGE_JSON_PATHS) {
    const absPath = path.join(REPO_ROOT, relPath);
    const raw = fs.readFileSync(absPath, 'utf8');
    const newline = raw.includes('\r\n') ? '\r\n' : '\n';
    const next = raw.replace(/("version"\s*:\s*)"[^"]*"/, `$1"${version}"`);
    if (next === raw) {
      // Check if already at target version
      const parsed = JSON.parse(raw);
      if (parsed.version !== version) {
        throw new Error(`Could not update "version" field in ${relPath}`);
      }
    } else {
      fs.writeFileSync(absPath, next.replace(/\r?\n/g, newline), 'utf8');
    }
    updated.push(relPath);
  }
  return updated;
}

function main() {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith('--')));
  const positional = args.filter((a) => !a.startsWith('--'));

  if (positional.length !== 1 || flags.has('--help')) {
    console.error('Usage: npm run release -- <version> [--push] [--dry-run]');
    process.exit(positional.length === 0 && flags.has('--help') ? 0 : 1);
  }

  const push = flags.has('--push');
  const dryRun = flags.has('--dry-run');
  const version = validateSemver(positional[0]);
  const tag = `v${version}`;

  if (!dryRun && runCapture('git', ['status', '--porcelain'])) {
    throw new Error('Working tree is not clean. Commit or stash changes first.');
  }

  const changelogPath = path.join(REPO_ROOT, 'CHANGELOG.md');
  const changelog = fs.readFileSync(changelogPath, 'utf8');
  extractChangelogSection(changelog, version);

  const existingTag = runCapture('git', ['tag', '-l', tag]);
  if (existingTag === tag) {
    throw new Error(`Git tag "${tag}" already exists.`);
  }

  if (dryRun) {
    console.log(`[dry-run] Verified CHANGELOG.md section for ${tag}, tag is available.`);
    console.log(`[dry-run] Would sync version "${version}" to:\n  - ${PACKAGE_JSON_PATHS.join('\n  - ')}`);
    console.log(`[dry-run] Would run builds, commit, and create annotated tag ${tag}${push ? ' + push' : ''}.`);
    return;
  }

  syncPackageVersions(version);

  console.log('Running build verification...');
  run('npm', ['run', 'build'], REPO_ROOT);
  run('npx', ['tsc'], path.join(REPO_ROOT, 'apps', 'desktop'));

  run('git', ['add', 'CHANGELOG.md', ...PACKAGE_JSON_PATHS]);
  let hasStagedChanges = true;
  try {
    execFileSync('git', ['diff', '--cached', '--quiet'], { cwd: REPO_ROOT });
    hasStagedChanges = false;
  } catch {
    hasStagedChanges = true;
  }

  if (hasStagedChanges) {
    run('git', ['commit', '-m', `chore(release): prepare ${tag}`]);
  } else {
    console.log(`Versions already at ${version}; tagging current HEAD.`);
  }

  run('git', ['tag', '-a', tag, '-m', `Release ${tag}`]);

  if (push) {
    run('git', ['push', '-u', 'origin', 'HEAD']);
    run('git', ['push', 'origin', tag]);
    console.log(`Released and pushed ${tag}. GitHub Actions will build and publish the release.`);
  } else {
    const branch = runCapture('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
    console.log(`Tagged ${tag} locally. Push to trigger GitHub Actions release:\n  git push -u origin ${branch} && git push origin ${tag}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (err) {
    console.error(`release error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
