// Real transcodes: every preset from several kinds of source, plus frame-rate/scan conversions, checked with ffprobe.
//   node test/matrix.js           (needs FFmpeg on PATH; XPression tests also need ABLIVE_BRIDGE_WRAP + the test codec)
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const F = require('../src/formats'), Cmd = require('../src/command'), { Engine } = require('../src/engine');
const T = process.env.OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'abt-')); fs.mkdirSync(T, { recursive: true });
let FF = 'ffmpeg', FP = 'ffprobe'; const ff = (...a) => execFileSync(FF, ['-v', 'error', '-y', ...a]);
const src = (n) => path.join(T, n);
const only = process.argv[2];
(async () => {
  const E = new Engine(); const st = await E.init(); if (!st.ok) throw new Error('FFmpeg not found'); FF = E.bin.ffmpeg; FP = E.bin.ffprobe; console.log('ffmpeg', st.version, '· missing:', st.missing.join(' ') || 'none', '· XPVC:', st.xp.encode);
  if (!fs.existsSync(src('p25a.mov'))) {
    const av = (r, s, d = 0.64) => ['-f', 'lavfi', '-i', `testsrc2=s=${s}:r=${r}:d=${d}`, '-f', 'lavfi', '-i', `sine=1000:r=48000:d=${d}`];
    ff(...av(25, '1920x1080'), '-vf', "format=rgba,split[a][b];[b]format=gray,geq='255*X/W'[k];[a][k]alphamerge", '-c:v', 'prores_ks', '-profile:v', '4', '-pix_fmt', 'yuva444p10le', '-c:a', 'pcm_s24le', '-ac', '2', '-timecode', '10:00:00:00', src('p25a.mov'));
    ff(...av('24000/1001', '1920x1080'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', src('p23.mp4'));
    ff(...av(50, '1920x1080'), '-vf', 'format=yuv422p,tinterlace=interleave_top,setfield=tff', '-c:v', 'mpeg2video', '-b:v', '50M', '-flags', '+ildct+ilme', '-top', '1', '-c:a', 'pcm_s16le', '-ac', '2', src('i50.mxf'));
    ff(...av('60000/1001', '1280x720'), '-c:v', 'prores_ks', '-c:a', 'pcm_s16le', '-ac', '6', src('p59.mov'));
    ff(...av(30, '1080x1920'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src('vert30.mp4'));
    ff(...av(48000 ? 25 : 0, '640x360'), '-vn', src('tone.wav'));
  }
  const infos = {}; for (const f of ['p25a.mov', 'p23.mp4', 'i50.mxf', 'p59.mov', 'vert30.mp4', 'tone.wav']) infos[f] = await E.probe(src(f));
  const cases = [];
  for (const p of F.PRESETS) for (const f of Object.keys(infos)) if (f !== 'tone.wav' || F.C[p.s.container].audio) cases.push([`${p.id} < ${f}`, f, F.preset(p.id)]);
  const base = F.preset('hd-422');
  for (const r of F.RATES.map(r => r.id)) cases.push([`rate ${r} < p25a`, 'p25a.mov', { ...base, fps: r }]);
  for (const m of ['repeat', 'blend', 'conform', 'motion']) for (const [r, sc] of [['25', 'tff'], ['29.97', 'tff'], ['50', 'progressive'], ['59.94', 'progressive'], ['25', 'bff']]) for (const f of ['p23.mp4', 'i50.mxf']) cases.push([`${m} ${r} ${sc} < ${f}`, f, { ...base, vprofile: 'lt', fps: r, scan: sc, fpsMethod: m, ...(m === 'motion' ? { size: '1280x720' } : {}) }]);
  for (const m of ['blend', 'motion']) cases.push([`${m} 50 keep key`, 'p25a.mov', { ...base, vprofile: '4444', size: '1280x720', fps: '50', fpsMethod: m }]);
  for (const z of F.SIZES.filter(z => z.w)) for (const fit of ['pad', 'crop', 'stretch']) cases.push([`size ${z.id} ${fit}`, 'p59.mov', { ...base, vprofile: 'proxy', size: z.id, fit }]);
  for (const [c, C] of Object.entries(F.C)) for (const v of C.v) for (const p of F.V[v].profiles) if (v !== 'copy' && !(v === 'none' && !C.audio)) cases.push([`combo ${c}/${v}/${p[0]}`, 'p25a.mov', F.normalise({ container: c, vcodec: v, vprofile: p[0], size: '1280x720', fps: v === 'dv' || v === 'xdcam' || v === 'avci' ? '50' : 'same' })]);
  for (const [c, C] of Object.entries(F.C)) for (const a of C.a) if (a !== 'none' && a !== 'copy') cases.push([`audio ${c}/${a}`, 'p59.mov', F.normalise({ container: c, acodec: a, vcodec: C.v[0], size: '1280x720' })]);
  cases.push(['trim', 'p25a.mov', { ...base, inT: '0.2', outT: '0.4' }], ['copy', 'p23.mp4', F.normalise({ container: 'mov', vcodec: 'copy', acodec: 'copy' })], ['16 channels', 'p25a.mov', { ...base, channels: '16' }], ['uyvy 1080i50', 'p59.mov', { ...base, vcodec: 'uncompressed', vprofile: 'uyvy', size: '1920x1080', fps: '25', scan: 'tff' }]);
  cases.push(['i to p 50 < i50', 'i50.mxf', { ...F.preset('xp-4444'), fps: '50' }], ['p to i 50 < p59', 'p59.mov', { ...F.preset('xp-4444'), fps: '25', scan: 'tff', size: '1920x1080' }]);
  let ok = 0, bad = 0, skip = 0; const SMOKE = ['xp-4444 < p25a', 'hd-hq < p23', 'hd-4444 < p25a', 'hd-fk < p25a', 'hd-mxf < i50', 'xdcam-i50 < p23', 'avci100 < p23', 'atem-tga < p25a', 'png-key < p25a', 'png-rgb < i50', 'i to p', 'p to i', 'combo mxf', 'web1080 < i50', 'hevc < p23', 'av1 < p23', 'wavr128 < tone', 'wavr128 < p59', 'blend 50 progressive < p23', 'conform 25 tff < p23'];
  const todo = cases.filter(c => !only || (only === 'smoke' ? SMOKE.some(x => c[0].startsWith(x)) : only.split('|').some(x => c[0].includes(x))));
  const one = async ([name, f, s], idx) => {
    const info = infos[f], p = Cmd.plan(info, s);
    if (st.missing.includes(s.vcodec) || st.missingA.includes(s.acodec) || (s.vcodec === 'xpvc' && !st.xp.encode)) { skip++; return; }
    if (p.errors.length) { console.log('PLAN ', name, p.errors[0]); bad++; return; }
    const out = path.join(T, 'o' + idx); let r;
    try { r = await E.start(info, s, out, () => { }).promise; } catch (e) { bad++; console.log('FAIL ', name, '→', e.message, '\n      ', String(e.detail || '').trim().split('\n').slice(0, 4).join('\n       '), '\n      ', (e.log || []).slice(-1)[0]); return; }
    const errs = [];
    for (const file of r.files) {
      const t = fs.statSync(file).isDirectory() ? (() => { const l = fs.readdirSync(file).filter(x => !/wav$/.test(x)); const want = Math.round(p.outDur * p.video.rate.v); if (Math.abs(l.length - want) > 1) errs.push(`${l.length} images, wanted ${want}`); return path.join(file, l[0]); })() : file;
      const j = JSON.parse(execFileSync(FP, ['-v', 'quiet', '-print_format', 'json', '-show_streams', '-show_format', t])); const v = j.streams.find(x => x.codec_type === 'video'), au = j.streams.filter(x => x.codec_type === 'audio');
      if (p.video && !p.video.copy) {
        const o = p.video; if (!v) { errs.push('no video'); continue; }
        if (v.width !== o.w || v.height !== o.h) errs.push(`size ${v.width}x${v.height} wanted ${o.w}x${o.h}`);
        if (p.s.container !== 'seq') {
          const [n, d] = v.r_frame_rate.split('/'); let fps = n / d; if (Math.abs(fps - 2 * o.rate.v) < 0.1 && o.interlaced) fps /= 2; if (Math.abs(fps - o.rate.v) > 0.02 && p.s.container !== 'gif') errs.push(`rate ${v.r_frame_rate} wanted ${o.rate.id}`);
          const cnt = +execFileSync(FP, ['-v', 'quiet', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', t]).toString().split('\n')[0].replace(/,.*/, '');
          if (Math.abs(cnt - p.outDur * o.rate.v) > 2.01) errs.push(`${cnt} frames, wanted ${(p.outDur * o.rate.v).toFixed(1)}`);
          if (['mov', 'mxf'].includes(p.s.container) && s.vcodec !== 'uncompressed') {  const i = !/progressive|unknown/.test(v.field_order || 'unknown'); if (i !== !!o.interlaced && !(v.field_order === undefined)) errs.push(`field ${v.field_order} wanted ${o.field}`); }
        }
        if (o.alpha === 'keep' && !/a|XPVC/.test(v.pix_fmt || 'a') && !(v.tags && (v.tags.alpha_mode || v.tags.ALPHA_MODE))) errs.push(`lost key (${v.pix_fmt})`);
      }
      const keyFile = /_KEY\./.test(file); const wantA = p.s.container === 'seq' || keyFile ? 0 : p.s.split === 'mono' ? p.audio.reduce((a, t) => a + t.ch, 0) : p.audio.length;
      if (au.length !== wantA) errs.push(`${au.length} audio tracks, wanted ${wantA}`); else if (wantA && p.s.split !== 'mono' && !p.copyAudio && au[0].channels !== p.audio[0].ch) errs.push(`${au[0].channels} ch, wanted ${p.audio[0].ch}`);
      if (wantA && au.length && +au[0].duration && Math.abs(+au[0].duration - p.outDur) > 0.12) errs.push(`audio ${au[0].duration}s, wanted ${p.outDur.toFixed(3)}`);
    }
    if (errs.length) { bad++; console.log('WRONG', name, '→', errs.join('; ')); } else ok++;
    if (!process.env.KEEP) for (const f of r.files) fs.rmSync(f, { recursive: true, force: true });
  };
  let i = 0; await Promise.all([0, 1].map(async () => { while (i < todo.length) { const k = i++; await one(todo[k], k); } }));
  console.log(`\n${ok} passed, ${bad} failed, ${skip} skipped of ${todo.length}`); process.exit(bad ? 1 : 0);
})();
