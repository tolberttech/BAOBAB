/**
 * Makes the installers for the system it runs on, in installers/. Run `npm run build` first.
 *   node scripts/package.mjs [--arch x64|arm64]
 * Each holds the official Node.js, the server as it is in this repository, the built interface, and what they need.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const NODE = '22.24.0';
const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const wanted = process.argv.indexOf('--arch'), arch = wanted > 0 ? process.argv[wanted + 1] : process.arch, os = process.platform;
if (!['x64', 'arm64'].includes(arch) || !['win32', 'darwin', 'linux'].includes(os)) throw new Error(`Not made for ${os} ${arch}.`);
if (!fs.existsSync('apps/web/dist/index.html')) throw new Error('Run npm run build first.');

const root = process.cwd(), out = path.join(root, 'installers'), work = path.join(out, 'work'), stage = path.join(work, 'stage');
const run = (program, args, options = {}) => execFileSync(program, args, { stdio: 'inherit', ...options });
const write = (file, text, mode) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, { mode }); };
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });

// ---- The program ----------------------------------------------------------------------------------------------------
const app = path.join(stage, 'app');
for (const f of ['package.json', 'package-lock.json', 'packages/protocol/package.json', 'apps/web/package.json', 'apps/server/package.json', 'apps/server/src', 'apps/web/dist', 'THIRD_PARTY_NOTICES.md']) fs.cpSync(f, path.join(app, f), { recursive: true });
// npm is run through node, so that no shell is needed on Windows.
const npm = process.env.npm_execpath ?? path.join(path.dirname(process.execPath), os === 'win32' ? 'node_modules/npm/bin/npm-cli.js' : '../lib/node_modules/npm/bin/npm-cli.js');
run(process.execPath, [npm, 'ci', '--omit=dev', '--ignore-scripts', '--workspace', '@baobab/server', '--no-audit', '--no-fund', `--os=${os}`, `--cpu=${arch}`], { cwd: app });
for (const f of ['node_modules/@baobab', 'node_modules/.bin', 'package-lock.json', 'packages', 'apps/web/package.json', 'node_modules/@anthropic-ai/sdk/src']) fs.rmSync(path.join(app, f), { recursive: true, force: true });
for (const f of fs.readdirSync(path.join(app, 'node_modules'), { recursive: true, encoding: 'utf8' })) if (/\.(d\.[cm]?ts|map)$|\.pdb$/.test(f)) fs.rmSync(path.join(app, 'node_modules', f));
if (!fs.readdirSync(path.join(app, 'node_modules/@lydell')).some((d) => d === `node-pty-${os}-${arch}`)) throw new Error('The terminal component for this system is missing.');

// ---- Node.js, with npm, so that projects can be built without installing anything else ----------------------------------
const name = `node-v${NODE}-${{ win32: 'win', darwin: 'darwin', linux: 'linux' }[os]}-${arch}`, archive = name + (os === 'win32' ? '.zip' : '.tar.gz');
const download = async (file) => { const r = await fetch(`https://nodejs.org/dist/v${NODE}/${file}`); if (!r.ok) throw new Error(`${file}: ${r.status}`); return Buffer.from(await r.arrayBuffer()); };
const data = await download(archive), sum = crypto.createHash('sha256').update(data).digest('hex');
if (!(await download('SHASUMS256.txt')).toString().split('\n').includes(`${sum}  ${archive}`)) throw new Error(`${archive} is not what nodejs.org says it should be.`);
fs.writeFileSync(path.join(work, archive), data);
// On Windows, the tar that comes with the system reads zip files. The one from Git does not.
run(os === 'win32' ? path.join(process.env.SystemRoot, 'System32/tar.exe') : 'tar', ['-xf', archive], { cwd: work });
for (const f of os === 'win32' ? ['node.exe', 'npm', 'npm.cmd', 'npx', 'npx.cmd', 'node_modules/npm', 'LICENSE'] : ['bin/node', 'bin/npm', 'bin/npx', 'lib/node_modules/npm', 'LICENSE']) fs.cpSync(path.join(work, name, f), path.join(stage, 'node', f), { recursive: true, verbatimSymlinks: true });

// ---- Each system's own form -------------------------------------------------------------------------------------------
const START = '--disable-warning=ExperimentalWarning';
const made = [];
if (os === 'win32') {
  const csc = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  run(csc, ['/nologo', '/target:winexe', `/win32icon:${path.join(root, 'packaging/icon.ico')}`, `/out:${path.join(stage, 'Baobab Studio.exe')}`, path.join(root, 'packaging/launcher.cs')]);
  run(path.join(process.env['ProgramFiles(x86)'], 'Inno Setup 6/ISCC.exe'), ['/Q', `/DVersion=${version}`, `/DStage=${stage}`, `/DOut=${out}`, path.join(root, 'packaging/windows.iss')]);
  made.push(`BaobabStudio-${version}-windows-x64.exe`);
} else if (os === 'darwin') {
  const image = path.join(work, 'image'), contents = path.join(image, 'Baobab Studio.app/Contents');
  fs.mkdirSync(contents, { recursive: true });
  fs.renameSync(stage, path.join(contents, 'Resources'));
  fs.copyFileSync('packaging/icon.icns', path.join(contents, 'Resources/icon.icns'));
  // It ends at once and leaves the server running, so that each click on the icon opens the page again.
  write(path.join(contents, 'MacOS/baobab-studio'), `#!/bin/sh
here=$(cd "$(dirname "$0")/../Resources" && pwd)
if [ "$1" = --quit ]; then exec "$here/node/bin/node" ${START} "$here/app/apps/server/src/desktop.ts" --quit; fi
nohup "$here/node/bin/node" ${START} "$here/app/apps/server/src/desktop.ts" >/dev/null 2>&1 </dev/null &
`, 0o755);
  const keys = { CFBundleName: 'Baobab Studio', CFBundleDisplayName: 'Baobab Studio', CFBundleIdentifier: 'io.github.tolberttech.baobab-studio', CFBundleExecutable: 'baobab-studio', CFBundleIconFile: 'icon', CFBundlePackageType: 'APPL', CFBundleShortVersionString: version, CFBundleVersion: version, LSMinimumSystemVersion: '12.0' };
  write(path.join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${Object.entries(keys).map(([k, v]) => `<key>${k}</key><string>${v}</string>`).join('\n')}
<key>LSUIElement</key><true/>
</dict></plist>
`);
  // Signed without an identity: it can run, but macOS asks the person to allow it. See docs/DEPLOYMENT.md.
  run('codesign', ['--force', '--sign', '-', path.join(image, 'Baobab Studio.app')]);
  fs.symlinkSync('/Applications', path.join(image, 'Applications'));
  const file = `BaobabStudio-${version}-macos-${arch}.dmg`;
  for (let attempt = 1; ; attempt++) {
    try { run('hdiutil', ['create', '-quiet', '-ov', '-volname', 'Baobab Studio', '-srcfolder', image, '-format', 'ULMO', path.join(out, file)]); break; } catch (error) { if (attempt === 4) throw error; } // "Resource busy" now and then
  }
  made.push(file);
} else {
  const starter = `#!/bin/sh
here=$(dirname "$(readlink -f "$0")")
exec "$here/node/bin/node" ${START} "$here/app/apps/server/src/desktop.ts" "$@"
`;
  const tree = path.join(work, 'baobab-studio');
  fs.renameSync(stage, tree);
  write(path.join(tree, 'baobab-studio'), starter, 0o755);
  fs.copyFileSync('packaging/icon.png', path.join(tree, 'icon.png'));
  const tar = `baobab-studio-${version}-linux-${arch}.tar.xz`;
  run('tar', ['-cJf', path.join(out, tar), '--owner=0', '--group=0', '-C', work, 'baobab-studio'], { env: { ...process.env, XZ_OPT: '-9 -T0' } });

  const deb = path.join(work, 'deb'), size = Math.round(Number(execFileSync('du', ['-sk', tree], { encoding: 'utf8' }).split('\t')[0]));
  fs.mkdirSync(path.join(deb, 'opt'), { recursive: true });
  fs.renameSync(tree, path.join(deb, 'opt/baobab-studio'));
  fs.mkdirSync(path.join(deb, 'usr/bin'), { recursive: true });
  fs.symlinkSync('/opt/baobab-studio/baobab-studio', path.join(deb, 'usr/bin/baobab-studio'));
  write(path.join(deb, 'usr/share/applications/baobab-studio.desktop'), `[Desktop Entry]
Type=Application
Name=Baobab Studio
Comment=Build. Create. Innovate.
Comment[fr]=Construire. Créer. Innover.
Comment[pt]=Construir. Criar. Inovar.
Exec=/opt/baobab-studio/baobab-studio
Icon=/opt/baobab-studio/icon.png
Categories=Development;IDE;
Terminal=false
StartupNotify=false
`, 0o644);
  const debArch = { x64: 'amd64', arm64: 'arm64' }[arch];
  write(path.join(deb, 'DEBIAN/control'), `Package: baobab-studio
Version: ${version}
Architecture: ${debArch}
Maintainer: Baobab Studio <https://github.com/tolberttech/BAOBAB>
Installed-Size: ${size}
Depends: libc6 (>= 2.28), libstdc++6
Recommends: git, bubblewrap, xdg-utils
Section: devel
Priority: optional
Homepage: https://github.com/tolberttech/BAOBAB
Description: AI-powered development environment
 Editor, terminal, Git and Grandpa AI, in your own browser, on your own computer.
`);
  const file = `baobab-studio_${version}_${debArch}.deb`;
  run('chmod', ['-R', 'go-w,a+rX', deb]);
  run('dpkg-deb', ['--root-owner-group', '-Zxz', '-z9', '--build', deb, path.join(out, file)]);
  made.push(tar, file);
}
fs.rmSync(work, { recursive: true, force: true });
for (const file of made) {
  const bytes = fs.readFileSync(path.join(out, file)), hash = crypto.createHash('sha256').update(bytes).digest('hex');
  fs.writeFileSync(path.join(out, `${file}.sha256`), `${hash}  ${file}\n`);
  console.log(`${file}  ${(bytes.length / 1e6).toFixed(1)} MB`);
}
