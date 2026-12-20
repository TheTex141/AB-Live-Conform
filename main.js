'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, net, clipboard, powerSaveBlocker, powerMonitor, Notification } = require('electron');
const path = require('path'), fs = require('fs'), os = require('os');
const { Engine, SEQ_EXT, findSequence } = require('./src/engine');
const Cmd = require('./src/command');
const updater = require('./src/updater');

// This app was called AB LIVE Transcoder until 1.3: bring settings and saved presets across the first time it runs under the new name
(() => {
  const now = app.getPath('userData'), old = path.join(path.dirname(now), 'AB LIVE Transcoder');
  if (path.basename(now) !== 'AB LIVE Conform') return;
  try { if (!fs.existsSync(path.join(now, 'settings.json'))) for (const f of ['settings.json', 'xpvc-settings.bin']) if (fs.existsSync(path.join(old, f))) { fs.mkdirSync(now, { recursive: true }); fs.copyFileSync(path.join(old, f), path.join(now, f)); } } catch { /* start fresh */ }
})();
let win, engine, ready, psb = null, busy = 0;
const jobs = new Map();
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
const loadSettings = () => { try { return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')); } catch { return {}; } };
const saveSettings = (s) => { try { fs.mkdirSync(path.dirname(settingsPath()), { recursive: true }); fs.writeFileSync(settingsPath() + '.tmp', JSON.stringify(s, null, 2)); fs.renameSync(settingsPath() + '.tmp', settingsPath()); } catch { /* not fatal */ } };
const send = (ch, d) => { if (win && !win.isDestroyed()) win.webContents.send(ch, d); };

function createWindow() {
  win = new BrowserWindow({
    width: 1480, height: 940, minWidth: 1120, minHeight: 700, backgroundColor: '#06080C', title: 'AB LIVE Conform',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('close', (e) => {
    if (!busy) return;
    const r = dialog.showMessageBoxSync(win, { type: 'warning', buttons: ['Keep transcoding', 'Stop and quit'], defaultId: 0, cancelId: 0, message: 'A transcode is still running', detail: 'Quitting now stops it. The unfinished file will be deleted.' });
    if (r === 0) e.preventDefault(); else for (const j of jobs.values()) j.cancel();
  });
}
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(() => {
  engine = new Engine({ resources: app.isPackaged ? process.resourcesPath : __dirname, ffmpeg: loadSettings().ffmpeg, stateFile: path.join(app.getPath('userData'), 'xpvc-settings.bin') });
  ready = engine.init(); createWindow();
});
app.on('window-all-closed', () => app.quit());

// Errors cross to the window as plain { error } so messages stay readable
const handle = (ch, fn) => ipcMain.handle(ch, async (e, ...a) => { try { return { ok: await fn(...a) }; } catch (x) { return { error: x.message || String(x), detail: x.detail || '', log: x.log || null }; } });

handle('engine:status', async () => ready);
handle('engine:locate', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose the folder that holds ffmpeg and ffprobe', properties: ['openDirectory'] }); if (r.canceled) return engine.status();
  const s = loadSettings(); s.ffmpeg = r.filePaths[0]; saveSettings(s); engine.custom = s.ffmpeg; ready = engine.init(); return ready;
});
handle('xp:configure', () => engine.configureXp());

const MEDIA = ['mov', 'mp4', 'm4v', 'mxf', 'avi', 'mkv', 'webm', 'ts', 'm2ts', 'mts', 'mpg', 'mpeg', 'vob', 'wmv', 'flv', 'dv', '3gp', 'gif', 'braw', 'r3d', 'y4m', 'ogv', 'wav', 'aif', 'aiff', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'ac3', 'eac3', 'wma', 'caf', 'png', 'tga', 'tif', 'tiff', 'dpx', 'exr', 'jpg', 'jpeg', 'bmp'];
const isMedia = (f) => MEDIA.includes(path.extname(f).slice(1).toLowerCase()) && !/^\./.test(path.basename(f)) && !/\.part\.[^.]+$/.test(f);
handle('files:pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Add video, audio or the first image of a sequence', filters: [{ name: 'Media', extensions: MEDIA }, { name: 'All files', extensions: ['*'] }], properties: ['openFile', 'multiSelections'] });
  return r.canceled ? [] : expand(r.filePaths);
});
function expand(list) {                              // folders → their media; numbered stills → one entry per sequence
  const out = [], seen = new Set();
  const dirs = new Map(), names = (d) => { if (!dirs.has(d)) dirs.set(d, fs.readdirSync(d)); return dirs.get(d); };     // each folder is only read once
  const add = (f) => { if (seen.has(f)) return; seen.add(f); if (SEQ_EXT.test(f)) { const q = findSequence(f, names(path.dirname(f))); if (q) for (const m of q.members) seen.add(m); } out.push(f); };
  for (const p of list) { let st; try { st = fs.statSync(p); } catch { continue; } if (st.isDirectory()) [...names(p)].sort().map(n => path.join(p, n)).filter(f => isMedia(f)).forEach(add); else add(p); }
  return out;
}
handle('files:expand', (l) => expand(l));
handle('files:probe', async (f, rate) => { await ready; return engine.probe(f, rate); });
handle('files:black', async (info) => { await ready; return engine.black(info); });
handle('files:key', async (info, a, b) => { await ready; return engine.key(info, a, b); });
handle('files:frame', async (info, t, w) => { await ready; const b = await engine.frame(info, t, w); return b ? new Uint8Array(b) : null; });
handle('job:plan', (info, s) => {
  const p = Cmd.plan(info, s); const d = Cmd.describe(p); let cmd = '';
  try { if (!p.errors.length) cmd = p.native ? 'ffmpeg ' + Cmd.buildNativeVideo(info, p, { caps: engine.caps }).join(' ') + '  |  vfwbridge encode …' : 'ffmpeg ' + Cmd.build(info, p, { out: 'output.' + (p.container.ext || 'seq'), caps: engine.caps }).join(' '); } catch { /* preview only */ }
  return { ...d, notes: [...new Set(p.notes)], errors: p.errors, outDur: p.outDur, alpha: p.video && p.video.alpha, rate: p.video && p.video.rate.id, interlaced: !!(p.video && p.video.interlaced && !p.video.psf), cmd, through: p.video && p.video.through, speed: p.video && p.video.speed };
});

