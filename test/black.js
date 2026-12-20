// Black at the start and end: is it counted to the exact frame, and does trimming leave exactly the real pictures?
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const F = require('../src/formats'), { Engine } = require('../src/engine');
(async () => {
  const E = new Engine(); await E.init(); const T = fs.mkdtempSync(path.join(os.tmpdir(), 'blk-')), ff = (...a) => execFileSync(E.bin.ffmpeg, ['-v', 'error', '-y', ...a]); let bad = 0;
  const tc = (n, v) => { const r = Math.round(v), s = Math.floor(n / r), z = (x) => String(x).padStart(2, '0'); return `${z(Math.floor(s / 3600))}:${z(Math.floor(s / 60) % 60)}:${z(s % 60)}:${z(n % r)}`; };
  const make = (n, rate, a, b, c, enc, { vf = 'null', sound = 'anullsrc=r=48000', pix = 'yuv420p', src = 'testsrc2' } = {}) => {        // a black frames, b pictures, c black
    const N = a + b + c, dark = a || c ? `,drawbox=0:0:iw:ih:black:fill:enable='lt(n,${a})+gte(n,${a + b})'` : '';
    const f = path.join(T, n); ff('-f', 'lavfi', '-i', `${src}=s=640x360:r=${rate}`, '-f', 'lavfi', '-i', sound, '-vf', `trim=end_frame=${N}${dark},${vf},format=${pix}`, '-shortest', '-frames:v', String(N), ...enc, '-c:a', /mp4$/.test(n) ? 'aac' : 'pcm_s16le', f); return f;
  };
  const X = ['-c:v', 'libx264', '-g', '50', '-bf', '3'], P = ['-c:v', 'prores_ks'];
  const cases = [['h264 25', make('a.mp4', 25, 12, 60, 30, X), 12, 30], ['none', make('b.mp4', 25, 0, 60, 0, X), 0, 0], ['one frame each', make('c.mov', 50, 1, 60, 1, P), 1, 1], ['29.97, long tail', make('d.mov', '30000/1001', 7, 90, 400, P), 7, 400],
    ['23.976 past 1000 frames', make('e.mov', '24000/1001', 1100, 50, 3, P), 1100, 3], ['noisy black', make('f.mp4', 25, 20, 50, 20, X, { vf: 'noise=alls=6:allf=t' }), 20, 20], ['59.94', make('g.mp4', '60000/1001', 33, 90, 70, X), 33, 70], ['all black', make('h.mov', 25, 40, 0, 0, P), 'all'], ['sound under black', make('i.mov', 25, 25, 50, 0, P, { sound: 'sine=440:r=48000' }), 25, 0, true]];
  const key = path.join(T, 'k.mov'); ff('-f', 'lavfi', '-i', 'color=white:s=640x360:r=25:d=3', '-vf', "format=yuva444p10le,geq=lum='lum(X,Y)':cb=512:cr=512:a='if(between(N,10,49),1023*lt(X,300),0)'", '-c:v', 'prores_ks', '-profile:v', '4', '-alpha_bits', '16', key); cases.push(['white fill, empty key', key, 10, 25]);
  const small = path.join(T, 's.mov'); ff('-f', 'lavfi', '-i', 'color=black:s=1920x1080:r=25:d=2', '-vf', "drawbox=900:900:60:20:white:fill:enable='between(n,5,40)'", '-c:v', 'prores_ks', small); cases.push(['only a small caption', small, 5, 9]);
  for (const [name, f, a, c, sound] of cases) {
    const i = await E.probe(f), t = Date.now(), r = await E.black(i), ms = Date.now() - t, e = [];
    if (a === 'all') { if (!r || !r.all) e.push('not seen as all black'); } else if (!a && !c) { if (r) e.push('found black that is not there ' + JSON.stringify(r)); }
    else if (!r || r.start !== a || r.end !== c) e.push(`found ${r && r.start} and ${r && r.end}, wanted ${a} and ${c}`); else {
      if (!!sound !== r.sound) e.push('sound ' + r.sound); const v = i.video.rate.v, N = Math.round(i.video.frames || i.duration * v);
      const o = await E.start(i, { ...F.preset('xp-4444'), ...(a ? { inT: tc(Math.round(r.in * v), v) } : {}), ...(c ? { outT: tc(Math.round(r.out * v), v) } : {}) }, path.join(T, 'o'), () => { }).promise, j = await E.probe(o.files[0]), q = await E.black(j);
      if (j.video.frames !== N - a - c) e.push(`${j.video.frames} frames left, wanted ${N - a - c}`); if (q) e.push('black left over ' + JSON.stringify(q)); fs.unlinkSync(o.files[0]);
    }
    if (e.length) bad++; console.log(e.length ? 'WRONG' : 'ok   ', name.padEnd(26), ms + 'ms', e.join('; '));
  }
  fs.rmSync(T, { recursive: true, force: true }); console.log(bad ? bad + ' wrong' : 'black frames all correct'); process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
