import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopDir = path.resolve(__dirname, '..');
const appDir = path.join(desktopDir, 'app');
const repoRoot = path.resolve(desktopDir, '../..');
const clientDir = path.join(repoRoot, 'apps', 'client');
const serverDir = path.join(repoRoot, 'apps', 'server');
const distDir = path.join(appDir, 'dist');
const stagedServerDir = path.join(distDir, 'server');
const stagedPublicDir = path.join(distDir, 'public');

function run(cmd, args, cwd) {
  execFileSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
}

run('npm', ['run', 'build'], clientDir);
run('npm', ['run', 'build'], serverDir);

fs.rmSync(distDir, { recursive: true, force: true });
run('npx', ['tsc'], desktopDir);

fs.cpSync(path.join(serverDir, 'dist'), stagedServerDir, { recursive: true });
fs.cpSync(path.join(clientDir, 'dist'), stagedPublicDir, { recursive: true });
fs.copyFileSync(path.join(desktopDir, 'src', 'preload.cjs'), path.join(distDir, 'preload.cjs'));

if (!fs.existsSync(path.join(appDir, 'node_modules'))) {
  run('npm', ['install', '--omit=dev'], appDir);
}

console.log('Staged desktop build artifacts successfully.');
