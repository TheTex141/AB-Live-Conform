// Key work: is each kind of key recognised, is the fill multiplied correctly (checked pixel by pixel), never twice, and are empty frames, sound and timecode right?
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const F = require('../src/formats'), { Engine } = require('../src/engine');
(async () => {
  const E = new Engine(); await E.init(); const T = fs.mkdtempSync(path.join(os.tmpdir(), 'key-')), W = 320, H = 180, N = 12; let bad = 0;
  const ff = (...a) => execFileSync(E.bin.ffmpeg, ['-v', 'error', '-y', ...a], { maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'inherit'] });
  // pictures made here, not by FFmpeg: coloured shapes on a soft round key that moves
  const paint = (name, { mul = false, hard = false, ends = true, stray = false, solid = false } = {}) => {
    const b = Buffer.alloc(W * H * 8 * N); for (let n = 0; n < N; n++) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const d = Math.hypot(x - 110 - n * 6, y - 90); let a = solid ? 1 : Math.max(0, Math.min(1, (80 - d) / (hard ? 0.001 : 45))); if (!ends && !solid && (n === 0 || n === N - 1)) a = 0;
      let c = [0.95, 0.35 + 0.5 * (x / W), 0.2 + 0.6 * (y / H)]; if (mul) c = c.map(v => v * a); else if (a === 0 && !stray) c = [0, 0, 0]; if (mul && stray && a === 0 && x > 280) c = [0.4, 0.1, 0.1];
      const o = (n * W * H + y * W + x) * 8; c.forEach((v, i) => b.writeUInt16LE(Math.round(v * 65535), o + i * 2)); b.writeUInt16LE(Math.round(a * 65535), o + 6);
    }
    const raw = path.join(T, name + '.raw'); fs.writeFileSync(raw, b); return raw;
  };
  const IN = (raw) => ['-f', 'rawvideo', '-pix_fmt', 'rgba64le', '-s', `${W}x${H}`, '-r', '50', '-i', raw];
  const mov = (raw, n) => { const f = path.join(T, n + '.mov'); ff(...IN(raw), '-f', 'lavfi', '-i', 'sine=1000:r=48000:d=0.24', '-vf', 'scale=out_color_matrix=smpte170m:flags=accurate_rnd+full_chroma_int,format=yuva444p12le', '-c:v', 'prores_ks', '-profile:v', '4', '-alpha_bits', '16', '-timecode', '10:00:00:00', '-c:a', 'pcm_s16le', f); return f; };
  const seq = (raw, n) => { const d = path.join(T, n); fs.mkdirSync(d); ff(...IN(raw), '-pix_fmt', 'rgba64be', path.join(d, n + '_%04d.png')); return path.join(d, n + '_0001.png'); };
  const pix = (f) => { const dir = fs.statSync(f).isDirectory(); const i = dir ? ['-framerate', '50', '-i', path.join(f, fs.readdirSync(f).find(x => /png$/.test(x)).replace(/\d{5}\.png$/, '%05d.png'))] : ['-i', f]; return ff(...i, '-map', '0:v', '-vf', dir ? 'null' : 'scale=in_color_matrix=smpte170m:flags=accurate_rnd+full_chroma_int', '-f', 'rawvideo', '-pix_fmt', 'rgba64le', '-'); };
  const FR = W * H * 8, check = (name, ok, why = '') => { if (!ok) bad++; console.log(ok ? 'ok   ' : 'WRONG', name, why); };
  // biggest and average difference from "colour × key", worked out here. Key must be untouched.
  const compare = (out, raw, skip, mul) => { const o = out.subarray(skip * FR), r = fs.readFileSync(raw); let sum = 0, max = 0, ka = 0, k = 0; for (let i = 0; i < r.length; i += 8) { const a = r.readUInt16LE(i + 6); ka = Math.max(ka, Math.abs(o.readUInt16LE(i + 6) - a)); for (let c = 0; c < 6; c += 2) { const w = mul ? r.readUInt16LE(i + c) * a / 65535 : r.readUInt16LE(i + c), d = Math.abs(o.readUInt16LE(i + c) - w); sum += d; k++; if (d > max) max = d; } } return { avg: sum / k / 655.35, max: max / 655.35, key: ka / 655.35 }; };
  const run = async (f, s) => { const i = await E.probe(f, '50'); const r = await E.start(i, F.normalise(s), path.join(T, 'o' + Math.random().toString(36).slice(2, 7)), () => { }).promise; return { f: r.files[0], plan: r.plan }; };
  const P = { container: 'seq', vcodec: 's_png', vprofile: 'rgba16', acodec: 'pcm24', fill: 'premult', edges: true }, Q = { ...F.preset('hd-atem') };

  const A = paint('a'), B = paint('b', { mul: true }), C = paint('c', { hard: true }), D = paint('d', { ends: false }), G = paint('g', { mul: true, stray: true }), S = paint('s', { solid: true });
  const files = {}; for (const [n, r] of Object.entries({ A, B, C, D, G, S })) files[n] = { raw: r, mov: mov(r, n), seq: seq(r, n + 's') };
  for (const [n, want, head, tail] of [['A', 'straight', 1, 1], ['B', 'premult', 1, 1], ['C', 'hard', 1, 1], ['D', 'straight', 0, 0], ['G', 'premult', 1, 1], ['S', 'solid', 1, 1]]) for (const k of ['mov', 'seq']) { const i = await E.probe(files[n][k], '50'), r = await E.key(i); check(`recognise ${n} ${k}`, r.state === want && r.head === !!head && r.tail === !!tail, JSON.stringify(r)); }
  { const i = await E.probe(files.G.seq, '50'), r = await E.key(i); check('stray colour seen', r.stray); const j = await E.key(await E.probe(files.B.seq, '50')); check('no stray colour in a clean clip', !j.stray); }
  { const r = await E.key(await E.probe(files.D.mov), 1 / 50, 0.24 - 1 / 50); check('looks at the trimmed ends', r.head && r.tail, JSON.stringify(r)); }

  const blank = (b, n) => { for (let i = n * FR; i < (n + 1) * FR; i += 2) if (b.readUInt16LE(i) > (i % 8 === 6 ? 0 : 330)) return false; return true; }, count = (b) => b.length / FR;
  for (const k of ['seq', 'mov']) {
    let r = await run(files.A[k], P), b = pix(r.f), d = compare(b, A, 1, true); const lim = k === 'seq' ? [0.01, 0.05, 0] : [0.6, 12, 0.1];
    check(`${k} to PNG: fill is colour × key`, d.avg <= lim[0] && d.max <= lim[1] && d.key <= lim[2], JSON.stringify(d)); check(`${k} to PNG: one empty frame each end`, count(b) === N + 2 && blank(b, 0) && blank(b, N + 1), `${count(b)} frames`);
    r = await run(files.B[k], P); b = pix(r.f); d = compare(b, B, 1, false); check(`${k} to PNG: never twice`, d.avg <= lim[0] && d.key <= lim[2], JSON.stringify(d));
    r = await run(files.B[k], { ...P, fill: 'force' }); b = pix(r.f); d = compare(b, B, 1, true); check(`${k} to PNG: unless told to`, d.avg <= lim[0], JSON.stringify(d));
    r = await run(files.D[k], P); b = pix(r.f); check(`${k} to PNG: no frames added when the ends are empty`, count(b) === N, count(b) + ' frames');
    r = await run(files.A[k], Q); b = pix(r.f); d = compare(b, A, 1, true); check(`${k} to ProRes 4444 for the ATEM`, d.avg < 0.8 && d.key < 0.2 && count(b) === N + 2 && blank(b, 0), JSON.stringify(d));
  }
  { const r = await run(files.G.seq, { ...P, edges: false, stray: true }), b = pix(r.f), raw = fs.readFileSync(G); let left = 0, hurt = 0; for (let i = 0; i < raw.length; i += 8) { if (raw.readUInt16LE(i + 6) === 0) { if (b.readUInt16LE(i)) left++; } else if (raw.readUInt16LE(i + 6) > 200 && Math.abs(b.readUInt16LE(i) - raw.readUInt16LE(i)) > 8) hurt++; } check('stray colour removed, the rest untouched', !left && !hurt, `${left} left, ${hurt} changed`); }
  { const r = await run(files.A.mov, { ...P, edges: false, fill: 'asis' }), d = compare(pix(r.f), A, 0, false); check('left alone when nothing is asked', d.avg < 0.6, JSON.stringify(d)); }
  { const r = await run(files.A.mov, Q), i = await E.probe(r.f); check('timecode starts one frame earlier', i.timecode === '09:59:59:24' || i.timecode === '09:59:59:49', i.timecode);
    const a = ff('-i', r.f, '-map', '0:a', '-ac', '1', '-f', 's16le', '-'); let on = 0; while (on < a.length / 2 && Math.abs(a.readInt16LE(on * 2)) < 200) on++; check('sound moves with the picture', Math.abs(on - 960) < 12, `starts at sample ${on}, wanted 960`); check('picture and sound end together', Math.abs(a.length / 2 - 14 * 960) < 100, `${a.length / 2} samples`); }
  { const r = await run(files.A.mov, Q), b = fs.readFileSync(r.f), codes = new Set(); for (let i = b.indexOf('icpf'); i > 0; i = b.indexOf('icpf', i + 4)) codes.add(b[i + 17] & 15); check('every ProRes frame says 50', codes.size === 1 && codes.has(6), [...codes].join(' ')); check('standard ProRes labels', b.includes('Apple ProRes 4444') && !b.includes('FFMP')); }
  { const r = await run(files.A.mov, { ...Q, acodec: 'copy' }); check('works with audio set to copy', !r.plan.copyAudio); }
  { const i = await E.probe(files.A.mov), r = await E.start(i, F.normalise({ ...F.preset('hd-fk'), fill: 'premult', edges: true }), path.join(T, 'fk'), () => { }).promise, n = []; for (const f of r.files) n.push((await E.probe(f)).video.frames); check('fill and key files are the same length', r.files.length === 2 && n[0] === N + 2 && n[1] === N + 2, n.join(' '));
    const g = (f) => ff('-i', f, '-vf', 'scale=in_color_matrix=smpte170m,format=gray', '-f', 'rawvideo', '-'); const fill = ff('-i', r.files[0], '-map', '0:v', '-vf', 'scale=in_color_matrix=smpte170m', '-f', 'rawvideo', '-pix_fmt', 'rgb48le', '-'), raw = fs.readFileSync(A); let s = 0, c = 0; for (let k = 0; k < raw.length / 8; k++) { s += Math.abs(fill.readUInt16LE((W * H + k) * 6) - raw.readUInt16LE(k * 8) * raw.readUInt16LE(k * 8 + 6) / 65535); c++; } check('separate fill file is premultiplied', s / c / 655.35 < 1.5, (s / c / 655.35).toFixed(2) + '%'); g; }
  fs.rmSync(T, { recursive: true, force: true }); console.log(bad ? bad + ' wrong' : 'key work all correct'); process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
