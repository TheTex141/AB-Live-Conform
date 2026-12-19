// Runs on the build machines after packaging: perform a real update with the installer that was just built.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const U = require('../src/updater'), dist = path.join(__dirname, '..', 'dist'), find = (re) => path.join(dist, fs.readdirSync(dist).find(n => re.test(n)));
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
if (process.argv[2] === 'swap') {                     // stands in for the running app: start the update, then exit
  const a = JSON.parse(process.argv[3]); console.log(U.install(a.file, { getPath: () => a.exe }, a.fl, false)); process.exit(0);
}
const until = async (ok, what) => { for (let i = 0; i < 180; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 1000)); } throw new Error('Timed out: ' + what); };
const swap = (o, env) => execFileSync(process.execPath, [__filename, 'swap', JSON.stringify(o)], { stdio: 'inherit', env: { ...process.env, ...env } });
(async () => {
  if (process.platform === 'darwin') {
    const app = path.join(T, 'AB LIVE Transcoder.app'), dmg = path.join(T, 'new.dmg'); fs.copyFileSync(find(/universal\.dmg$/), dmg);
    execFileSync('ditto', [path.join(dist, 'mac-universal', 'AB LIVE Transcoder.app'), app]); fs.writeFileSync(path.join(app, 'OLD'), '');
    const exe = path.join(app, 'Contents', 'MacOS', 'AB LIVE Transcoder'); if (U.blocked({ getPath: () => exe }, 'mac')) throw new Error('reported as blocked');
    swap({ file: dmg, exe, fl: 'mac' }); await until(() => !fs.existsSync(dmg), 'Mac swap');
    if (fs.existsSync(path.join(app, 'OLD')) || fs.readdirSync(T).some(n => /\.(old|new)$/.test(n))) throw new Error('old version left behind');
    execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' }); console.log('update ok: Mac app replaced');
  } else if (process.platform === 'win32') {
    const p = path.join(T, 'Portable App.exe'), n = path.join(T, 'new.exe'); fs.writeFileSync(p, 'old'); fs.copyFileSync(find(/win-portable\.exe$/), n); const size = fs.statSync(n).size;
    swap({ file: n, fl: 'win-portable' }, { PORTABLE_EXECUTABLE_FILE: p }); await until(() => fs.statSync(p).size === size && !fs.existsSync(n), 'portable swap'); console.log('update ok: portable app replaced');
    const exe = path.join(process.env.LOCALAPPDATA, 'Programs', 'ablive-transcoder', 'AB LIVE Transcoder.exe'), set = find(/win-x64\.exe$/);
    const asar = path.join(path.dirname(exe), 'resources', 'app.asar');
    for (const k of ['install', 'update over it']) { if (fs.existsSync(asar)) fs.writeFileSync(asar, 'old'); swap({ file: set, fl: 'win' }); await until(() => fs.existsSync(exe) && fs.existsSync(asar) && fs.statSync(asar).size > 10000, k); console.log('update ok: installer,', k); await new Promise(r => setTimeout(r, 8000)); }
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
