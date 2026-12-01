import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopDir, '../..');
const sourceIcon = path.join(repoRoot, 'icon', 's3explorer.png');
const buildDir = path.join(desktopDir, 'build');
const outPng = path.join(buildDir, 'icon.png');
const iconsetDir = path.join(buildDir, 'icon.iconset');
const outIcns = path.join(buildDir, 'icon.icns');

if (!fs.existsSync(sourceIcon)) {
  throw new Error(`Source icon not found: ${sourceIcon}`);
}

fs.mkdirSync(buildDir, { recursive: true });
fs.rmSync(iconsetDir, { recursive: true, force: true });
fs.mkdirSync(iconsetDir, { recursive: true });

// Convert source image (which may internally be JPEG) to a 1024x1024 RGBA PNG
execFileSync('sips', ['-s', 'format', 'png', '-z', '1024', '1024', sourceIcon, '--out', outPng], {
  stdio: 'inherit',
});

const iconEntries = [
  ['icon_16x16.png', 16],
  ['icon_16x16@2x.png', 32],
  ['icon_32x32.png', 32],
  ['icon_32x32@2x.png', 64],
  ['icon_128x128.png', 128],
  ['icon_128x128@2x.png', 256],
  ['icon_256x256.png', 256],
  ['icon_256x256@2x.png', 512],
  ['icon_512x512.png', 512],
  ['icon_512x512@2x.png', 1024],
];

for (const [name, size] of iconEntries) {
  const dest = path.join(iconsetDir, name);
  execFileSync('sips', ['-z', String(size), String(size), outPng, '--out', dest], {
    stdio: 'inherit',
  });
}

execFileSync('iconutil', ['-c', 'icns', iconsetDir, '-o', outIcns], {
  stdio: 'inherit',
});

fs.rmSync(iconsetDir, { recursive: true, force: true });
console.log(`Generated ${outPng} and ${outIcns}`);
