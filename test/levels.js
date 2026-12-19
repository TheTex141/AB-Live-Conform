// Do very different clips really come out at the same loudness, and never above the maximum?
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync, spawnSync } = require('child_process');
const F = require('../src/formats'), { Engine } = require('../src/engine');
(async () => {
  const E = new Engine(), st = await E.init(), T = fs.mkdtempSync(path.join(os.tmpdir(), 'lev-')); let bad = 0; if (!st.ok) throw new Error('FFmpeg not found');
  const mk = (n, a, ch = 2) => { execFileSync(E.bin.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=25:d=10', '-f', 'lavfi', '-i', a, '-t', '10', '-ac', String(ch), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'pcm_s24le', path.join(T, n)]); return path.join(T, n); };
  const src = {
    quiet: mk('quiet.mov', 'sine=1000:r=48000:d=10,volume=-30dB'), loud: mk('loud.mov', 'anoisesrc=r=48000:d=10:c=pink:a=0.9:seed=1'),
    spiky: mk('spiky.mov', "aevalsrc='0.04*sin(2*PI*300*t)+0.9*sin(2*PI*900*t)*lt(mod(t\\,1)\\,0.01)':s=48000:d=10"), mono: mk('mono.mov', 'anoisesrc=r=48000:d=10:c=white:a=0.1:seed=2', 1), silent: mk('silent.mov', 'anullsrc=r=48000')
  };
  const read = (f) => { const t = spawnSync(E.bin.ffmpeg, ['-hide_banner', '-i', f, '-map', '0:a:0', '-af', 'ebur128=peak=true', '-f', 'null', '-']).stderr.toString(); return { i: +t.match(/I:\s+(-?[\d.]+) LUFS/g).pop().match(/-?[\d.]+/)[0], tp: parseFloat(t.slice(t.lastIndexOf('True peak')).match(/Peak:\s+(\S+)/)[1]) }; };
  const modes = [['-23 max -1', { loudness: '-23', maxPeak: -1 }], ['-16 max -6', { loudness: '-16', maxPeak: -6 }], ['custom -20 max -3', { loudness: 'custom', loudT: -20, maxPeak: -3 }], ['peak -9', { loudness: 'peak', maxPeak: -9 }], ['limit only -12', { loudness: 'off', maxPeak: -12 }]];
  for (const [name, m] of modes) for (const [k, f] of Object.entries(src)) {
    const info = await E.probe(f), r = await E.start(info, { ...F.preset('hd-lt'), ...m }, path.join(T, 'o')).promise, a = read(r.files[0]), want = m.loudness === 'custom' ? m.loudT : +m.loudness;
    const d = (await E.probe(r.files[0])).duration, e = []; if (a.tp > m.maxPeak + 0.1) e.push('too loud'); if (k !== 'silent' && want && Math.abs(a.i - want) > 0.5 && r.levels[0].short == null) e.push('loudness off'); if (m.loudness === 'peak' && k !== 'silent' && Math.abs(a.tp - m.maxPeak) > 0.3) e.push('peak off'); if (Math.abs(d - 10) > 0.05) e.push('length ' + d);
    if (e.length) bad++; if (r.levels[0] && r.levels[0].short != null) console.log('      held back by the maximum, and says so:'); console.log(e.length ? 'WRONG' : 'ok   ', name.padEnd(18), k.padEnd(7), `${a.i} LUFS`, `${a.tp} dBTP`, e.join(', ')); fs.unlinkSync(r.files[0]);
  }
  fs.rmSync(T, { recursive: true, force: true }); console.log(bad ? `${bad} wrong` : 'levels all correct'); process.exit(bad ? 1 : 0);
})();
