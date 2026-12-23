// Runs on the build machines after packaging: perform a real update with the installer that was just built.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const U = require('../src/updater'), dist = path.join(__dirname, '..', 'dist'), find = (re) => path.join(dist, fs.readdirSync(dist).find(n => re.test(n)));
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
if (process.argv[2] === 'swap') {                     // stands in for the running app: start the update, then exit
  const a = JSON.parse(process.argv[3]); console.log(U.install(a.file, { getPath: () => a.exe }, a.fl, false)); process.exit(0);
}
const until = async (ok, what, secs = 180) => { for (let i = 0; i < secs; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 1000)); } throw new Error('Timed out: ' + what); };
const swap = (o, env) => execFileSync(process.execPath, [__filename, 'swap', JSON.stringify(o)], { stdio: 'inherit', env: { ...process.env, ...env } });
(async () => {
  if (process.platform === 'darwin') {
    const app = path.join(T, 'AB LIVE Conform.app'), dmg = path.join(T, 'new.dmg'); fs.copyFileSync(find(/universal\.dmg$/), dmg);
    execFileSync('ditto', [path.join(dist, 'mac-universal', 'AB LIVE Conform.app'), app]); fs.writeFileSync(path.join(app, 'OLD'), '');
    const exe = path.join(app, 'Contents', 'MacOS', 'AB LIVE Conform'); if (U.blocked({ getPath: () => exe }, 'mac')) throw new Error('reported as blocked');
    swap({ file: dmg, exe, fl: 'mac' }); await until(() => !fs.existsSync(dmg), 'Mac swap');
    if (fs.existsSync(path.join(app, 'OLD')) || fs.readdirSync(T).some(n => /\.(old|new)$/.test(n))) throw new Error('old version left behind');
    execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' }); console.log('update ok: Mac app replaced');
    // a copy still named after the old app takes the new name
    const was = path.join(T, 'AB LIVE Transcoder.app'); fs.renameSync(app, was); fs.copyFileSync(find(/universal\.dmg$/), dmg);
    swap({ file: dmg, exe: path.join(was, 'Contents', 'MacOS', 'AB LIVE Conform'), fl: 'mac' }); await until(() => !fs.existsSync(dmg), 'Mac rename');
    if (fs.existsSync(was) || !fs.existsSync(app)) throw new Error('the Mac app kept its old name'); console.log('update ok: Mac app renamed');
  } else if (process.platform === 'win32') {
    const p = path.join(T, 'Portable App.exe'), n = path.join(T, 'new.exe'); fs.writeFileSync(p, 'old'); fs.copyFileSync(find(/win-portable\.exe$/), n); const size = fs.statSync(n).size;
    swap({ file: n, fl: 'win-portable' }, { PORTABLE_EXECUTABLE_FILE: p }); await until(() => fs.statSync(p).size === size && !fs.existsSync(n), 'portable swap'); console.log('update ok: portable app replaced');
    const set = find(/win-x64\.exe$/), roots = [path.join(process.env.LOCALAPPDATA, 'Programs'), process.env.ProgramFiles, process.env['ProgramFiles(x86)']];
    const where = () => roots.flatMap(r => ['AB LIVE Conform', 'AB LIVE Transcoder'].map(n => path.join(r, n, 'resources', 'app.asar'))).find(f => fs.existsSync(f)) || '';
    // start from the last version published under the old name
    execFileSync('gh', ['release', 'download', 'v1.2.0', '-R', process.env.GITHUB_REPOSITORY, '-p', '*win-x64.exe', '-D', T], { stdio: 'inherit' });
    const old1 = path.join(T, fs.readdirSync(T).find(n => /win-x64\.exe$/.test(n)));       // GitHub's Windows machines are sometimes slow to install: allow longer, and try once more
    swap({ file: old1, fl: 'win' }); try { await until(where, 'old version', 300); } catch { console.log('old version slow to install, trying again'); swap({ file: old1, fl: 'win' }); await until(where, 'old version', 420); } await new Promise(r => setTimeout(r, 8000));
    const dir = path.resolve(where(), '..', '..'), exes = () => fs.readdirSync(dir).filter(n => /^AB LIVE .*\.exe$/.test(n)); console.log('old version installed:', dir, exes());
    for (const k of ['upgrade from Transcoder 1.2.0', 'update over it']) { const old = where(); if (old) fs.writeFileSync(old, 'old'); swap({ file: set, fl: 'win' }); await until(() => where() && fs.statSync(where()).size > 10000, k); await new Promise(r => setTimeout(r, 8000)); const at = path.resolve(where(), '..', '..'), l = fs.readdirSync(at).filter(n => /^AB LIVE .*\.exe$/.test(n)); console.log('update ok: installer,', k, at, l); if (String(l) !== 'AB LIVE Conform.exe') throw new Error('wrong programs left behind: ' + l); }
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
