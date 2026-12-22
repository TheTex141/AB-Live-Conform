// Many channels with no surround layout (a broadcast file's 10 splits): it must convert with levels matched, measured on channels 1 and 2.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const F = require('../src/formats'), { Engine } = require('../src/engine');
(async () => {
  const E = new Engine(); await E.init(); const T = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-')), src = path.join(T, 'ten.mov'); let bad = 0;
  execFileSync(E.bin.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25:d=4', '-f', 'lavfi', '-i', 'sine=440:r=48000:d=4', '-filter_complex', '[1:a]pan=10 channels|c0=0.3*c0|c1=0.3*c0|c2=c0|c3=c0|c4=c0|c5=c0|c6=0*c0|c7=0*c0|c8=0*c0|c9=0*c0[a]', '-map', '0:v', '-map', '[a]', '-c:v', 'prores_ks', '-c:a', 'pcm_s16le', src]);
  const i = await E.probe(src); console.log('layout seen:', JSON.stringify(i.audio[0].layout), 'channels', i.audio[0].channels);
  for (const [n, x] of [['MOV, 10 channels', { ...F.preset('hd-hq'), loudness: '-23' }], ['MOV, with a peak limit', { ...F.preset('hd-hq'), loudness: '-23', maxPeak: '-6' }], ['WAV', { ...F.preset('wav24'), loudness: '-23' }], ['no level change', F.preset('hd-hq')]]) {
    let e = '';
    try {
      const r = await E.start(i, F.normalise(x), path.join(T, 'o'), () => { }).promise, o = r.files[0], q = await E.probe(o);
      const lufs = (() => { const s = require('child_process').spawnSync(E.bin.ffmpeg, ['-hide_banner', '-nostats', '-i', o, '-af', 'pan=stereo|c0=c0|c1=c1,ebur128=framelog=quiet', '-f', 'null', '-'], { encoding: 'utf8' }).stderr; return parseFloat((s.slice(s.lastIndexOf('Summary')).match(/I:\s+(\S+)/) || [])[1]); })();
      if (q.audio[0].channels !== 10) e += `${q.audio[0].channels} channels. `; if (x.loudness === '-23' && Math.abs(lufs + 23) > 1) e += `channels 1-2 at ${lufs} LUFS, wanted -23. `;
      console.log(e ? 'WRONG' : 'ok   ', n, `channels 1-2: ${lufs} LUFS`, e, r.plan.notes.filter(t => /channels/.test(t)).length ? '(note shown)' : ''); fs.rmSync(o);
    } catch (err) { e = err.message.split('\n')[0]; console.log('WRONG', n, e); }
    if (e) bad++;
  }
  fs.rmSync(T, { recursive: true, force: true }); console.log(bad ? bad + ' wrong' : 'many channels all correct'); process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