// ---------- output names
function outBase(info, s, o) {
  const p = Cmd.plan(info, s), d = Cmd.describe(p), clean = (x) => String(x).replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim();
  const full = info.sequence ? info.name.replace(/\.[^.]+$/, '') : path.basename(info.source, path.extname(info.source));
  const stem = /\{(format|codec)\}/.test(o.template || '{format}') ? Cmd.cleanStem(full) : full;
  const now = new Date(), z = (n) => String(n).padStart(2, '0');
  let name = clean((o.template || '{name}_{format}_{codec}').replace(/\{(\w+)\}/g, (m, k) => ({ name: stem, format: d.format, codec: d.codec.replace(/\s*\+\s*/g, '').replace(/\s+/g, '-'), preset: o.presetName || 'Custom', date: `${now.getFullYear()}-${z(now.getMonth() + 1)}-${z(now.getDate())}` })[k] ?? m)) || stem;
  const dir = o.dest || info.dir; if (!fs.existsSync(dir)) throw new Error(`The export folder can’t be found: ${dir}. Reconnect the drive or choose another export location.`);
  const ext = p.container.ext ? '.' + p.container.ext : '', sfx = p.video && p.video.alpha === 'pair' ? ['_FILL', '_KEY'] : [''];
  const taken = (b) => [...jobs.values()].some(j => j.base === b) || sfx.some(x => { const f = b + x + ext; return fs.existsSync(f) && (!o.overwrite || path.resolve(f) === path.resolve(info.source)); });
  const tag = o.xpTags ? Cmd.incoderTag(p) : ''; let b = path.join(dir, name + tag); for (let i = 2; taken(b); i++) b = path.join(dir, `${name}_${i}${tag}`);      // the tag stays last
  return b;
}
handle('job:start', async (id, info, s, o) => {
  await ready; const base = outBase(info, s, o || {});
  if (psb == null) psb = powerSaveBlocker.start('prevent-app-suspension');
  let j = null; j = engine.start(info, s, base, (x) => { const n = Date.now(); if (!j || n - (j.t || 0) > 200 || x.pct >= 100) { if (j) j.t = n; send('job:progress', { id, ...x }); } });
  j.base = base; jobs.set(id, j); busy = jobs.size; win.setProgressBar(0.01);
  try { const r = await j.promise; for (const f of r.files) made.add(path.resolve(f)); return { files: r.files, levels: r.levels, seconds: r.seconds, log: r.log, bytes: r.files.reduce((a, f) => { try { const t = fs.statSync(f); return a + (t.isDirectory() ? fs.readdirSync(f).reduce((x, n) => x + fs.statSync(path.join(f, n)).size, 0) : t.size); } catch { return a; } }, 0) }; }
  finally { jobs.delete(id); busy = jobs.size; if (!busy && psb != null) { powerSaveBlocker.stop(psb); psb = null; } }
});
handle('job:cancel', (id) => { const j = jobs.get(id); if (j) j.cancel(); return !!j; });
handle('app:busy', (frac, doneMsg) => { if (win) win.setProgressBar(frac == null ? -1 : frac); if (doneMsg && !win.isFocused() && Notification.isSupported()) new Notification({ title: 'AB LIVE Conform', body: doneMsg }).show(); return true; });

