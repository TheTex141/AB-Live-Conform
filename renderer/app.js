'use strict';
const $ = (id) => document.getElementById(id), F = window.Formats;
const el = (tag, props = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (v == null || v === false) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else if (k in e && k !== 'list') e[k] = v; else e.setAttribute(k, v); } e.append(...kids.flat().filter(x => x != null && x !== false)); return e; };
async function call(fn, ...a) { const r = await fn(...a); if (r.error) { const e = new Error(r.error); e.detail = r.detail; e.log = r.log; throw e; } return r.ok; }

const S = { jobs: [], sel: new Set(), lead: null, engine: null, tab: 'video', running: false, user: [], closed: {}, upd: { state: 'idle' },
  o: { destMode: 'src', dest: '', destRecent: [], template: '{name}_{format}_{codec}', overwrite: false, xpTags: false, parallel: 1, small: true, autoBlack: false, autoUpdate: true, watchDir: '', watchAuto: true, lastPreset: 'xp-4444', norm: { on: false, loudness: '-23', loudT: -18, maxPeak: -1 } } };
let uid = 1;
const job = () => S.jobs.find(j => j.id === S.lead) || null;
const selected = () => S.jobs.filter(j => S.sel.has(j.id));
const clock = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, z = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${z}` : `${m}:${z}`; };
const bytes = (b) => b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1e3)) + ' kB';
const tc = (t, fps) => { const n = Math.round(fps), f = Math.round(t * fps), s = Math.floor(f / n); const z = (x) => String(x).padStart(2, '0'); return `${z(Math.floor(s / 3600))}:${z(Math.floor(s / 60) % 60)}:${z(s % 60)}:${z(f % n)}`; };
const persist = () => window.tx.save({ ui: S.o, presets: S.user });
const allPresets = () => [...F.PRESETS, ...S.user];
const presetSettings = (id) => { const u = S.user.find(p => p.id === id); return u ? Object.assign(F.normalise(u.s), { preset: id }) : F.preset(id); };
// settings as they will really run: the queue-wide level, when on, replaces each file's own
const eff = (x) => { const s = { ...x, small: S.o.small }; return S.o.norm.on ? { ...s, loudness: S.o.norm.loudness, loudT: S.o.norm.loudT, maxPeak: S.o.norm.maxPeak, gain: 0 } : s; };
const LOUD = [['-23', '−23 LUFS (EBU R 128, UK and Europe)'], ['-24', '−24 LKFS (ATSC A/85, US)'], ['-16', '−16 LUFS (podcasts)'], ['-14', '−14 LUFS (YouTube, Spotify)'], ['custom', 'My own loudness target'], ['peak', 'Match peaks to the maximum level']];
const presetName = (id) => (allPresets().find(p => p.id === id) || {}).name || 'Custom';

// ------------------------------------------------------------------ files in
async function addPaths(paths, extra) {
  let list; try { list = await call(window.tx.expand, paths); } catch { list = paths; }
  const fresh = [];
  for (const path of list) {
    const j = { id: 'j' + uid++, path, name: path.split(/[\\/]/).pop(), state: 'reading', s: presetSettings((extra && extra.preset) || S.o.lastPreset) || F.preset('xp-4444'), pct: 0, t: 0 };
    S.jobs.push(j); fresh.push(j);
  }
  if (!fresh.length) return [];
  if (!S.lead || !extra) { S.lead = fresh[0].id; S.sel = new Set([fresh[0].id]); }
  renderAll();
  await pool(fresh, 4, async (j) => {
    try {
      j.info = await call(window.tx.probe, j.path); j.name = j.info.name; j.state = 'ready'; if (j.info.warning) j.warn = j.info.warning;
      if (!j.info.video && !F.C[j.s.container].audio) j.s = presetSettings('wav24');
      if (S.o.autoBlack && j.info.video) { j.state = 'reading'; await findBlack(j); j.state = 'ready'; }
      await replan(j); queueSoon(); if (j.id === S.lead) renderJob();
      if (j.info.video) { const b = await window.tx.frame(j.info, Math.min(j.info.duration * 0.25, 20), 200); if (b.ok) { j.thumb = URL.createObjectURL(new Blob([b.ok], { type: 'image/png' })); queueSoon(); } }
      if (j.info.video) { if (S.o.autoBlack) j.blackChecked = true; blackQueue.push(j); nextBlack(); }
    } catch (e) { j.state = 'unreadable'; j.error = e.message; queueSoon(); if (j.id === S.lead) renderJob(); }
  });
  renderFoot(); return fresh;
}
// a few at a time: a folder of 200 clips shouldn't start 200 programs at once
async function pool(list, n, fn) { let i = 0; await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) await fn(list[i++]); })); }
const blackQueue = []; let blackBusy = 0; async function nextBlack() { if (blackBusy >= 2) return; const j = blackQueue.shift(); if (!j) return; blackBusy++; try { if (S.jobs.includes(j)) { if (!j.blackChecked) await findBlack(j); await findKey(j); } } finally { blackBusy--; nextBlack(); } }
let queued = 0; const queueSoon = () => { if (!queued) queued = setTimeout(() => { queued = 0; renderQueue(); renderFoot(); blackUI(); }, 60); };
// ---- black frames at the start and end: found as files are added, removed only when asked (or always, if set in Settings)
const frames = (n, r) => `${n} ${n === 1 ? 'frame' : 'frames'} (${(n / r).toFixed(n / r < 1 ? 2 : 1)}s)`;
const inOut = (j) => { const r = j.info.video.rate.v; return [secs(j.s.inT, r, 0), secs(j.s.outT, r, Infinity)]; };
function hasBlack(j) { const b = j.black; if (!b || !j.info || !j.info.video) return false; if (b.all) return true; const [a, z] = inOut(j), half = 0.5 / j.info.video.rate.v; return (b.start > 0 && a < b.in - half) || (b.end > 0 && z > b.out + half); }
function blackText(j) {
  const b = j.black, r = j.info.video.rate.v, w = j.info.video.alpha ? 'empty' : 'black'; if (b.all) return `Every frame of this clip is ${w}.`;
  return `This clip has ${[b.start && `${frames(b.start, r)} of ${w} at the start`, b.end && `${frames(b.end, r)} at the end`.replace(') at', b.start ? ') at' : `) of ${w} at`)].filter(Boolean).join(' and ')}.${b.sound ? ' There is sound under it, which would be cut too.' : ''}`;
}
async function cutBlack(list) {
  for (const j of list) { const b = j.black; if (!b || b.all || j.state === 'running') continue; const r = j.info.video.rate.v, [a, z] = inOut(j), half = 0.5 / r; j.cut = { inT: j.s.inT, outT: j.s.outT }; const x = {};
    if (b.start && a < b.in - half) x.inT = tc(b.in, r); if (b.end && z > b.out + half) x.outT = tc(b.out, r); j.s = { ...j.s, ...x }; if (x.inT) j.t = b.in; if (j.state !== 'waiting') { j.state = 'ready'; j.result = null; } await replan(j); }
  renderAll();
}
async function uncut(j) { Object.assign(j.s, j.cut); j.cut = null; await replan(j); renderAll(); }
async function findKey(j) { if (!j.info.video || !j.info.video.alpha || j.info.video.undecodable) return; const [a, z] = inOut(j), at = `${a}-${z}`; if (j.keyAt === at) return; j.keyAt = at; try { const r = await call(window.tx.key, j.info, a, isFinite(z) ? z : null); if (j.keyAt === at) j.key = r; } catch { j.key = { state: 'unknown' }; } if (j.id === S.lead && S.tab === 'key') renderPane(); }
async function findBlack(j) { try { const b = await call(window.tx.black, j.info); j.blackChecked = true; if (!S.jobs.includes(j)) return; j.black = b; if (!b) return; if (S.o.autoBlack && !b.all && j.state !== 'running') await cutBlack([j]); else { queueSoon(); if (j.id === S.lead) renderJob(true); } } catch { /* only a hint */ } }
async function replan(j) { if (!j.info) return; const k = (j.planNo = (j.planNo || 0) + 1); try { const p = await call(window.tx.plan, j.info, eff(j.s)); if (k === j.planNo) j.plan = p; } catch (e) { if (k === j.planNo) j.plan = { errors: [e.message], notes: [], format: '?', codec: '', container: '', audio: '' }; } }
function remove(j) { if (j.state === 'running') window.tx.cancel(j.id); S.jobs = S.jobs.filter(x => x !== j); S.sel.delete(j.id); if (S.lead === j.id) { S.lead = (selected()[0] || S.jobs[0] || {}).id || null; if (S.lead) S.sel.add(S.lead); } renderAll(); }

// change a setting on every selected job
async function change(patch, keepPreset) {
  for (const j of selected()) { if (j.state === 'running') continue; j.s = F.normalise({ ...j.s, ...(typeof patch === 'function' ? patch(j) : patch) }); if (!keepPreset) j.s.preset = null; if (j.state !== 'unreadable' && j.info) { j.state = 'ready'; j.error = null; j.result = null; } }
  renderJob(true); renderPresets(); await Promise.all(selected().map(replan)); if (selected().some(j => j.keyAt)) selected().forEach(j => { if (j.keyAt) findKey(j); }); renderJob(true); renderQueue(); renderFoot();
}
function applyPreset(id) {
  const s = presetSettings(id); S.o.lastPreset = id; persist();
  if (!selected().length) return renderPresets();
  const keep = (j) => ({ inT: j.s.inT, outT: j.s.outT, srcScan: j.s.srcScan });
  for (const j of selected()) if (j.state !== 'running') { j.s = { ...s, ...keep(j) }; }
  change({}, true);
}

// ------------------------------------------------------------------ queue
function renderQueue() {
  const l = $('qlist'); $('qCount').textContent = S.jobs.length || ''; $('clearBtn').hidden = !S.jobs.some(j => j.state === 'done');
  if (!S.jobs.length) return l.replaceChildren(el('div', { class: 'qempty' }, 'Nothing here yet. Files you add wait here until you press Start.'));
  const top = l.scrollTop;
  l.replaceChildren(...S.jobs.map(j => {
    const p = j.plan, v = j.info && j.info.video;
    const st = { reading: ['Reading…', ''], ready: [p ? (p.errors.length ? p.errors[0] : `To ${p.format} ${p.codec}`) : '', p && p.errors.length ? 'bad' : ''], waiting: [S.jobs.find(x => x.state === 'waiting') === j ? 'Up next' : 'Waiting', ''], running: [runText(j), 'run'], done: [`Done in ${clock(j.seconds || 0)}, ${bytes(j.bytes || 0)}`, 'ok'], failed: [j.error, 'bad'], unreadable: [j.error, 'bad'] }[j.state];
    const e = el('div', { class: 'qi' + (S.sel.has(j.id) ? ' sel' : ''), role: 'option', 'aria-selected': String(S.sel.has(j.id)), title: j.path, draggable: 'true', onclick: (ev) => pick(j, ev), oncontextmenu: (ev) => qMenu(j, ev), ondragstart: (ev) => qDragStart(j, ev), ondragend: qDragEnd },
      el('div', { class: 'th' }, j.thumb ? el('img', { src: j.thumb, alt: '' }) : v || !j.info ? '' : 'Audio'),
      el('div', { style: 'min-width:0' }, el('div', { class: 'n' }, j.name), el('div', { class: 's' }, j.info ? inText(j.info).join(' ') : ' '), el('div', { class: 'st ' + st[1], title: st[0] }, st[0])),
      el('button', { class: 'x', 'aria-label': 'Remove ' + j.name, title: 'Remove', onclick: (ev) => { ev.stopPropagation(); remove(j); } }, '×'));
    if (j.state === 'running') { const b = el('div', { class: 'bar' }, el('i', { style: `width:${j.pct}%` })); e.append(b); }
    j.el = e; return e;
  }));
  l.scrollTop = top;
}
// ---- queue order: the queue runs top to bottom, so moving a file up makes it run sooner ----
const notStarted = (j) => !['running', 'done'].includes(j.state);
function moveJobs(ids, where) {
  const set = new Set(ids), moving = S.jobs.filter(j => set.has(j.id)); if (!moving.length) return;
  let rest = S.jobs.filter(j => !set.has(j.id)), at;
  if (where === 'next') { at = rest.findIndex(notStarted); if (at < 0) at = rest.length; }
  else if (where === 'bottom') at = rest.length;
  else if (where === 'up' || where === 'down') { const first = S.jobs.indexOf(moving[0]), last = S.jobs.indexOf(moving[moving.length - 1]); at = where === 'up' ? Math.max(0, rest.indexOf(S.jobs[first - 1])) : (last + 1 < S.jobs.length ? rest.indexOf(S.jobs[last + 1]) + 1 : rest.length); }
  else at = Math.max(0, Math.min(rest.length, where));
  rest.splice(at, 0, ...moving); S.jobs = rest; renderAll(true);
}
function closeMenu() { const m = document.getElementById('qmenu'); if (m) m.remove(); }
function qMenu(j, ev) {
  ev.preventDefault(); if (!S.sel.has(j.id)) pick(j);
  const ids = S.jobs.filter(x => S.sel.has(x.id)).map(x => x.id), n = ids.length, many = n > 1 ? ` (${n} files)` : '';
  const item = (label, fn, off) => el('button', { role: 'menuitem', disabled: !!off, onclick: () => { closeMenu(); fn(); } }, label);
  const i = S.jobs.findIndex(x => ids.includes(x.id)), last = S.jobs.map(x => ids.includes(x.id)).lastIndexOf(true);
  const m = el('div', { id: 'qmenu', class: 'qmenu', role: 'menu' },
    item('Prioritise – do next' + many, () => moveJobs(ids, 'next'), !S.jobs.some(x => ids.includes(x.id) && notStarted(x))),
    item('Move up', () => moveJobs(ids, 'up'), i <= 0), item('Move down', () => moveJobs(ids, 'down'), last >= S.jobs.length - 1),
    item('Move to the bottom', () => moveJobs(ids, 'bottom'), last >= S.jobs.length - 1), el('hr'),
    item('Remove' + many, () => S.jobs.filter(x => ids.includes(x.id)).forEach(remove)));
  document.body.append(m); const r = m.getBoundingClientRect();
  m.style.left = Math.min(ev.clientX, innerWidth - r.width - 6) + 'px'; m.style.top = Math.min(ev.clientY, innerHeight - r.height - 6) + 'px'; m.querySelector('button:not([disabled])')?.focus();
}
addEventListener('mousedown', (e) => { if (!e.target.closest('#qmenu')) closeMenu(); }); addEventListener('blur', closeMenu); addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); }, true);
// drag to reorder: drags inside the list never open the "drop files" overlay
// no redraw when a drag starts: it would cancel the drag
function qDragStart(j, ev) { if (!S.sel.has(j.id)) { S.sel = new Set([j.id]); S.lead = j.id; document.querySelectorAll('.qi.sel').forEach(x => x.classList.remove('sel')); j.el.classList.add('sel'); } S.qdrag = S.jobs.filter(x => S.sel.has(x.id)).map(x => x.id); ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('application/x-conform-queue', '1'); }
function qDragEnd() { S.qdrag = null; document.querySelectorAll('.qi.dropB,.qi.dropA').forEach(x => x.classList.remove('dropB', 'dropA')); }
function qDropAt(ev) { const t = ev.target.closest && ev.target.closest('.qi'); if (!t) return { el: null, at: S.jobs.length }; const j = S.jobs.find(x => x.el === t), r = t.getBoundingClientRect(), after = ev.clientY > r.top + r.height / 2; return { el: t, after, at: S.jobs.indexOf(j) + (after ? 1 : 0) }; }
$('qlist').addEventListener('dragover', (ev) => { if (!S.qdrag) return; ev.preventDefault(); ev.stopPropagation(); ev.dataTransfer.dropEffect = 'move'; document.querySelectorAll('.qi.dropB,.qi.dropA').forEach(x => x.classList.remove('dropB', 'dropA')); const d = qDropAt(ev); if (d.el) d.el.classList.add(d.after ? 'dropA' : 'dropB'); });
$('qlist').addEventListener('drop', (ev) => { if (!S.qdrag) return; ev.preventDefault(); ev.stopPropagation(); const { at } = qDropAt(ev), ids = S.qdrag, before = S.jobs.slice(0, at).filter(x => ids.includes(x.id)).length; qDragEnd(); moveJobs(ids, at - before); });
const runText = (j) => `${j.stage || 'Starting'} ${j.pct ? Math.floor(j.pct) + '%' : ''}${j.eta > 1 ? `, ${clock(j.eta)} left` : ''}`;
function pick(j, ev) {
  if (ev && ev.shiftKey && S.lead) { const a = S.jobs.findIndex(x => x.id === S.lead), b = S.jobs.indexOf(j); S.sel = new Set(S.jobs.slice(Math.min(a, b), Math.max(a, b) + 1).map(x => x.id)); }
  else if (ev && (ev.metaKey || ev.ctrlKey)) { S.sel.has(j.id) && S.sel.size > 1 ? S.sel.delete(j.id) : S.sel.add(j.id); S.lead = S.sel.has(j.id) ? j.id : [...S.sel][0]; }
  else { S.sel = new Set([j.id]); S.lead = j.id; }
  renderQueue(); renderJob(); renderPresets();
}
function inText(i) { const v = i.video; if (!v) { const a = i.audio[0]; return [`${a.channels} ch`, a.codec.toUpperCase().replace(/^PCM_S(\d+).*/, 'PCM $1-bit')]; } const std = /^(1920|1280|3840|4096|2048)$/.test(v.w) && v.h >= 720; return [`${std ? v.h : `${v.w}×${v.h}`}${v.interlaced ? 'i' : 'p'}${v.interlaced ? F.snapRate(v.rate.n * 2, v.rate.d).id : v.rate.id}`, v.label]; }

// ------------------------------------------------------------------ the selected job
function renderJob(light) {
  const j = job(); $('empty').hidden = !!S.jobs.length; $('job').hidden = !j; if (!j) return;
  const n = S.sel.size, i = j.info, p = j.plan;
  const it = i ? inText(i) : [j.state === 'reading' ? 'Reading…' : 'Can’t read', ''];
  $('inF').textContent = i && !i.video ? 'Audio' : it[0]; $('inM').textContent = i ? [i.video ? it[1] : it.join(' '), i.video && i.video.alpha && 'key', i.audio.length ? `${i.audio.length > 1 ? i.audio.length + ' audio tracks' : i.audio[0].channels + ' ch audio'}` : 'no audio', clock(i.duration)].filter(Boolean).join('   ') : '';
  $('outF').textContent = p ? p.format : '–'; $('outM').textContent = p ? [p.codec, p.container, p.audio].filter(Boolean).join('   ') : '';
  const notes = []; if (j.state === 'unreadable') notes.push([j.error, 1]); if (j.warn) notes.push([j.warn, 1]); if (p) { p.errors.forEach(x => notes.push([x, 1])); const x = xpIssue(j.s); if (x) notes.push([x, 1]); p.notes.forEach(x => notes.push([x, 0])); }
  for (const l of (j.state === 'done' && j.levels) || []) if (l.short != null) { notes.push([`The sound only reached ${l.short.toFixed(1)} LUFS, not the target, because the max level held it back. Lower the target or raise the max level in Match audio levels.`.replace(/-/g, '−'), 1]); break; }
  if (j.state !== 'done' && S.o.norm.on && j.info && j.info.audio.length && normClash(S.o.norm.loudness, S.o.norm.loudT, S.o.norm.maxPeak)) notes.push([clashText(normClash(S.o.norm.loudness, S.o.norm.loudT, S.o.norm.maxPeak)), 1]);
  if (hasBlack(j)) notes.push([blackText(j), 0, j.black.all || j.state === 'running' ? null : () => cutBlack(selected().filter(hasBlack)), n > 1 ? 'Remove from selected' : 'Remove']);
  else if (j.black && !j.black.all && j.cut) notes.push(['Black frames at the start and end are being left out.', 0, j.state === 'running' ? null : () => uncut(j), 'Keep them']);
  if (i && i.video && i.video.vfr) notes.push([`This recording has a variable frame rate (about ${i.video.rate.id}). It will be made constant.`, 0]);
  if (i && i.video && i.video.scanUnknown && j.s.srcScan === 'auto') notes.push(['This file doesn’t say whether it is interlaced, so it is being treated as progressive. If it is interlaced, set Source scan on the Picture tab.', 0]);
  if (n > 1) notes.unshift([`${n} files selected. Changes apply to all of them.`, 0]);
  $('notes').replaceChildren(...notes.map(([t, bad, act, label]) => el('div', { class: 'note' + (bad ? ' err' : '') }, el('span', {}, t), act && el('button', { class: 'link', onclick: act }, label))));
  $('settings').style.visibility = i ? '' : 'hidden';
  for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === S.tab));
  renderPane(); renderResult(j);
  if (document.activeElement !== $('inT')) $('inT').value = j.s.inT; if (document.activeElement !== $('outT')) $('outT').value = j.s.outT;
  if (i) { $('scrub').value = i.duration ? j.t / i.duration * 1000 : 0; $('tcnow').textContent = tc(j.t, i.video ? i.video.rate.v : 25); }
  trimBar(j); if (!light || S.shown !== j.id) showFrame(j);
}
function xpIssue(s) { if (S.engine && S.engine.ok && S.engine.missing.includes(s.vcodec)) return `The FFmpeg in this version of the app can’t make ${F.V[s.vcodec].name}. You can point the app at a fuller FFmpeg in Settings.`; if (s.vcodec !== 'xpvc' || !S.engine || S.engine.xp.encode) return null; return S.engine.platform === 'win32' ? 'Ross’s XPression Video Codec isn’t installed on this PC. Install XPression or its codec installer, or use “ProRes 4444 for XPression”.' : 'Native XPression AVI needs Ross’s codec, which is Windows only. On a Mac, use “ProRes 4444 for XPression”, which XPression imports.'; }
function renderResult(j) {
  const r = $('result'); r.hidden = !(j.state === 'done' || j.state === 'failed'); if (r.hidden) return;
  const ok = j.state === 'done'; r.className = 'result ' + (ok ? 'ok' : 'bad');
  r.replaceChildren(el('b', {}, ok ? `Finished in ${clock(j.seconds)}` : 'This one didn’t finish'), el('p', {}, ok ? j.files.map(f => f.split(/[\\/]/).pop()).join(', ') + ` (${bytes(j.bytes)})${levelText(j)}` : j.error),
    el('div', { class: 'acts' }, ok ? el('button', { class: 'link', onclick: () => window.tx.reveal(j.files[0]) }, S.engine && S.engine.platform === 'darwin' ? 'Show in Finder' : 'Show in folder') : el('button', { class: 'link', onclick: () => { j.state = 'ready'; j.error = null; renderAll(); } }, 'Put back in the queue'),
      !ok && el('button', { class: 'link', onclick: () => window.tx.copy([j.error, j.detail, ...(j.log || [])].join('\n\n')) }, 'Copy error report')), ...(!ok && j.detail ? [el('pre', {}, j.detail.trim())] : []));
}
const levelText = (j) => (j.levels || []).map((l, n) => `. ${j.levels.length > 1 ? `Track ${n + 1} audio` : 'Audio'} was ${l.from.toFixed(1)} LUFS, changed by ${l.gain >= 0 ? '+' : '−'}${Math.abs(l.gain).toFixed(1)} dB${l.limited ? ' with peaks held at the maximum' : ''}${l.short != null ? `. It only reached ${l.short.toFixed(1)} LUFS, because going louder would break your maximum level` : ''}`).join('');
let frameNo = 0, lastUrl = null;
async function showFrame(j) {
  const k = ++frameNo, img = $('frame'); S.shown = j.id; $('screen').classList.toggle('key', !!(j.info && j.info.video && j.info.video.alpha));
  const none = (t) => { img.hidden = true; $('noframe').textContent = t; };
  if (!j.info) return none(j.state === 'reading' ? 'Reading the file…' : ''); if (!j.info.video) return none('Audio only');
  const r = await window.tx.frame(j.info, j.t, 960); if (k !== frameNo) return;
  if (!r.ok) return none('No preview for this file'); const u = URL.createObjectURL(new Blob([r.ok], { type: 'image/png' })); img.onload = () => { if (lastUrl) URL.revokeObjectURL(lastUrl); lastUrl = u; }; img.src = u; img.hidden = false; $('noframe').textContent = '';
}
function secs(str, fps, d) { const t = String(str || '').trim(); if (!t) return d; const p = t.split(/[:;]/).map(Number); if (p.some(isNaN)) return d; return p.length === 4 ? ((p[0] * 3600 + p[1] * 60 + p[2]) * Math.round(fps) + p[3]) / fps : p.reduce((a, x) => a * 60 + x, 0); }
function trimBar(j) { if (!j.info || !j.info.duration) return; const D = j.info.duration, r = j.info.video ? j.info.video.rate.v : 25, a = Math.min(1, secs(j.s.inT, r, 0) / D), b = Math.min(1, secs(j.s.outT, r, D) / D); $('range').style.left = a * 100 + '%'; $('range').style.width = Math.max(0, b - a) * 100 + '%'; }

// ------------------------------------------------------------------ settings panes
const opt = (v, t, dis) => ({ v: String(v), t, dis });
let rowNo = 0;
function row(label, control, help) { const id = 'f' + (++rowNo); const c = control.matches && control.matches('input,select') ? control : null; if (c) c.id = id; return el('div', { class: 'row' }, c ? el('label', { htmlFor: id }, label) : el('span', { class: 'lb' }, label), control, help ? el('div', { class: 'hp' }, help) : null); }
function sel(key, opts, val, fn) { const e = el('select', { 'data-k': key, onchange: () => (fn || ((v) => change({ [key]: v })))(e.value) }, opts.map(o => el('option', { value: o.v, disabled: !!o.dis, selected: o.v === String(val) }, o.t))); return e; }
function seg(key, opts, val) { return el('div', { class: 'seg', role: 'group' }, opts.map(o => el('button', { type: 'button', disabled: !!o.dis, 'data-k': `${key}=${o.v}`, 'aria-pressed': String(o.v === String(val)), onclick: () => change({ [key]: o.v }) }, o.t))); }
function num(key, val, p = {}) { const e = el('input', { type: 'number', value: val, 'data-k': key, ...p, onchange: () => change({ [key]: +e.value }) }); return e; }
const HW = { videotoolbox: 'Apple hardware', nvenc: 'NVIDIA NVENC', qsv: 'Intel Quick Sync', amf: 'AMD AMF' };

function renderPane() {
  const j = job(); if (!j || !j.info) return; const pane = $('pane'), s = j.s, i = j.info, v = i.video, c = F.C[s.container], vc = F.V[s.vcodec], en = S.engine || { hw: [], missing: [], missingA: [] };
  const focus = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.k : null, top = pane.scrollTop; rowNo = 0; const k = [];
  if (S.tab === 'video') {
    k.push(row('Container', sel('container', Object.entries(F.C).map(([id, x]) => opt(id, x.name, !v && !x.audio && id !== 'mov' && id !== 'mp4')), s.container)));
    if (c.audio || !v) k.push(el('p', { class: 'hp', style: 'color:var(--dim)' }, 'This makes an audio file. See the Audio tab.'));
    else {
      k.push(row('Codec', sel('vcodec', c.v.map(id => opt(id, F.V[id].name, en.missing.includes(id))), s.vcodec)));
      if (vc.profiles.length > 1) k.push(row('Type', sel('vprofile', vc.profiles.map(p => opt(p[0], p[1])), s.vprofile)));
      if (s.vcodec !== 'copy' && s.vcodec !== 'none') {
        // scan first: it decides what the rates mean. Interlaced rates are named by their fields, as broadcasters do (50i = 25 frames)
        const isInt = s.scan === 'tff' || s.scan === 'bff', srcI = s.srcScan === 'auto' ? v.interlaced : s.srcScan !== 'progressive', half = { 48: '24', 50: '25', 59.94: '29.97', 60: '30' };
        const setScan = (to) => change((x) => {                      // going to progressive keeps all the movement: 50i becomes 50p, not 25p
          const iv = x.info && x.info.video; if (!iv) return {}; const xi = x.s.srcScan === 'auto' ? iv.interlaced : x.s.srcScan !== 'progressive', was = x.s.scan === 'tff' || x.s.scan === 'bff';
          if (to === 'progressive') { const base = x.s.fps === 'same' ? (xi ? iv.rate : null) : was ? F.parseRate(x.s.fps) : null, dbl = base && base.v < 31 && F.snapRate(base.n * 2, base.d).id; return { scan: to, ...(dbl ? { fps: dbl } : {}) }; }
          if (to === 'tff') return { scan: was ? x.s.scan : to, ...(half[x.s.fps] ? { fps: half[x.s.fps] } : {}) };
          return { scan: to, ...(was ? { fps: 'same' } : {}) };
        });
        const sb = (id, t, dis) => el('button', { type: 'button', disabled: dis, 'data-k': 'scan=' + id, 'aria-pressed': String(id === 'tff' ? isInt : s.scan === id), onclick: () => setScan(id) }, t);
        const pl = j.plan || {}, what = !pl.rate ? '' : pl.interlaced ? `Makes ${F.snapRate(F.parseRate(pl.rate).n * 2, F.parseRate(pl.rate).d).id}i: ${pl.rate} frames a second, each made of two fields. XPression and most programs list it as ${pl.rate}.` : `Makes ${pl.rate}p: ${pl.rate} full frames a second.`;
        k.push(row('Scan', el('div', { class: 'seg', role: 'group' }, sb('same', `Same (${srcI ? 'i' : 'p'})`), sb('progressive', 'Progressive (p)'), sb('tff', 'Interlaced (i)', !vc.interlace)), vc.interlace ? what : `${what} ${vc.name} is progressive only.`));
        if (isInt) k.push(row('Field order', seg('scan', [opt('tff', 'Top first (HD)'), opt('bff', 'Bottom first')], s.scan)));
        const shown = isInt ? half[s.fps] || s.fps : s.fps, cur = F.rateById(shown) ? shown : shown === 'same' ? 'same' : 'custom';
        const rb = (id, t, w) => el('button', { type: 'button', class: w ? 'wide' : '', 'data-k': 'fps=' + id, 'aria-pressed': String(cur === id), onclick: () => id === 'custom' ? askRate() : change({ fps: id }) }, t);
        const rates = isInt ? [['23.976', '47.95i'], ['24', '48i'], ['25', '50i'], ['29.97', '59.94i'], ['30', '60i']] : ['23.976', '24', '25', '29.97', '30', '48', '50', '59.94', '60', '100', '119.88', '120'].map(x => [x, x]);
        k.push(row('Frame rate', el('div', { class: 'rates' }, rb('same', 'Same', 0), ...rates.map(([a, b]) => rb(a, b)), rb('custom', cur === 'custom' ? s.fps + ' fps' : 'Custom', 1)), !isInt && srcI && s.scan === 'same' && s.fps === 'same' ? 'For 50p from this 50i source, choose Progressive.'.replace(/50/g, F.snapRate(v.rate.n * 2, v.rate.d).id) : null));
        k.push(row('Conversion', sel('fpsMethod', [opt('repeat', 'Repeat or drop frames'), opt('blend', 'Blend frames'), opt('motion', 'Motion compensated (slow)'), opt('conform', 'Change speed to fit')], s.fpsMethod), { repeat: 'Sharpest. Best for graphics and for doubling or halving a rate.', blend: 'Smoother movement, slightly soft.', motion: 'Builds new in-between frames. Smoothest, but check fast or complex shots.', conform: j.plan && j.plan.speed && j.plan.speed !== 1 ? `Every frame kept. Runs at ${(j.plan.speed * 100).toFixed(2)}% speed, with sound stretched to match at the same pitch.` : 'Every frame kept, played faster or slower. Sound stays at the same pitch.' }[s.fpsMethod]));
        if (vc.hw || vc.q !== 'none' || s.vcodec === 'xpvc' && en.xp && en.xp.configure) k.push(el('div', { class: 'sep' }));
        const encs = vc.hw ? en.hw.filter(h => vc.hw === true || (vc.hw.includes(h) && en.hwProres)) : [];
        if (vc.hw === true || encs.length) k.push(row('Encoder', sel('encoder', [opt('cpu', 'Processor (best quality)'), ...encs.map(h => opt(h, HW[h] + ' (fast)'))], s.encoder)));
        if (vc.q === 'crf') {
          k.push(row('Rate control', seg('rateMode', [opt('quality', 'Constant quality'), opt('bitrate', 'Bitrate')], s.rateMode)));
          if (s.rateMode === 'quality') { const o = el('output', {}, s.crf), r = el('input', { type: 'range', min: vc.crf[0] + 8, max: Math.min(vc.crf[2], 45), value: s.crf, 'data-k': 'crf', 'aria-label': 'Quality', oninput: () => { o.textContent = r.value; }, onchange: () => change({ crf: +r.value }) }); k.push(row('Quality', el('div', { class: 'sl' }, r, o), 'Lower numbers look better and make bigger files.')); }
        }
        if (vc.q === 'bitrate' || (vc.q === 'crf' && s.rateMode === 'bitrate')) k.push(row('Bitrate (Mb/s)', (() => { const e = el('input', { type: 'number', min: 0.1, max: 800, step: 0.5, value: s.kbps / 1000, 'data-k': 'kbps', onchange: () => change({ kbps: Math.max(100, Math.round(+e.value * 1000)) }) }); return e; })()));
        if (vc.speed && s.encoder === 'cpu') k.push(row('Speed', sel('speed', ['ultrafast', 'veryfast', 'fast', 'medium', 'slow', 'veryslow'].map(x => opt(x, { ultrafast: 'Ultra fast', veryfast: 'Very fast', fast: 'Fast', medium: 'Medium', slow: 'Slow', veryslow: 'Very slow' }[x])), s.speed), 'Slower makes smaller files at the same quality.'));
        if (s.vcodec === 'xpvc' && en.xp && en.xp.configure) k.push(row('Codec quality', el('div', {}, el('button', { class: 'btn sm', onclick: configureXp }, 'XPression codec settings')), 'Opens Ross’s own settings window.'));
      }
    }
  } else if (S.tab === 'picture') {
    if (!v || c.audio || ['copy', 'none'].includes(s.vcodec)) k.push(el('p', {}, 'There are no picture settings for this output.'));
    else {
      k.push(row('Size', sel('size', F.SIZES.map(z => opt(z.id, z.name)), s.size)));
      if (s.size === 'custom') k.push(row('Width × height', el('div', { class: 'two' }, num('w', s.w, { min: 16, max: 16384, step: 2, 'aria-label': 'Width' }), '×', num('h', s.h, { min: 16, max: 16384, step: 2, 'aria-label': 'Height' }))));
      k.push(row('If shapes differ', seg('fit', [opt('pad', 'Add bars'), opt('crop', 'Fill and crop'), opt('stretch', 'Stretch')], s.fit)));
      k.push(el('div', { class: 'sep' }));
      k.push(row('Colour', sel('color', [opt('keep', 'Keep SDR or HDR as it is'), opt('sdr', 'Convert HDR to SDR (Rec. 709)')], s.color), v.hdr ? 'This source is HDR.' : null));
      k.push(el('div', { class: 'sep' }));
      k.push(row('Source scan', sel('srcScan', [opt('auto', `Detected: ${v.interlaced ? 'interlaced ' + v.field.toUpperCase() : 'progressive'}`), opt('progressive', 'Treat as progressive'), opt('tff', 'Treat as interlaced TFF'), opt('bff', 'Treat as interlaced BFF')], s.srcScan), 'Override this if the file is labelled wrongly.'));
      k.push(row('Deinterlacer', sel('deint', [opt('bwdif', 'High quality (BWDIF)'), opt('yadif', 'Standard (Yadif)')], s.deint)));
    }
  } else if (S.tab === 'key') {
    const o = j.plan && j.plan.alpha, K = { straight: ['Straight key', 'Colours are at full strength. An ATEM key with Pre Multiplied Key on would show bright edges, so it needs premultiplying.'], premult: ['Already premultiplied', 'Colours are already darkened by the key, or are dark to begin with. Ready for an ATEM key with Pre Multiplied Key on.'], hard: ['Hard-edged key', 'No soft edges, so straight or premultiplied makes no difference.'], solid: ['Solid key', 'Nothing in this clip is transparent.'], unknown: ['Couldn’t be checked', ''] }[(j.key || {}).state];
    if (!v || c.audio) k.push(el('p', {}, 'There are no key settings for this output.'));
    else if (!v.alpha) k.push(el('p', {}, 'This source has no key (no transparency), so there is nothing to set here.'));
    else {
      k.push(row('This clip', el('div', { class: 'ks' }, K ? K[0] : v.undecodable ? 'XPression AVI, not checked' : 'Checking…'), K && K[1]));
      k.push(el('div', { class: 'keyset' }, el('button', { class: 'btn sm', onclick: () => applyPreset('hd-atem') }, 'Set up for HyperDeck to ATEM'), el('span', {}, 'ProRes 4444, premultiplied, empty first and last frames.')), el('div', { class: 'sep' }));
      k.push(row('Key', sel('alpha', [opt('auto', 'Keep it if the format can'), opt('pair', 'Make separate fill and key files'), opt('flat', 'Remove it, over black')], s.alpha), ['copy', 'none'].includes(s.vcodec) ? 'Copying the video leaves the key as it is.' : o === 'flat' && s.alpha !== 'flat' ? `${vc.name} can’t hold a key. Choose ProRes 4444 or another fill + key format.` : null));
      if (!['copy', 'none'].includes(s.vcodec) && o !== 'flat') {
        k.push(row('Fill', sel('fill', [opt('asis', 'Leave as it is'), opt('premult', 'Premultiply, unless it already is'), opt('force', 'Always premultiply')], s.fill), s.fill === 'asis' ? null : s.fill === 'force' && j.key && j.key.state === 'premult' ? 'This clip looks premultiplied already. Doing it twice darkens soft edges.' : s.fill === 'premult' && j.key && j.key.state === 'premult' ? 'This clip already is, so its fill will be left alone.' : 'The key itself doesn’t change. In the ATEM, turn Pre Multiplied Key on.'));
        const chk = (key, label) => { const b = el('input', { type: 'checkbox', checked: !!s[key], 'data-k': key, onchange: () => change({ [key]: b.checked }) }); return el('label', { class: 'chk' }, b, label); };
        const ends = j.key && [j.key.head && 'first', j.key.tail && 'last'].filter(Boolean);
        k.push(chk('edges', 'Add an empty frame at the start and end if they aren’t empty'), el('p', { class: 'hp' }, !ends ? 'Stops graphics showing when a HyperDeck is cued or holds its last frame.' : ends.length ? `There is something on the ${ends.join(' and ')} frame${ends.length > 1 ? 's' : ''}, which would show when a HyperDeck is cued or holds.` : 'The first and last frames are already empty.'));
        k.push(chk('stray', 'Remove stray colour where the key is fully transparent'), el('p', { class: 'hp' }, j.key && j.key.stray && !(s.fill !== 'asis' && j.key.state !== 'premult') ? 'This clip has some.' : 'Premultiplying does this anyway.'));
      }
    }
  } else if (S.tab === 'audio') {
    if (!i.audio.length) k.push(el('p', {}, 'This file has no audio.'));
    else {
      k.push(row('Codec', sel('acodec', c.a.map(id => opt(id, F.A[id].name, en.missingA.includes(id))), s.acodec)));
      const a = F.A[s.acodec];
      if (s.acodec !== 'none') {
        k.push(row('Tracks', sel('tracks', [opt('all', i.audio.length > 1 ? `All ${i.audio.length} tracks` : 'All tracks'), opt('first', 'First track only'), ...(i.audio.length > 1 ? i.audio.map(t => opt(t.n, `Track ${t.n + 1}: ${t.channels} ch ${t.codec}${t.lang ? ' ' + t.lang : ''}`)) : [])], s.tracks)));
        if (s.acodec !== 'copy') {
          if (a.kbps) k.push(row('Bitrate', sel('akbps', [opt(0, `Default (${a.kbps} kb/s)`), ...[96, 128, 160, 192, 256, 320, 384, 448, 512].map(b => opt(b, b + ' kb/s', s.acodec === 'mp3' && b > 320))], s.akbps, (x) => change({ akbps: +x }))));
          k.push(row('Sample rate', sel('arate', [opt(0, 'Same as source'), opt(44100, '44.1 kHz'), opt(48000, '48 kHz'), opt(96000, '96 kHz')], s.arate, (x) => change({ arate: +x }))));
          k.push(row('Channels', sel('channels', [opt('same', 'Same as source'), opt(1, 'Mono'), opt(2, 'Stereo'), opt(6, '5.1'), opt(8, '8 channels'), opt(16, '16 channels')], s.channels), 'Extra channels are added as silence.'));
          k.push(row('Layout', seg('split', [opt('same', 'One track'), opt('mono', 'Mono tracks', c.audio || s.vcodec === 'xpvc' || s.container === 'seq')], s.split), s.split === 'mono' ? 'Each channel gets its own track, as most broadcasters ask for.' : null));
          k.push(el('div', { class: 'sep' }));
          if (S.o.norm.on) k.push(row('Loudness', el('div', {}, el('button', { class: 'link', onclick: normBox }, 'Change it for all files')), `Match audio levels is on, so every file is set to ${normText()}.`));
          else {
            k.push(row('Loudness', sel('loudness', [opt('off', 'Leave as it is'), ...LOUD.map(([a, b]) => opt(a, b))], s.loudness), s.loudness !== 'off' ? 'Measured first, then corrected.' : null));
            if (s.loudness === 'custom') k.push(row('Target (LUFS)', num('loudT', s.loudT, { min: -60, max: -5, step: 0.5 })));
            const mp = el('input', { type: 'number', min: -20, max: 0, step: 0.5, value: s.maxPeak, placeholder: s.loudness === 'off' ? 'No limit' : s.loudness === '-24' ? '-2' : '-1', 'data-k': 'maxPeak', onchange: () => change({ maxPeak: mp.value === '' ? '' : Math.max(-20, Math.min(0, +mp.value)) }) });
            k.push(row('Max level (dB)', mp, 'Sound never goes above this (true peak, dBTP).'));
            k.push(row('Gain (dB)', num('gain', s.gain, { min: -60, max: 60, step: 0.5 })));
          }
        }
      }
    }
  } else if (S.tab === 'more') {
    k.push(row('Start timecode', sel('tc', [opt('source', i.timecode ? `From the source (${i.timecode})` : 'From the source (none found)'), opt('custom', 'Set my own'), opt('none', 'No timecode')], s.tc), c.tc ? 'Trimming and frame rate changes are worked out for you.' : 'This container doesn’t carry timecode.'));
    if (s.tc === 'custom') { const e = el('input', { value: s.tcStart, 'data-k': 'tcStart', spellcheck: false, onchange: () => { if (/^\d\d:\d\d:\d\d[:;]\d\d$/.test(e.value.trim())) change({ tcStart: e.value.trim() }); else e.value = s.tcStart; } }); k.push(row('Timecode', e)); }
    if (i.sequence) k.push(row('Sequence rate', sel('seq', F.RATES.map(r => opt(r.id, r.id + ' fps')), v.rate.id, async (r) => { j.info = await call(window.tx.probe, j.path, r); await replan(j); renderAll(); }), `${i.sequence.count} images. Stills don’t store a frame rate, so set it here.`));
    const d = [['File', i.source], ['Size', bytes(i.size)], ['Length', tc(i.duration, v ? v.rate.v : 25)]]; if (v) d.push(['Video', `${v.label}, ${v.w} × ${v.h}, ${v.rate.id} fps, ${v.interlaced ? 'interlaced ' + v.field.toUpperCase() : 'progressive'}, ${v.pix}`]); i.audio.forEach((a, n) => d.push([`Audio ${n + 1}`, `${a.codec}, ${a.channels} ch, ${a.rate / 1000} kHz`]));
    k.push(el('div', { class: 'sep' }), el('dl', { class: 'srcinfo' }, d.flatMap(([a, b]) => [el('dt', {}, a), el('dd', {}, b)])));
  } else {
    const t = j.log && j.state !== 'ready' ? j.log.join('\n\n') : j.plan ? j.plan.cmd : ''; k.push(el('pre', { class: 'cmd' }, t || 'Nothing to show yet.'), el('button', { class: 'link', onclick: () => window.tx.copy(t) }, 'Copy command'));
  }
  pane.replaceChildren(...k); pane.scrollTop = top;
  if (j.state === 'running') for (const e of pane.querySelectorAll('input,select,.seg button,.rates button')) e.disabled = true;
  if (focus) { const e = pane.querySelector(`[data-k="${CSS.escape(focus)}"]`); if (e) e.focus(); }
}
async function configureXp() { try { await call(window.tx.configureXp); } catch (e) { modal('XPression codec', e.message); } }
function askRate() { const e = el('input', { placeholder: 'For example 12.5 or 24000/1001', spellcheck: false }); modal('Custom frame rate', e, [['Use this rate', async () => { const r = F.parseRate(e.value); if (!r) { e.style.borderColor = 'var(--red)'; return false; } await change({ fps: F.rateById(r.id) ? r.id : e.value.trim() }); }]]); e.focus(); }

// ------------------------------------------------------------------ presets
function renderPresets() {
  const q = $('psearch').value.trim().toLowerCase(), j = job(), cur = j ? j.s.preset : S.o.lastPreset, en = S.engine || { missing: [], missingA: [] };
  const groups = new Map(); if (S.user.length) groups.set('Yours', S.user); for (const p of F.PRESETS) { if (!groups.has(p.group)) groups.set(p.group, []); groups.get(p.group).push(p); }
  const top = $('plist').scrollTop, out = [];
  for (const [g, list] of groups) {
    const hit = list.filter(p => !q || `${p.name} ${p.note} ${g}`.toLowerCase().includes(q)); if (!hit.length) continue; const shut = S.closed[g] && !q;
    out.push(el('button', { class: 'pg', 'aria-expanded': String(!shut), onclick: () => { S.closed[g] = !S.closed[g]; renderPresets(); } }, g, el('span', {}, shut ? '+' : '–')));
    if (!shut) for (const p of hit) { const off = en.missing.includes(p.s.vcodec) || xpIssue(F.normalise(p.s)); out.push(el('div', { class: 'prow' }, el('button', { class: 'pi' + (p.id === cur ? ' on' : '') + (off ? ' off' : ''), onclick: () => applyPreset(p.id) }, el('b', {}, p.name), p.note ? el('small', {}, p.note) : null), g === 'Yours' ? el('button', { class: 'x', 'aria-label': 'Delete ' + p.name, onclick: () => { S.user = S.user.filter(x => x !== p); persist(); renderPresets(); } }, '×') : null)); }
  }
  $('plist').replaceChildren(...(out.length ? out : [el('div', { class: 'qempty' }, 'No preset matches that.')])); $('plist').scrollTop = top;
}
function savePreset() { const j = job(); if (!j) return modal('Save a preset', 'Add a file and set it up first, then save those settings here.'); const e = el('input', { placeholder: 'Preset name' });
  modal('Save a preset', e, [['Save', () => { const n = e.value.trim(); if (!n) return false; const { preset, inT, outT, srcScan, ...s } = j.s; const id = 'u' + Date.now(); S.user = S.user.filter(p => p.name !== n); S.user.push({ id, name: n, note: j.plan ? `${j.plan.format} ${j.plan.codec}` : '', s }); j.s.preset = id; S.o.lastPreset = id; persist(); renderPresets(); }]]); e.focus(); }

// ------------------------------------------------------------------ running
const runnable = (j) => j.state === 'ready' && j.plan && !j.plan.errors.length && !xpIssue(j.s) && !(j.info.warning && j.s.vcodec !== 'none' && !F.C[j.s.container].audio);
function startAll() { if (S.running) { S.running = false; for (const j of S.jobs) { if (j.state === 'waiting') j.state = 'ready'; if (j.state === 'running') window.tx.cancel(j.id); } return renderAll(); }
  const l = S.jobs.filter(runnable); if (!l.length) return; l.forEach(j => { j.state = 'waiting'; }); S.running = true; S.batch = l.map(j => j.id); pump(); }
// Export all: one set of settings, every file in the queue. Each file keeps only what belongs to it: its in and out points and its source scan.
function exportAllBox() {
  if (S.running) return; const lead = job(), CUR = '*', en = S.engine || { missing: [] };
  const groups = new Map(); for (const p of allPresets()) { const g = p.group || 'Yours'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(p); }
  const pick = el('select', {}, lead && lead.info ? el('option', { value: CUR }, `Settings from ${lead.name}`) : null, [...groups].map(([g, l]) => el('optgroup', { label: g }, l.map(p => el('option', { value: p.id, disabled: !!(en.missing.includes(p.s.vcodec) || xpIssue(F.normalise(p.s))) }, p.name)))));
  if (pick.value !== CUR) pick.value = S.o.lastPreset;
  const where = el('select', { onchange: async () => { if (where.value === '+') await chooseDest(); else setDest(where.value); fill(); } });
  const fill = () => { const cur = S.o.destMode === 'dir' ? S.o.dest : ''; where.replaceChildren(...[['', 'Same folder as each source file'], ...[...new Set([cur, ...(S.o.destRecent || [])])].filter(Boolean).map(d => [d, d]), ['+', 'Choose a folder…']].map(([v, t]) => el('option', { value: v, selected: v === cur }, t))); };
  const blk = el('input', { type: 'checkbox', checked: S.o.autoBlack }), old = el('input', { type: 'checkbox', checked: true }), sum = el('div', { class: 'allsum', role: 'status' });
  // resolution for every file: from the settings chosen above, or one picked here
  const res = el('select', {}, el('option', { value: 'keep' }, 'From the settings above'), F.SIZES.map(z => el('option', { value: z.id }, z.name))), cw = el('input', { type: 'number', min: 16, max: 16384, step: 2, value: 1920, 'aria-label': 'Width' }), ch = el('input', { type: 'number', min: 16, max: 16384, step: 2, value: 1080, 'aria-label': 'Height' });
  const fit = el('select', {}, el('option', { value: 'pad' }, 'Add bars'), el('option', { value: 'crop' }, 'Fill and crop'), el('option', { value: 'stretch' }, 'Stretch')), custom = el('div', { class: 'two', hidden: true }, cw, '×', ch), fitRow = row('If shapes differ', fit); fitRow.hidden = true;
  if (S.o.allRes) { res.value = S.o.allRes.size; cw.value = S.o.allRes.w; ch.value = S.o.allRes.h; fit.value = S.o.allRes.fit; }
  const resShow = () => { custom.hidden = res.value !== 'custom'; fitRow.hidden = res.value === 'keep' || res.value === 'same'; };
  const nDone = S.jobs.filter(j => j.state === 'done').length; let no = 0, list = [];
  const work = async () => {                         // what each file would become, before anything is changed
    const k = ++no; $('mbox').querySelectorAll('[data-go]').forEach(b => { b.disabled = true; });
    const { inT, outT, srcScan, ...chosen } = pick.value === CUR ? lead.s : presetSettings(pick.value), out = [], skip = [];
    const w = Math.round(+cw.value / 2) * 2, h = Math.round(+ch.value / 2) * 2;
    if (res.value === 'custom' && !(w >= 16 && h >= 16 && w <= 16384 && h <= 16384)) { sum.replaceChildren(el('p', { class: 'bad' }, 'Enter a width and height between 16 and 16384.')); return; }
    const base = res.value === 'keep' ? chosen : { ...chosen, size: res.value, fit: fit.value, ...(res.value === 'custom' ? { w, h } : {}) };
    await pool(S.jobs.filter(j => old.checked || j.state !== 'done'), 6, async (j) => {
      if (!j.info) return skip.push([j, j.state === 'reading' ? 'Still loading' : j.error || 'Can’t be read']);
      const sound = !j.info.video && !F.C[base.container].audio, from = sound ? (F.C[j.s.container].audio ? j.s : presetSettings('wav24')) : base;       // a sound-only file can't become a video
      const s = F.normalise({ ...from, inT: j.s.inT, outT: j.s.outT, srcScan: j.s.srcScan }); s.preset = from.preset; let plan; try { plan = await call(window.tx.plan, j.info, eff(s)); } catch (e) { plan = { errors: [e.message] }; }
      if (runnable({ state: 'ready', plan, s, info: j.info })) out.push({ j, s, plan, sound }); else skip.push([j, plan.errors[0] || xpIssue(s) || j.info.warning || 'Can’t be exported with these settings']);
    });
    if (k !== no) return; list = out;
    const kinds = new Map(); for (const x of out) { const t = [x.plan.format, x.plan.codec, x.plan.container].filter(Boolean).join(' '); kinds.set(t, (kinds.get(t) || 0) + 1); }
    sum.replaceChildren(...[...kinds].map(([t, n]) => el('p', {}, el('b', {}, `${n} ${n === 1 ? 'file' : 'files'}`), ` to ${t}`)), ...skip.map(([j, why]) => el('p', { class: 'bad' }, `Skipped: ${j.name}. ${why}`)));
    const b = $('mbox').querySelector('[data-go="1"]'); if (b) { b.disabled = !out.length; b.textContent = out.length ? `Export ${out.length} ${out.length === 1 ? 'file' : 'files'}` : 'Nothing to export'; }
    const c = $('mbox').querySelector('[data-go="copy"]'); if (c) { c.disabled = !out.length; c.textContent = out.length ? `Copy to ${out.length} ${out.length === 1 ? 'file' : 'files'}` : 'Copy to files'; }
  };
  const keep = () => { if (pick.value !== CUR) S.o.lastPreset = pick.value; S.o.allRes = { size: res.value, w: +cw.value, h: +ch.value, fit: fit.value }; persist(); };
  const copy = async () => {                         // every file takes these settings, ready to check or change one by one, then Start
    if (S.running || !list.length) return false; keep(); for (const { j, s, plan } of list) Object.assign(j, { s, plan, state: j.state === 'done' ? 'done' : 'ready', cut: null }); renderAll(); window.tx.busy(null, `Settings copied to ${list.length} ${list.length === 1 ? 'file' : 'files'}`);
  };
  const run = async () => {
    if (S.running || !list.length) return; const l = list; keep();
    for (const { j, s, plan } of l) Object.assign(j, { s, plan, state: 'ready', result: null, error: null, cut: null });
    if (blk.checked) { await pool(l.filter(x => x.j.info.video && !x.j.blackChecked), 3, ({ j }) => findBlack(j)); await cutBlack(l.map(x => x.j).filter(hasBlack)); }
    const ids = l.map(x => x.j).filter(j => S.jobs.includes(j) && runnable(j)); if (!ids.length) return renderAll(); ids.forEach(j => { j.state = 'waiting'; }); S.running = true; S.batch = ids.map(j => j.id); pump();
  };
  fill(); resShow(); pick.onchange = old.onchange = fit.onchange = work; res.onchange = () => { resShow(); work(); }; cw.onchange = ch.onchange = work;
  modal('Export all', el('div', {}, row('Settings', pick, 'Used for every file. Files keep their own in and out points.'), row('Resolution', res, 'Every file is made this size.'), custom, fitRow, row('Export to', where), el('label', { class: 'chk' }, blk, 'Remove black frames at the start and end'), nDone ? el('label', { class: 'chk' }, old, `Include ${nDone} ${nDone === 1 ? 'file' : 'files'} already exported`) : null, sum), [['Copy to files', copy], ['Export', run]]);
  work();
}
function pump() {
  if (S.running) while (S.jobs.filter(j => j.state === 'running').length < S.o.parallel) { const j = S.jobs.find(j => j.state === 'waiting'); if (!j) break; runJob(j); }
  if (S.running && !S.jobs.some(j => ['running', 'waiting'].includes(j.state))) { S.running = false; const b = S.jobs.filter(j => S.batch.includes(j.id)), bad = b.filter(j => j.state === 'failed').length; window.tx.busy(null, bad ? `Finished, with ${bad} that failed` : `Finished ${b.length} ${b.length === 1 ? 'file' : 'files'}`); }
  renderAll(true);
}
async function runJob(j) {
  Object.assign(j, { state: 'running', pct: 0, eta: null, stage: 'Starting', error: null, log: null, detail: '' });
  try { const r = await call(window.tx.start, j.id, j.info, eff(j.s), { dest: S.o.destMode === 'dir' ? S.o.dest : '', template: S.o.template, overwrite: S.o.overwrite, xpTags: S.o.xpTags, presetName: presetName(j.s.preset) }); Object.assign(j, r, { state: 'done', pct: 100 }); }
  catch (e) { if (e.message === 'Cancelled') j.state = 'ready'; else Object.assign(j, { state: 'failed', error: e.message, detail: e.detail, log: e.log }); }
  pump();
}
window.tx.on('job:progress', (d) => { const j = S.jobs.find(x => x.id === d.id); if (!j || j.state !== 'running') return; Object.assign(j, { pct: d.pct, eta: d.eta, stage: d.stage, fps: d.fps }); if (j.el) { const s = j.el.querySelector('.st'), b = j.el.querySelector('.bar i'); if (s) s.textContent = runText(j); if (b) b.style.width = j.pct + '%'; } renderFoot(); });
function renderFoot() {
  const b = $('startBtn'), n = S.jobs.filter(runnable).length; b.textContent = S.running ? 'Stop' : 'Start'; b.classList.toggle('stop', S.running); b.disabled = !S.running && !n; $('allBtn').disabled = S.running || !S.jobs.some(j => j.info);
  const run = S.jobs.filter(j => j.state === 'running'); let t, f = 0;
  if (S.running) {
    // progress by length of material, not by file count: a 30-minute clip is most of the work next to a few stings
    const l = S.jobs.filter(j => (S.batch || []).includes(j.id)), len = (j) => Math.max(1, (j.plan && j.plan.outDur) || 1), fin = (j) => j.state === 'done' || j.state === 'failed';
    const all = l.reduce((a, j) => a + len(j), 0), got = l.reduce((a, j) => a + (fin(j) ? len(j) : len(j) * (j.pct || 0) / 100), 0); f = got / Math.max(1, all);
    const d = l.filter(fin).length, count = `${Math.min(l.length, d + 1)} of ${l.length}`, name = run.map(j => j.name).join(', ');
    // time left: the speed so far over the whole batch, smoothed so it doesn't jump about. Not shown until there is enough to go on.
    const now = Date.now(), E = S.eta || (S.eta = { t0: now, got0: got, left: null, at: 0 }), secs = (now - E.t0) / 1000, speed = (got - E.got0) / Math.max(secs, 0.001);
    if (secs > 10 && got - E.got0 > 0.5 && speed > 0 && now - E.at > 900) { const raw = (all - got) / speed; E.left = E.left == null ? raw : E.left + (raw - E.left) * 0.25; E.at = now; }
    // time left first, so a long clip name can't push it out of sight: "About 11:20 left – 2 of 11 – clip name"
    let left = 'Working out time left'; if (E.left != null && f < 1) { const sec = Math.max(1, E.left - (now - E.at) / 1000); left = `${sec < 60 ? 'Under a minute' : `About ${clock(sec < 600 ? Math.ceil(sec / 10) * 10 : Math.ceil(sec / 60) * 60)}`} left`; }
    t = [left, count, name].filter(Boolean).join('  –  '); $('ovText').title = run.map(j => `${j.name}: ${j.stage}${j.fps ? `, ${Math.round(j.fps)} fps` : ''}`).join('\n');
    window.tx.busy(f);
  }
  else { S.eta = null; $('ovText').title = ''; const d = S.jobs.filter(j => j.state === 'done').length; t = n ? `${n} ${n === 1 ? 'file' : 'files'} ready` : d ? 'All done' : S.jobs.length ? 'Nothing ready to start' : 'Add files to begin'; f = !n && d ? 1 : 0; }
  $('ovText').textContent = t; $('ovBar').style.width = f * 100 + '%';
  drawDest();
}
// ---- export location: next to each source file, or one folder for everything. The last few folders are kept in the list.
let destKey = '';
function drawDest(force) {
  const cur = S.o.destMode === 'dir' ? S.o.dest : '', list = S.o.destRecent || [], key = JSON.stringify([cur, list]); if (key === destKey && !force) return; destKey = key;
  $('destSel').replaceChildren(...[['', 'Same folder as each source file'], ...[...new Set([cur, ...list])].filter(Boolean).map(d => [d, d]), ['+', 'Choose a folder…']].map(([v, t]) => el('option', { value: v, selected: v === cur }, t)));
  $('destSel').title = cur || 'Each finished file is saved next to its source file';
}
function setDest(d) { S.o.destMode = d ? 'dir' : 'src'; S.o.dest = d; if (d) S.o.destRecent = [d, ...(S.o.destRecent || []).filter(x => x !== d)].slice(0, 6); persist(); drawDest(); }
async function chooseDest() { const d = await call(window.tx.folder, 'Choose where finished files are exported'); if (d) setDest(d); }
function renderAll(light) { blackUI(); renderQueue(); renderJob(light); renderPresets(); renderFoot(); }

// ------------------------------------------------------------------ dialogs
function modal(title, body, acts) { const m = $('modal'), close = () => { m.hidden = true; }; $('mbox').replaceChildren(el('h2', {}, title), typeof body === 'string' ? el('p', {}, body) : body, el('div', { class: 'mbtns' }, el('button', { class: 'btn', onclick: close }, acts ? 'Cancel' : 'Close'), ...(acts || []).map(([t, fn]) => el('button', { class: t === 'Turn off' || /^Copy/.test(t) ? 'btn' : 'btn red', 'data-go': t === 'Turn off' ? null : /^Copy/.test(t) ? 'copy' : 1, onclick: async () => { if (await fn() !== false) close(); } }, t)))); m.hidden = false; m.onclick = (e) => { if (e.target === m) close(); }; }
function settingsBox() {
  const en = S.engine || {}, st = el('p', {});
  const over = el('input', { type: 'checkbox', checked: S.o.overwrite, onchange: () => { S.o.overwrite = over.checked; persist(); } });
  const blk = el('input', { type: 'checkbox', checked: S.o.autoBlack, onchange: () => { S.o.autoBlack = blk.checked; persist(); if (blk.checked) cutBlack(S.jobs.filter(j => hasBlack(j) && j.state === 'ready')); } });
  const xpt = el('input', { type: 'checkbox', checked: S.o.xpTags, onchange: () => { S.o.xpTags = xpt.checked; persist(); } });
  const par = el('select', { onchange: () => { S.o.parallel = +par.value; persist(); pump(); } }, [1, 2, 3, 4].map(n => el('option', { value: n, selected: n === S.o.parallel }, n === 1 ? 'One at a time' : n + ' at once')));
  const up = el('button', { class: 'btn sm' }); st.id = 'updText'; up.id = 'updBtn'; up.onclick = () => S.upd.state === 'ready' ? installUpdate() : S.upd.state === 'manual' ? window.tx.openUrl(S.upd.url) : window.tx.checkUpdate();
  const au = el('input', { type: 'checkbox', checked: S.o.autoUpdate, onchange: () => { S.o.autoUpdate = au.checked; persist(); if (au.checked) window.tx.checkUpdate(); } });
  modal('Settings', el('div', {}, row('Run files', par), el('label', { class: 'chk' }, blk, 'Always remove black frames at the start and end'), el('label', { class: 'chk' }, over, 'Replace files that already exist (source files are never replaced)'), el('label', { class: 'chk' }, xpt, 'Tag file names as progressive or interlaced for XPression’s INcoder: {PG}, {UFF}, {LFF}'), el('div', { class: 'sep' }),
    row('FFmpeg', el('div', {}, en.ok ? `Version ${en.version}` : 'Not found'), en.path || ''), el('button', { class: 'link', onclick: async () => { S.engine = await call(window.tx.locate); engineUI(); settingsBox(); } }, 'Use a different FFmpeg'),
    row('XPression codec', el('div', {}, en.xp && en.xp.encode ? en.xp.name || 'Installed' : en.platform === 'win32' ? 'Not installed on this PC' : 'Windows only')), row('Graphics encoders', el('div', {}, (en.hw || []).map(h => HW[h]).join(', ') || 'None found')), el('div', { class: 'sep' }), row('Updates', el('div', {}, up)), st, el('label', { class: 'chk' }, au, 'Update automatically')));
  updateUI();
}
const normText = () => { const n = S.o.norm, t = n.loudness === 'custom' ? n.loudT : n.loudness; return n.loudness === 'peak' ? `peaks at ${n.maxPeak} dB`.replace('-', '−') : `${t} LUFS, max ${n.maxPeak} dB`.replace(/-/g, '−'); };
// Most sound needs its loudest peaks well above its average loudness: about 8 dB for speech, 10 or more for music and sport.
// A target closer to the maximum level than that can't be reached without squashing the sound flat.
const GAP = 8, normClash = (loud, t, m) => { const want = loud === 'custom' ? +t : ['peak', 'off'].includes(loud) ? null : +loud; return want != null && want > m - GAP ? { want, m, best: m - GAP } : null; };
const clashText = (c) => `${c.want} LUFS with nothing above ${c.m} dB can’t be reached with normal sound, which needs its peaks about ${GAP} dB above its loudness. Files will fall short of the target and sound squashed. To reach ${c.want} LUFS, set the max level to ${Math.min(0, c.want + GAP)} dB or higher${c.want + GAP > 0 ? ', or choose a quieter target' : ''}.`.replace(/-/g, '−');
function normUI() { const n = S.o.norm; $('normDot').classList.toggle('on', n.on); $('normText').textContent = n.on ? `All files: ${normText()}${normClash(n.loudness, n.loudT, n.maxPeak) ? '. Target too loud for the max level' : ''}` : 'Off'; }
function blackUI() { const l = S.jobs.filter(j => hasBlack(j) && !j.black.all && j.state === 'ready'); $('blackbar').hidden = !l.length; $('blackText').textContent = `In ${l.length} ${l.length === 1 ? 'file' : 'files'}`; $('blackAll').textContent = l.length > 1 ? 'Remove from all' : 'Remove'; $('blackAll').onclick = () => cutBlack(l); }
function smallUI() { $('smallBtn').setAttribute('aria-checked', String(S.o.small)); $('smallDot').classList.toggle('on', S.o.small); $('smallText').textContent = S.o.small ? 'On: drops wasted space' : 'Off'; $('smallBtn').title = 'ProRes 4444 becomes 422 HQ when the source has no key or extra colour to keep. PNG and TIFF pictures are packed tighter (slower, identical pictures). Other formats are left alone.'; }
async function setSmall() { S.o.small = !S.o.small; persist(); smallUI(); await Promise.all(S.jobs.filter(j => j.state !== 'running').map(replan)); renderAll(true); }
function normBox() {
  const n = S.o.norm, how = el('select', {}, LOUD.map(([v, t]) => el('option', { value: v, selected: v === n.loudness }, t)));
  const tgt = el('input', { type: 'number', min: -60, max: -5, step: 0.5, value: n.loudT }), max = el('input', { type: 'number', min: -20, max: 0, step: 0.5, value: n.maxPeak });
  const warn = el('p', { class: 'bad', role: 'status' }), tr = row('Target (LUFS)', tgt, 'Closer to zero is louder.'); const show = () => { tr.hidden = how.value !== 'custom'; const c = normClash(how.value, tgt.value, +max.value); warn.hidden = !c; if (c) warn.textContent = clashText(c); }; how.onchange = tgt.oninput = max.oninput = show; show();
  const set = async (on) => { if (on) { const t = +tgt.value, m = +max.value; if (how.value === 'custom' && !(t >= -60 && t <= -5)) { tgt.style.borderColor = 'var(--red)'; return false; } if (max.value === '' || !(m >= -20 && m <= 0)) { max.style.borderColor = 'var(--red)'; return false; } S.o.norm = { on: true, loudness: how.value, loudT: t || -18, maxPeak: m }; } else S.o.norm = { ...n, on: false };
    persist(); normUI(); await Promise.all(S.jobs.filter(j => j.state !== 'running').map(replan)); renderAll(true); };
  modal('Match audio levels', el('div', {}, el('p', {}, 'Every file in the queue comes out at the same loudness, including files you add later and anything from a watch folder.'), row('Level', how), tr, row('Max level (dB)', max, 'From −20 to 0. Sound never goes above this (true peak, dBTP).'), warn), [...(n.on ? [['Turn off', () => set(false)]] : []), [n.on ? 'Update' : 'Match all files', () => set(true)]]);
}
async function installUpdate() { try { await call(window.tx.installUpdate); } catch (e) { $('toast').hidden = true; modal('Update', e.message); } }
function updateUI() {
  const u = S.upd, t = { idle: 'Not checked yet.', checking: 'Checking…', latest: 'You have the latest version.', downloading: `Downloading version ${u.version}, ${u.pct || 0}%`, ready: `Version ${u.version} is ready. ${S.o.autoUpdate ? 'It installs when you close the app, or you can restart now.' : 'Restart to install it.'}`, manual: `Version ${u.version} is available. ${u.why}`, error: u.error }[u.state];
  if ($('updText')) { $('updText').textContent = t; $('updBtn').textContent = u.state === 'ready' ? 'Restart and update' : u.state === 'manual' ? 'Open download page' : 'Check for updates'; $('updBtn').disabled = ['checking', 'downloading'].includes(u.state); }
  const show = ['ready', 'manual'].includes(u.state) && S.hideUpd !== u.version; $('toast').hidden = !show; if (!show) return;
  $('toast').replaceChildren(el('b', {}, `Version ${u.version} is ${u.state === 'ready' ? 'ready' : 'available'}`), el('p', {}, u.state === 'ready' ? (S.o.autoUpdate ? 'It will install when you close the app.' : 'Restart to install it.') : u.why),
    el('div', {}, el('button', { class: 'btn sm red', onclick: () => u.state === 'ready' ? installUpdate() : window.tx.openUrl(u.url) }, u.state === 'ready' ? 'Restart now' : 'Open download page'), el('button', { class: 'btn sm', onclick: () => { S.hideUpd = u.version; updateUI(); } }, 'Later')));
}
window.tx.on('upd:state', (u) => { S.upd = u; updateUI(); });
async function watchBox() {
  let dir = S.o.watchDir; const path = el('button', { class: 'path', onclick: async () => { const d = await call(window.tx.folder, 'Choose a folder to watch'); if (d) { dir = d; path.textContent = '\u200e' + d; } } }, '\u200e' + (dir || 'Choose a folder'));
  const ps = el('select', {}, allPresets().map(p => el('option', { value: p.id, selected: p.id === (S.o.watchPreset || S.o.lastPreset) }, `${p.group || 'Yours'}: ${p.name}`)));
  const auto = el('input', { type: 'checkbox', checked: S.o.watchAuto });
  modal('Watch folder', el('div', {}, el('p', {}, 'New files that land in this folder are added once they finish copying. Files already there are left alone.'), row('Folder', path), row('Preset', ps), el('label', { class: 'chk' }, auto, 'Start transcoding straight away')), [['Start watching', async () => { if (!dir) return false; Object.assign(S.o, { watchDir: dir, watchPreset: ps.value, watchAuto: auto.checked }); persist(); try { await call(window.tx.watch, dir); } catch { return false; } $('watchbar').hidden = false; $('watchDir').textContent = dir; $('watchDir').title = dir; }]]);
}
window.tx.on('watch:file', async (f) => { const l = await addPaths([f], { preset: S.o.watchPreset }); if (!S.o.watchAuto) return; for (const j of l) if (runnable(j)) { j.state = 'waiting'; S.batch = S.running ? [...S.batch, j.id] : [j.id]; } if (l.length) { S.running = true; pump(); } });

// ------------------------------------------------------------------ wiring
function engineUI() {
  const e = S.engine; $('xp').hidden = !e || !e.ok && false; if (!e) return;
  if (!e.ok) { $('xpText').textContent = 'FFmpeg not found'; $('xp').hidden = false; modal('FFmpeg is missing', 'This copy of the app was built without FFmpeg. Install it (on a Mac: brew install ffmpeg), or choose the folder that holds ffmpeg and ffprobe in Settings.'); return; }
  const on = e.xp.encode; $('xp').hidden = e.platform !== 'win32' && !on; $('xp').querySelector('.dot').classList.toggle('on', on); $('xpText').textContent = on ? 'XPression codec ready' : 'XPression codec not installed'; $('xpCfg').hidden = !(on && e.xp.configure);
}
const addFiles = async () => { const l = await call(window.tx.pick); if (l.length) addPaths(l); };
$('addBtn').onclick = $('addBtn2').onclick = addFiles; $('setBtn').onclick = settingsBox; $('watchBtn').onclick = watchBox; $('normBtn').onclick = normBox; $('smallBtn').onclick = setSmall; $('xpCfg').onclick = configureXp; $('startBtn').onclick = startAll; $('allBtn').onclick = exportAllBox; $('savePreset').onclick = savePreset;
$('watchStop').onclick = () => { window.tx.watch(null); $('watchbar').hidden = true; };
$('clearBtn').onclick = () => { S.jobs = S.jobs.filter(j => j.state !== 'done'); S.sel = new Set([...S.sel].filter(id => S.jobs.some(j => j.id === id))); if (!S.sel.size && S.jobs[0]) S.sel.add(S.jobs[0].id); S.lead = [...S.sel][0] || null; renderAll(); };
$('psearch').oninput = renderPresets;
document.querySelector('.tabs').onclick = (e) => { const t = e.target.dataset.tab; if (t) { S.tab = t; renderJob(true); $('pane').scrollTop = 0; } };
let scrubT; $('scrub').oninput = () => { const j = job(); if (!j || !j.info) return; const r = j.info.video ? j.info.video.rate.v : 25; j.t = Math.round($('scrub').value / 1000 * j.info.duration * r) / r; $('tcnow').textContent = tc(j.t, r); clearTimeout(scrubT); scrubT = setTimeout(() => showFrame(j), 120); };
const mark = (k) => { const j = job(); if (j && j.info) change({ [k]: tc(j.t, j.info.video ? j.info.video.rate.v : 25) }, true); };
$('setIn').onclick = () => mark('inT'); $('setOut').onclick = () => mark('outT'); $('clrTrim').onclick = () => change({ inT: '', outT: '' }, true);
for (const k of ['inT', 'outT']) $(k).onchange = (e) => change({ [k]: e.target.value.trim() }, true);
$('destSel').onchange = (e) => { const v = e.target.value; if (v === '+') { drawDest(true); chooseDest(); } else setDest(v); };
$('destBtn').onclick = () => chooseDest();
$('template').onchange = (e) => { S.o.template = e.target.value.trim() || '{name}_{format}_{codec}'; e.target.value = S.o.template; persist(); };
let depth = 0; addEventListener('dragenter', (e) => { e.preventDefault(); if (S.qdrag) return; depth++; $('dragover').hidden = false; }); addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; $('dragover').hidden = true; } }); addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => { e.preventDefault(); if (S.qdrag) return qDragEnd(); depth = 0; $('dragover').hidden = true; const l = [...e.dataTransfer.files].map(f => window.tx.pathFor(f)).filter(Boolean); if (l.length) addPaths(l); });
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $('modal').hidden = true; if (!$('modal').hidden) { if (e.key === 'Enter') { const g = $('mbox').querySelector('[data-go]'); if (g && e.target.tagName === 'INPUT') g.click(); } return; }
  if ((e.metaKey || e.ctrlKey) && e.key === 'o') { e.preventDefault(); addFiles(); } if (/INPUT|SELECT/.test(e.target.tagName) && e.target.type !== 'range') return;
  if (e.key === 'i') mark('inT'); if (e.key === 'o' && !e.metaKey && !e.ctrlKey) mark('outT'); if ((e.metaKey || e.ctrlKey) && e.key === 'a') { e.preventDefault(); S.sel = new Set(S.jobs.map(j => j.id)); renderAll(true); }
  if (e.target.id === 'qlist' && e.altKey && /^Arrow(Up|Down)$/.test(e.key)) { e.preventDefault(); return moveJobs(selected().map(j => j.id), e.key === 'ArrowUp' ? 'up' : 'down'); }
  if (e.target.id === 'qlist') { if (e.key === 'Delete' || e.key === 'Backspace') selected().forEach(remove); const n = S.jobs.findIndex(j => j.id === S.lead) + (e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0); if (/^Arrow(Up|Down)$/.test(e.key) && S.jobs[n]) { e.preventDefault(); pick(S.jobs[n]); } }
});
(async () => {
  const st = await call(window.tx.load); Object.assign(S.o, st.ui || {}); S.user = st.presets || []; if (!allPresets().some(p => p.id === S.o.lastPreset)) S.o.lastPreset = 'xp-4444';
  normUI(); smallUI(); $('template').value = S.o.template; $('ver').textContent = 'v' + await call(window.tx.version); renderAll();
  S.upd = await call(window.tx.updateState); updateUI();
  S.engine = await call(window.tx.status); engineUI(); renderAll(true);
})();
window.__S = S; window.__add = addPaths;
