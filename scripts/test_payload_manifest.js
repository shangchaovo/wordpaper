'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const MANIFEST_PATH = path.join(ROOT, 'lib', 'payload-manifest.json');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

// 1. Manifest schema & filesystem existence
const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
assert.ok(Array.isArray(manifest.payloadFiles) && manifest.payloadFiles.length >= 10, 'payloadFiles must be populated');
assert.ok(Array.isArray(manifest.payloadDirs) && manifest.payloadDirs.length >= 5, 'payloadDirs must be populated');
assert.ok(Array.isArray(manifest.rootHtmlPages) && manifest.rootHtmlPages.length >= 6, 'rootHtmlPages must be populated');

assert.ok(manifest.payloadFiles.includes('VERSION'), 'payloadFiles must include VERSION');
assert.ok(manifest.payloadFiles.includes('server.js'), 'payloadFiles must include server.js');
assert.ok(manifest.payloadFiles.includes('companion.js'), 'payloadFiles must include companion.js');
assert.ok(manifest.payloadFiles.includes('package.json'), 'payloadFiles must include package.json');
assert.ok(manifest.payloadFiles.includes('desktop-live-wallpaper.html'), 'payloadFiles must include desktop-live-wallpaper.html');
assert.ok(manifest.payloadDirs.includes('lib'), 'payloadDirs must include lib so Mode A hot-updates sync lib/payload-manifest.json');

for (const page of manifest.rootHtmlPages) {
  assert.ok(manifest.payloadFiles.includes(page), `rootHtmlPage ${page} must also be in payloadFiles`);
}
for (const f of manifest.payloadFiles) {
  assert.ok(fs.existsSync(path.join(ROOT, f)), `payload file must exist: ${f}`);
}
for (const d of manifest.payloadDirs) {
  assert.ok(fs.statSync(path.join(ROOT, d)).isDirectory(), `payload dir must exist: ${d}`);
}
console.log('PASS lib/payload-manifest.json schema & filesystem integrity');

// 2. Verify all consumers reference lib/payload-manifest.json
const updaterSrc = read('lib/updater.js');
assert.ok(updaterSrc.includes("payload-manifest.json"), 'lib/updater.js must load payload-manifest.json');
assert.ok(updaterSrc.includes('FALLBACK_PAYLOAD_FILES'), 'lib/updater.js must retain fallback constants');

