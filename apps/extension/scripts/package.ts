import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const extRoot = path.resolve(__dirname, '..');
const distDir = path.join(extRoot, 'dist');
const releaseDir = path.join(extRoot, 'release');

if (!fs.existsSync(distDir) || !fs.existsSync(path.join(distDir, 'manifest.json'))) {
  console.error('Missing apps/extension/dist/. Run `bun run build` in apps/extension first.');
  process.exit(1);
}

const baseManifest = JSON.parse(
  fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf-8'),
) as Record<string, unknown>;
const version = String(baseManifest['version'] || '2.0.0');

function copyDir(src: string, dest: string): void {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(src, dest, { recursive: true });
}

function zipDirContents(sourceDir: string, outZipPath: string): void {
  fs.rmSync(outZipPath, { force: true });
  if (process.platform === 'win32') {
    const escapedSource = sourceDir.replace(/'/g, "''");
    const escapedOut = outZipPath.replace(/'/g, "''");
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `Compress-Archive -Path '${escapedSource}\\*' -DestinationPath '${escapedOut}' -Force`,
      ],
      { stdio: 'inherit' },
    );
  } else {
    execFileSync('zip', ['-r', outZipPath, '.'], { cwd: sourceDir, stdio: 'inherit' });
  }
}

function buildChromeManifest(source: Record<string, unknown>): Record<string, unknown> {
  const manifest = { ...source };
  delete manifest['browser_specific_settings'];
  return manifest;
}

function buildFirefoxManifest(source: Record<string, unknown>): Record<string, unknown> {
  const manifest: Record<string, unknown> = { ...source };
  delete manifest['minimum_chrome_version'];
  delete manifest['side_panel'];

  const permissions = Array.isArray(source['permissions'])
    ? (source['permissions'] as string[]).filter((p) => p !== 'sidePanel')
    : [];
  manifest['permissions'] = permissions;

  manifest['background'] = {
    scripts: ['background.js'],
    type: 'module',
  };

  manifest['sidebar_action'] = {
    default_panel: 'sidepanel.html',
    default_title: 'Tessera',
  };

  return manifest;
}

fs.mkdirSync(releaseDir, { recursive: true });

const chromeStage = path.join(releaseDir, 'chrome');
copyDir(distDir, chromeStage);
fs.writeFileSync(
  path.join(chromeStage, 'manifest.json'),
  JSON.stringify(buildChromeManifest(baseManifest), null, 2) + '\n',
  'utf-8',
);
const chromeZip = path.join(releaseDir, `tessera-chrome-v${version}.zip`);
zipDirContents(chromeStage, chromeZip);

const firefoxStage = path.join(releaseDir, 'firefox');
copyDir(distDir, firefoxStage);
fs.writeFileSync(
  path.join(firefoxStage, 'manifest.json'),
  JSON.stringify(buildFirefoxManifest(baseManifest), null, 2) + '\n',
  'utf-8',
);
const firefoxZip = path.join(releaseDir, `tessera-firefox-v${version}.zip`);
zipDirContents(firefoxStage, firefoxZip);

console.info(`[package] Built ${path.relative(extRoot, chromeZip)}`);
console.info(`[package] Built ${path.relative(extRoot, firefoxZip)}`);
