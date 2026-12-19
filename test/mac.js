// On a Mac: the video chip must decode exactly the same pictures as the processor, and Apple's ProRes encoder must keep size, length, colour and key.
'use strict';
if (process.platform !== 'darwin') process.exit(0);
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync, spawnSync } = require('child_process');
const F = require('../src/formats'), { Engine } = require('../src/engine');
(async () => {
  const E = new Engine(), st = await E.init(), T = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-')), ff = (...a) => execFileSync(E.bin.ffmpeg, ['-v', 'error', '-y', ...a]); let bad = 0;
  console.log('hardware:', st.hw.join(' ') || 'none', '· decoding on it:', !!E.caps.hwdec);
  const go = async (f, s, n, hwdec) => { const c = E.caps; E.caps = { ...c, hwdec }; const t = Date.now(); try { const r = await E.start(await E.probe(f), F.normalise(s), path.join(T, n), () => { }).promise; return { f: r.files[0], s: (Date.now() - t) / 1000, hw: r.log.join(' ').includes('-hwaccel') }; } finally { E.caps = c; } };
  const md5 = (f) => execFileSync(E.bin.ffmpeg, ['-v', 'error', '-i', f, '-map', '0:v', '-f', 'md5', '-']).toString().trim();
  const gen = (s, d) => ['-f', 'lavfi', '-i', `testsrc2=s=${s}:r=25:d=${d}`, '-vf'];
  ff(...gen('1920x1080', 4), 'noise=alls=8:allf=t,format=yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', path.join(T, 'h264.mp4'));
  ff(...gen('3840x2160', 4), 'noise=alls=8:allf=t,format=yuv420p10le', '-c:v', 'libx265', '-preset', 'ultrafast', '-crf', '20', '-x265-params', 'log-level=error', '-tag:v', 'hvc1', path.join(T, 'h265.mp4'));
  ff(...gen('1918x1076', 2), 'format=yuv420p', '-c:v', 'libx264', path.join(T, 'odd.mp4'));
  const U = { container: 'mov', vcodec: 'uncompressed', vprofile: 'v210' };
  for (const n of ['h264', 'h265', 'odd']) { const f = path.join(T, n + '.mp4'), a = await go(f, U, 'a', false), b = await go(f, U, 'b', E.caps.hwdec), same = md5(a.f) === md5(b.f); if (!same || (n === 'h265' && E.caps.hwdec && !b.hw)) bad++; console.log(same ? 'ok   ' : 'WRONG', n, `processor ${a.s.toFixed(1)}s, video chip ${b.s.toFixed(1)}s`, b.hw ? '' : '(chip not used)'); for (const x of [a, b]) fs.unlinkSync(x.f); }
  if (st.hwProres && st.hw.includes('videotoolbox')) {
    ff(...gen('1920x1080', 2), "format=yuva444p10le,geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='1023*X/W'", '-c:v', 'prores_ks', '-profile:v', '4', '-alpha_bits', '16', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', path.join(T, 'key.mov'));
    for (const [src, p, x] of [['h264.mp4', 'hq'], ['h264.mp4', '422'], ['h264.mp4', 'lt'], ['h264.mp4', 'proxy'], ['h264.mp4', '4444'], ['key.mov', '4444'], ['key.mov', '4444', { size: 'custom', w: 1280, h: 1080 }], ['h264.mp4', 'hq', { size: 'custom', w: 1280, h: 1080 }]]) {
      const s = { container: 'mov', vcodec: 'prores', vprofile: p, ...x }, i = path.join(T, src), a = await go(i, s, 'a', false), b = await go(i, { ...s, encoder: 'videotoolbox' }, 'b', false), key = src === 'key.mov';
      const pr = (f) => JSON.parse(execFileSync(E.bin.ffprobe, ['-v', 'error', '-count_packets', '-show_streams', '-of', 'json', f])).streams[0], A = pr(a.f), B = pr(b.f), e = [];
      for (const k of ['codec_tag_string', 'width', 'height', 'nb_read_packets', 'r_frame_rate', 'color_space']) if (A[k] !== B[k]) e.push(`${k} ${B[k]} not ${A[k]}`); if (/a/.test(A.pix_fmt) && !/a/.test(B.pix_fmt)) e.push('lost key');       // Apple's 4444 always has a key channel, solid if the source had none
      const fmt = key ? 'yuva444p10le' : 'yuv444p10le', q = (spawnSync(E.bin.ffmpeg, ['-hide_banner', '-i', b.f, '-i', a.f, '-lavfi', `[0:v]format=${fmt}[a];[1:v]format=${fmt}[b];[a][b]psnr`, '-f', 'null', '-']).stderr.toString().match(/PSNR .*average:\S+/) || [''])[0];
      const worst = Math.min(...(q.match(/[yuva]:([\d.]+|inf)/g) || ['0:0']).map(z => z.endsWith('inf') ? 99 : +z.slice(2))); if (worst < 34) e.push('looks different');
      if (e.length) bad++; console.log(e.length ? 'WRONG' : 'ok   ', key ? 'key' : '   ', p, x ? 'with bars' : '', `${a.s.toFixed(1)}s → ${b.s.toFixed(1)}s`, q, e.join('; ')); for (const z of [a, b]) fs.unlinkSync(z.f);
    }
  }
  fs.rmSync(T, { recursive: true, force: true }); console.log(bad ? bad + ' wrong' : 'Mac hardware all correct'); process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