handle('dialog:folder', async (title) => { const r = await dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory'] }); return r.canceled ? null : r.filePaths[0]; });
handle('shell:reveal', (f) => { shell.showItemInFolder(f); return true; });
handle('shell:url', (u) => { if (/^https:\/\/(github\.com|ablive\.tech)\//.test(u)) shell.openExternal(u); return true; });
handle('clip:copy', (t) => { clipboard.writeText(String(t)); return true; });
handle('settings:get', () => loadSettings());
handle('settings:set', (s) => { saveSettings({ ...loadSettings(), ...s }); return true; });
handle('app:version', () => app.getVersion());

// ---------- watch folder: a file is picked up once it has stopped growing
const made = new Set(); let watch = null;
handle('watch:set', (dir) => {
  if (watch) clearInterval(watch.timer); watch = null; if (!dir) return null;
  const seen = new Set(fs.readdirSync(dir)), size = new Map();
  watch = { timer: setInterval(() => {
    let l; try { l = fs.readdirSync(dir); } catch { return; }
    for (const n of l) {
      if (seen.has(n)) continue; const f = path.join(dir, n);
      if (made.has(path.resolve(f)) || !isMedia(f) || SEQ_EXT.test(f)) { seen.add(n); continue; }
      if ([...jobs.values()].some(j => path.resolve(f).startsWith(path.resolve(j.base)))) continue;
      let st; try { st = fs.statSync(f); } catch { continue; } if (!st.isFile()) { seen.add(n); continue; }
      const last = size.get(n); if (last && last.s === st.size && st.size > 0) { if (++last.k >= 2) { seen.add(n); size.delete(n); send('watch:file', f); } } else size.set(n, { s: st.size, k: 0 });
    }
  }, 2000) };
  return dir;
});

// ---------- updates (GitHub Releases, same as the other AB LIVE apps)
// Looks shortly after opening and every four hours, downloads quietly, then installs on request or when the app is next closed.
let upd = { state: 'idle' }, staged = null, installing = false, checking = null;
const updDir = () => path.join(app.getPath('userData'), 'updates');
const setUpd = (x) => { upd = { ...upd, ...x }; send('upd:state', upd); return upd; };
const fetcher = (u, o) => net.fetch(u, o);
const autoOn = () => (loadSettings().ui || {}).autoUpdate !== false;
async function checkUpdates() {
  if (staged) return upd; if (checking) return checking;
  checking = (async () => {
    try {
      setUpd({ state: 'checking', error: null });
      const r = await updater.checkLatest(fetcher, app.getVersion()), fl = updater.flavour();
      if (!r.newer) { fs.rmSync(updDir(), { recursive: true, force: true }); return setUpd({ state: 'latest' }); }
      const why = r.asset ? updater.blocked(app, fl) : 'The installer for this computer isn\u2019t ready yet.';
      if (why) return setUpd({ state: 'manual', version: r.latest, why, url: r.url });
      fs.mkdirSync(updDir(), { recursive: true }); const f = path.join(updDir(), r.asset.name);
      for (const n of fs.readdirSync(updDir())) if (n !== r.asset.name) fs.rmSync(path.join(updDir(), n), { force: true });
      if (!updater.verify(f, r.asset)) {
        setUpd({ state: 'downloading', version: r.latest, pct: 0 });
        await updater.download(fetcher, r.asset.url, f, (p) => { const pct = p.total ? Math.round(p.got / p.total * 100) : 0; if (pct !== upd.pct) setUpd({ pct }); });
        if (!updater.verify(f, r.asset)) { fs.rmSync(f, { force: true }); throw new Error('The download was damaged. It will be tried again later.'); }
      }
      staged = f; return setUpd({ state: 'ready', version: r.latest });
    } catch (e) { return setUpd({ state: 'error', error: /404/.test(e.message) ? 'No release has been published yet.' : /damaged/.test(e.message) ? e.message : 'Couldn\u2019t reach GitHub. Are you online?' }); }
    finally { checking = null; }
  })();
  return checking;
}
function applyUpdate(relaunch) { if (!staged || installing) return; installing = true; updater.install(staged, app, updater.flavour(), relaunch); }
handle('upd:check', () => checkUpdates());
handle('upd:state', () => upd);
handle('upd:install', () => {
  if (!staged) throw new Error('The update hasn\u2019t finished downloading yet.');
  if (busy) throw new Error('Wait for the current transcode to finish first.');
  applyUpdate(true); setTimeout(() => app.quit(), 300); return true;
});
app.whenReady().then(() => {
  if (!app.isPackaged && !process.env.ABLIVE_TEST_UPDATES) return;
  const tick = () => { if (autoOn()) checkUpdates(); }; setTimeout(tick, 5000); setInterval(tick, 4 * 3600e3);
  powerMonitor.on('shutdown', () => { staged = null; });             // never start replacing files while the computer is turning off
  win.on('session-end', () => { staged = null; });
});
app.on('will-quit', () => { if (autoOn()) try { applyUpdate(false); } catch { /* it will be offered again next time */ } });
