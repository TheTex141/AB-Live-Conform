// Is the picture the right way up, the right way round, and are the fields in the right order, in every video format?
// The source has a white bar along the top-left, and a box that moves 20 pixels every 1/50 s.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const F = require('../src/formats'), Cmd = require('../src/command'), { Engine } = require('../src/engine');
const only = process.argv[2];
(async () => {
  const E = new Engine(), st = await E.init(), T = fs.mkdtempSync(path.join(os.tmpdir(), 'pic-')), src = path.join(T, 's.mov'); let bad = 0, n = 0;
  execFileSync(E.bin.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=black:s=1920x1080:r=50:d=0.4', '-f', 'lavfi', '-i', 'color=white:s=100x400:r=50:d=0.4', '-filter_complex', '[0]drawbox=0:0:1200:100:white:fill[a];[a][1]overlay=x=20*n:y=500,format=yuv422p10le', '-c:v', 'prores_ks', '-profile:v', '3', src]);
  const info = await E.probe(src), raw = (f, vf, h) => execFileSync(E.bin.ffmpeg, ['-v', 'error', '-i', f, '-map', '0:v', '-vf', `${vf}scale=1920:${h}:flags=neighbor,format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'ignore'] });
  const left = (b, at) => { for (let x = 0; x < 1920; x++) if (b[at + x] > 120) return x; return -1; };
  for (const [c, C] of Object.entries(F.C)) for (const v of C.v) for (const p of F.V[v].profiles) for (const scan of F.V[v].interlace ? ['progressive', 'tff', 'bff'] : ['progressive']) {
    if (C.audio || ['copy', 'none', 'xpvc'].includes(v) || st.missing.includes(v) || (scan === 'bff' && /^(xdcam|avci|dv)$/.test(v)) || v === 'dv' || (only && !`${c}/${v}/${p[0]}`.includes(only))) continue;
    const s = F.normalise({ container: c, vcodec: v, vprofile: p[0], scan, acodec: 'none', fps: scan === 'progressive' && v !== 'xdcam' && v !== 'avci' ? '50' : '25' }), pl = Cmd.plan(info, s); n++; const name = `${c}/${v}/${p[0]} ${scan}`, e = [];
    if (pl.errors.length) { n--; continue; }
    try {
      const r = await E.start(info, s, path.join(T, 'o'), () => { }).promise, o = r.files[0]; let f = o; if (fs.statSync(o).isDirectory()) f = path.join(o, fs.readdirSync(o)[3]);
      const b = raw(f, '', 1080), W = 1920, px = (x, y) => b[y * W + x] > 120;
      if (!px(300, 40)) e.push(px(300, 1040) ? 'upside down' : px(1700, 40) ? 'mirrored' : 'bar missing'); if (px(1700, 40) || px(300, 1040)) e.push('picture wrong');
      if (pl.video.interlaced && !pl.video.psf) {
        const q = raw(f, `setfield=${pl.video.field},separatefields,`, 540), pos = []; for (let k = 0; k < q.length / (W * 540); k++) pos.push(left(q, (k * 540 + 350) * W));
        if (pos.length < 10 || !pos.every((x, k) => !k || Math.abs(x - pos[k - 1] - 20) <= 4)) e.push('fields out of order: ' + pos.slice(0, 6).join(' '));
      }
      fs.rmSync(o, { recursive: true, force: true });
    } catch (x) { e.push(x.message.split('\n')[0]); }
    if (e.length) { bad++; console.log('WRONG', name, e.join('; ')); }
  }
  fs.rmSync(T, { recursive: true, force: true }); console.log(bad ? `${bad} of ${n} wrong` : `picture direction and fields correct in all ${n}`); process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