const serverSrc = read('server.js');
assert.ok(serverSrc.includes("payload-manifest.json"), 'server.js must load payload-manifest.json');
assert.ok(serverSrc.includes('srsPolicy.INTERVALS_MIN'), 'server.js must reuse srsPolicy.INTERVALS_MIN');
assert.equal(/const\s+INTERVALS\s*=\s*\[20,\s*60,\s*540/.test(serverSrc), false, 'server.js must not hardcode SRS INTERVALS');

const pkgAppSrc = read('scripts/package_app.py');
assert.ok(pkgAppSrc.includes('payload-manifest.json'), 'scripts/package_app.py must load payload-manifest.json');
const pkgAppCheck = execFileSync('python3', ['-c', `
import json, pathlib
root = pathlib.Path(${JSON.stringify(ROOT)})
m = json.loads((root / 'lib' / 'payload-manifest.json').read_text('utf-8'))
ns = {}
src = (root / 'scripts' / 'package_app.py').read_text('utf-8')
assert 'payload-manifest.json' in src
assert 'PAYLOAD_FILES = list(_PAYLOAD_MANIFEST["payloadFiles"])' in src
assert 'PAYLOAD_DIRS = list(_PAYLOAD_MANIFEST["payloadDirs"])' in src
print(len(m['payloadFiles']), len(m['payloadDirs']))
`], { encoding: 'utf8' }).trim();
assert.equal(pkgAppCheck, `${manifest.payloadFiles.length} ${manifest.payloadDirs.length}`);

const pkgCompSrc = read('scripts/package_companion.py');
assert.ok(pkgCompSrc.includes('payload-manifest.json'), 'scripts/package_companion.py must load payload-manifest.json');
assert.ok(pkgCompSrc.includes('manifest["payloadFiles"]'), 'scripts/package_companion.py must include manifest payloadFiles (including VERSION)');

const devDeploySrc = read('scripts/dev_deploy_local.sh');
assert.ok(devDeploySrc.includes('lib/payload-manifest.json'), 'scripts/dev_deploy_local.sh must load payload-manifest.json');

const updNegSrc = read('scripts/test_updater_negative.js');
assert.ok(updNegSrc.includes('payload-manifest.json'), 'scripts/test_updater_negative.js must load payload-manifest.json');

// 3. .dockerignore matches every payload file & dir
const dockerLines = new Set(read('.dockerignore').split(/\r?\n/).map(l => l.trim()));
for (const f of manifest.payloadFiles) {
  assert.ok(dockerLines.has(`!${f}`), `.dockerignore must whitelist !${f}`);
}
for (const d of manifest.payloadDirs) {
  assert.ok(dockerLines.has(`!${d}/`) && dockerLines.has(`!${d}/**`), `.dockerignore must whitelist !${d}/ and !${d}/**`);
}
console.log('PASS all manifest consumers + .dockerignore aligned');

// 4. deploy-pages.sh must NOT upload server lib/, obsolete macos-launcher.orig.sh deleted
const pagesSrc = read('scripts/deploy-pages.sh');
assert.equal(/cp\s+-R[^\n]*\blib\b/.test(pagesSrc), false, 'scripts/deploy-pages.sh must not copy server lib/ to Cloudflare Pages');
assert.equal(fs.existsSync(path.join(ROOT, 'scripts', 'macos-launcher.orig.sh')), false, 'obsolete scripts/macos-launcher.orig.sh must be removed');
assert.equal(fs.existsSync(path.join(ROOT, 'launchd', 'com.daily-wallpaper.server.plist')), false, 'obsolete launchd/com.daily-wallpaper.server.plist must be removed');
console.log('PASS deploy-pages.sh excludes lib/ & obsolete launcher backup removed');

// 5. Documentation refresh & CLAUDE.md deduplication
const readmeSrc = read('README.md');
assert.equal(/四套界面材质|四套主题/.test(readmeSrc), false, 'README.md must not contain stale 4-theme copy');
const modelDocSrc = read('docs/MODEL-API.md');
assert.ok(modelDocSrc.includes('magpie') && modelDocSrc.includes('auto/*') && modelDocSrc.includes('mirroring') && modelDocSrc.includes('scope: "device"'),
  'docs/MODEL-API.md must document magpie protocol, auto/* listing, and mirroring device scope');
const claudeLines = read('CLAUDE.md').split(/\r?\n/);
assert.ok(claudeLines.length <= 45, `CLAUDE.md should be a concise pointer to AGENTS.md, got ${claudeLines.length} lines`);
assert.ok(claudeLines.join('\n').includes('AGENTS.md'), 'CLAUDE.md must point to AGENTS.md');
console.log('PASS documentation refreshed & CLAUDE.md deduplicated');

// 6. bump_version.py --check on repo + full bump round-trip in isolated temp dir
const checkOut = execFileSync('python3', [path.join(ROOT, 'scripts', 'bump_version.py'), '--check'], { encoding: 'utf8' });
assert.ok(checkOut.includes('PASS version consistent:'), `bump_version.py --check failed: ${checkOut}`);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-bump-test-'));
try {
  for (const rel of ['VERSION', 'package.json', 'package-lock.json', 'README.md', 'AGENTS.md', 'CLAUDE.md', 'index.html']) {
    fs.copyFileSync(path.join(ROOT, rel), path.join(tmp, rel));
  }
  execFileSync('python3', [
    path.join(ROOT, 'scripts', 'bump_version.py'),
    '9.9.9',
    '--bump-assets',
    '20269999z',
    '--root',
    tmp,
  ], { encoding: 'utf8' });
  const tmpCheck = execFileSync('python3', [
    path.join(ROOT, 'scripts', 'bump_version.py'),
    '--check',
    '--root',
    tmp,
  ], { encoding: 'utf8' });
  assert.ok(tmpCheck.includes('PASS version consistent: 9.9.9'));
  assert.equal(fs.readFileSync(path.join(tmp, 'VERSION'), 'utf8').trim(), '9.9.9');
  const tmpIdx = fs.readFileSync(path.join(tmp, 'index.html'), 'utf8');
  assert.ok(tmpIdx.includes('js/app.js?v=20269999z'), 'bump_version.py --bump-assets must update index.html asset query stamps');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log('PASS scripts/bump_version.py --check and isolated bump round-trip');
