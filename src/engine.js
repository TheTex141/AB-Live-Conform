// Finds FFmpeg, reads media files, and runs jobs.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn, execFile } = require('child_process');
const F = require('./formats'), Cmd = require('./command');

const WIN = process.platform === 'win32', EXE = WIN ? '.exe' : '';
const exists = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const run = (bin, args, o = {}) => new Promise((res) => execFile(bin, args, { maxBuffer: 64 << 20, windowsHide: true, timeout: 60000, ...o }, (e, so, se) => res({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: so, err: String(se || (e && e.message) || ''), failed: !!e })));

class Engine {
  constructor(opts = {}) {
    this.resources = opts.resources || path.join(__dirname, '..');         // holds ffmpeg/ and native/
    this.custom = opts.ffmpeg || '';
    this.stateFile = opts.stateFile || path.join(os.tmpdir(), 'ablive-xpvc.bin');
    this.wrap = process.env.ABLIVE_BRIDGE_WRAP || '';                      // tests run the Windows bridge through Wine
    this.caps = null; this.xp = { encode: false, decode: false };
  }
  locate() {
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64', dirs = [];
    if (this.custom) dirs.push(fs.existsSync(this.custom) && fs.statSync(this.custom).isDirectory() ? this.custom : path.dirname(this.custom));
    dirs.push(path.join(this.resources, 'ffmpeg', `${process.platform}-${arch}`), path.join(this.resources, 'ffmpeg', `${process.platform}-x64`));
    dirs.push(...(process.env.PATH || '').split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin');
    for (const d of dirs) if (d && exists(path.join(d, 'ffmpeg' + EXE)) && exists(path.join(d, 'ffprobe' + EXE))) return { ffmpeg: path.join(d, 'ffmpeg' + EXE), ffprobe: path.join(d, 'ffprobe' + EXE) };
    return null;
  }
  async init() {
    const bin = this.locate(); this.bin = bin;
    if (!bin) { this.caps = null; return this.status(); }
    const [ver, enc, fil] = await Promise.all([run(bin.ffmpeg, ['-hide_banner', '-version']), run(bin.ffmpeg, ['-hide_banner', '-encoders']), run(bin.ffmpeg, ['-hide_banner', '-filters'])]);
    const names = (t) => new Set(String(t).split('\n').map(l => l.trim().split(/\s+/)[1]).filter(Boolean));
    this.caps = { version: (String(ver.out).match(/version (\S+)/) || [])[1] || '?', encoders: names(enc.out), filters: names(fil.out), hw: [] };
    // a graphics-card encoder being listed doesn't mean the hardware is there, so try each one
    await Promise.all(['videotoolbox', 'nvenc', 'qsv', 'amf'].map(async (k) => {
      if (!this.caps.encoders.has('h264_' + k)) return;
      const r = await run(bin.ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=640x360:r=25:d=0.2', '-pix_fmt', k === 'qsv' ? 'nv12' : 'yuv420p', '-c:v', 'h264_' + k, '-f', 'null', '-'], { timeout: 15000 });
      if (!r.failed) this.caps.hw.push(k);
    }));
    this.caps.v60 = /^n?6\.0(\D|$)/.test(this.caps.version);
    this.caps.hwdec = process.platform === 'darwin' && this.caps.hw.includes('videotoolbox') && process.env.ABLIVE_NO_HWDEC == null;
    await this.findBridge();
    return this.status();
  }
  status() {
    const missing = this.caps ? Object.entries(F.V).filter(([, v]) => v.enc && v.enc !== 'copy' && v.enc !== 'rawvideo' && !this.caps.encoders.has(v.enc) && !(v.alt && this.caps.encoders.has(v.alt))).map(([k]) => k) : [];
    const missingA = this.caps ? Object.entries(F.A).filter(([, v]) => v.enc && v.enc !== 'copy' && !this.caps.encoders.has(v.enc)).map(([k]) => k) : [];
    return { ok: !!this.bin, path: this.bin && this.bin.ffmpeg, version: this.caps && this.caps.version, hw: this.caps ? this.caps.hw : [], hwProres: !!this.caps && this.caps.encoders.has('prores_videotoolbox'), missing, missingA, xp: this.xp, platform: process.platform };
  }

  // ---------------------------------------------------------------- XPression bridge
  bridgeSpawn(args, stdio, exe) { exe = exe || this.bridge; return this.wrap ? spawn(this.wrap, [exe, ...args], { stdio }) : spawn(exe, args, { stdio, windowsHide: true }); }
  async findBridge() {
    this.bridge = null; this.xp = { encode: false, decode: false };
    if (!WIN && !this.wrap) return;
    for (const a of ['x64', 'ia32']) {
      const exe = path.join(this.resources, 'native', 'bin', `vfwbridge-${a}.exe`); if (!exists(exe)) continue;
      const r = await new Promise((res) => { let o = ''; const c = this.bridgeSpawn(['info'], ['ignore', 'pipe', 'ignore'], exe); c.stdout.on('data', d => o += d); c.on('error', () => res('')); c.on('close', () => res(o)); });
      try { const j = JSON.parse(r); if (j.encode || j.decode) { this.bridge = exe; this.xp = j; return; } } catch { /* codec or architecture not present */ }
    }
  }
  configureXp() { return new Promise((res, rej) => { if (!this.bridge) return rej(new Error('The XPression Video Codec is not installed on this PC.')); const c = this.bridgeSpawn(['configure', '--state', this.stateFile], ['ignore', 'ignore', 'pipe']); let e = ''; c.stderr.on('data', d => e += d); c.on('close', k => k ? rej(new Error(bridgeError(e))) : res(true)); c.on('error', rej); }); }

  // ---------------------------------------------------------------- reading files
  async probe(file, seqRate) {
    if (!this.bin) throw new Error('FFmpeg was not found.');
    const ext = path.extname(file).toLowerCase();
    if (ext === '.braw') throw new Error('Blackmagic RAW can only be decoded with Blackmagic’s own software. Export it from DaVinci Resolve (DNxHR HQX or ProRes), then add that file.');
    if (ext === '.r3d') throw new Error('RED RAW can only be decoded with RED’s own software. Export it from DaVinci Resolve first.');
    let target = file, sequence = null;
    if (SEQ_EXT.test(file)) { sequence = findSequence(file); if (sequence) { delete sequence.members; target = sequence.pattern; } }
    const rate = F.parseRate(seqRate) || F.rateById('25');
    const r = await run(this.bin.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', ...(sequence ? ['-framerate', Cmd.fr(rate), '-start_number', String(sequence.start)] : []), target]);
    let j; try { j = JSON.parse(r.out); } catch { j = {}; }
    if (!j.streams || !j.streams.length) throw new Error('This file could not be read. It may be damaged, still recording, or not a media file.');
    const info = { path: target, source: file, name: sequence ? sequence.name : path.basename(file), dir: path.dirname(file), size: sequence ? sequence.bytes : +j.format.size || 0, duration: sequence ? sequence.count * rate.d / rate.n : +j.format.duration || 0, sequence, container: (j.format.format_name || '').split(',')[0], video: null, audio: [] };
    const vs = j.streams.find(s => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
    if (vs) {
      const q = (x) => { const [n, d] = String(x || '0/0').split('/').map(Number); return n && d ? { n, d, v: n / d } : null; };
      const avg = q(vs.avg_frame_rate), raw = q(vs.r_frame_rate);
      let use = avg && avg.v > 0.9 && avg.v < 481 ? avg : raw || { n: 25, d: 1, v: 25 };
      if (raw && Math.abs(raw.v - use.v) / use.v < 0.01) use = raw;
      let rt = sequence ? rate : F.snapRate(use.n, use.d);
      let vfr = false;
      if (!sequence && !F.rateById(rt.id)) { const near = F.RATES.reduce((a, b) => Math.abs(b.v - use.v) < Math.abs(a.v - use.v) ? b : a); if (Math.abs(near.v - use.v) / use.v < 0.02) { rt = near; vfr = true; } else if (raw && F.rateById(F.snapRate(raw.n, raw.d).id)) { rt = F.snapRate(raw.n, raw.d); vfr = true; } }
      const sar = (() => { const [a, b] = String(vs.sample_aspect_ratio || '1:1').split(':').map(Number); return a && b ? a / b : 1; })();
      const tag = (k) => { const e = Object.entries(vs.tags || {}).find(([n]) => n.toLowerCase() === k); return e && e[1]; };
      const rot = Math.abs(+(((vs.side_data_list || []).find(d => d.rotation != null) || {}).rotation || 0)) % 180 === 90;
      const fo = vs.field_order; const field = fo === 'tt' || fo === 'bt' ? 'tff' : fo === 'bb' || fo === 'tb' ? 'bff' : 'progressive';
      const alpha = /^(yuva|rgba|bgra|argb|abgr|gbrap|ya8|ya16|pal8)/.test(vs.pix_fmt || '') && !(vs.pix_fmt === 'pal8' && !/png|gif|webp/.test(vs.codec_name)) || tag('alpha_mode') === '1';
      const tagStr = String(vs.codec_tag_string || '');
      const unknown = !vs.codec_name || vs.codec_name === 'unknown' || !vs.pix_fmt;
      info.video = { w: rot ? vs.height : vs.width, h: rot ? vs.width : vs.height, sar: rot ? 1 / sar : sar, rate: rt, vfr, field, interlaced: field !== 'progressive', scanUnknown: (!fo || fo === 'unknown') && !sequence && [576, 486, 480, 1080].includes(vs.height) && rt.v < 31 && (unknown || /^(rawvideo|v210|dvvideo|cfhd|utvideo|magicyuv)$/.test(vs.codec_name)), pix: vs.pix_fmt || 'bgra', codec: vs.codec_name, range: vs.color_range, matrix: vs.color_space, transfer: vs.color_transfer, hdr: /smpte2084|arib-std-b67/.test(vs.color_transfer || ''), alpha, frames: +vs.nb_frames || 0 };
      if (!info.duration && +vs.duration) info.duration = +vs.duration;
      if (unknown) {
        if (tagStr === 'XPVC') {
          info.video.undecodable = 'xpvc'; info.video.alpha = true; info.video.pix = 'bgra'; info.video.codec = 'XPVC';
          if (!this.xp.decode) info.warning = process.platform === 'win32' ? 'This is an XPression AVI. Install the Ross XPression Video Codec on this PC to convert it.' : 'This is an XPression AVI. Ross only make that codec for Windows, so it has to be converted on a PC with XPression installed.';
        } else throw new Error(`The video codec in this file (${tagStr.replace(/[^\w]/g, '') || 'unknown'}) can't be decoded.`);
      }
      info.video.label = codecLabel(vs, info.video);
    }
    info.audio = j.streams.filter(s => s.codec_type === 'audio').map((s, n) => ({ n, codec: s.codec_name, channels: s.channels || 2, layout: s.channel_layout || '', rate: +s.sample_rate || 48000, bits: +s.bits_per_raw_sample || s.bits_per_sample || 0, lang: s.tags && s.tags.language }));
    const tc = [j.format.tags, ...j.streams.map(s => s.tags)].filter(Boolean).map(t => t.timecode || t.TIMECODE).find(Boolean);
    info.timecode = tc || null;
    if (!info.video && !info.audio.length) throw new Error('There is no video or audio in this file.');
    return info;
  }
  // one frame as PNG bytes
  async frame(info, t, width = 960) {
    if (!info.video) return null;
    const big = width > 400; if (big && this.preview) { this.preview.kill('SIGKILL'); this.preview = null; }     // scrubbing: the last picture asked for is the only one needed
    const keep = (c) => { if (big) { this.preview = c; c.on('close', () => { if (this.preview === c) this.preview = null; }); } return c; };
    t = Math.max(0, Math.min(t, Math.max(0, info.duration - 1 / info.video.rate.v)));
    const vf = ['-frames:v', '1', '-vf', `${info.video.interlaced ? 'bwdif,' : ''}scale=${Math.min(width, info.video.w)}:-2,setsar=1,format=${info.video.alpha ? 'rgba' : 'rgb24'}`, '-f', 'image2pipe', '-c:v', 'png', '-'];
    if (info.video.undecodable) {
      if (!this.xp.decode) return null;
      const d = this.bridgeSpawn(['decode', '--in', this.bridgePath(info.path), '--start', String(Math.floor(t * info.video.rate.v + 0.001)), '--count', '1'], ['ignore', 'pipe', 'ignore']);
      return collect(keep(spawn(this.bin.ffmpeg, ['-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'bgra', '-video_size', `${info.video.w}x${info.video.h}`, '-i', 'pipe:0', ...vf], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })), d);
    }
    const a = Cmd.BASE.slice(); if (info.sequence) a.push('-framerate', Cmd.fr(info.video.rate), '-start_number', String(info.sequence.start));
    if (info.video.alpha && info.video.codec === 'vp9') a.push('-c:v', 'libvpx-vp9');
    return collect(keep(spawn(this.bin.ffmpeg, [...a, '-ss', t.toFixed(4), '-i', info.path, ...vf], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })));
  }
  // Black (or, with a key, empty) frames at the very start and end. Returns null if there are none.
  // Reads only as far as the first real picture from the front, and only the last second from the back unless that is all black.
  async black(info) {
    const v = info.video; if (!v || v.undecodable || !(info.duration > 0) || !this.bin) return null;
    const fps = v.rate.v, total = Math.max(1, Math.round(info.duration * fps)), W = 160, H = 90, SZ = W * H;
    const vf = `fps=${Cmd.fr(v.rate)},scale=${W}:${H}:flags=area,${v.alpha ? 'format=gbrap,premultiply=inplace=1,format=gbrp,' : ''}format=gray`;
    const isBlack = (b, o) => { let n = 0; for (let i = o; i < o + SZ; i++) if (b[i] > 14 && ++n > 3) return false; return true; };      // a few stray bright dots don't count as a picture
    const read = (from, count, each) => new Promise((res) => {            // each(frame number, black?) returns false to stop
      const a = Cmd.BASE.slice(); if (info.sequence) a.push('-framerate', Cmd.fr(v.rate), '-start_number', String(info.sequence.start)); if (v.alpha && v.codec === 'vp9') a.push('-c:v', 'libvpx-vp9');
      if (from > 0) a.push('-ss', ((from - 0.25) / fps).toFixed(6)); a.push('-i', info.path, '-map', '0:v:0', '-vf', vf, ...(count ? ['-frames:v', String(count)] : []), '-f', 'rawvideo', '-');
      const c = spawn(this.bin.ffmpeg, a, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }); let buf = Buffer.alloc(0), k = from, stop = false;
      c.stdout.on('data', (d) => { if (stop) return; buf = buf.length ? Buffer.concat([buf, d]) : d; let o = 0; for (; o + SZ <= buf.length; o += SZ) if (each(k++, isBlack(buf, o)) === false) { stop = true; c.kill('SIGKILL'); break; } buf = buf.subarray(o); });
      c.on('error', () => res()); c.on('close', () => res());
    });
    let first = -1, seen = 0; await read(0, 0, (k, dark) => { seen = k + 1; if (!dark) { first = k; return false; } });
    if (first < 0) return seen ? { all: true, start: seen, end: 0 } : null;
    let last = -1, stop = total;
    for (let sec = 1; ; sec *= 8) { const from = Math.max(first, total - Math.ceil(sec * fps)); let n = from; last = -1; await read(from, 0, (k, dark) => { n = k + 1; if (!dark) last = k; }); if (n > from) stop = n; if (last >= 0 || from <= first) break; }
    if (last < 0) last = first;
    const r = { start: first, end: stop - 1 - last, in: first / fps, out: (last + 1) / fps, sound: false }; if (!r.start && !r.end) return null;
    if (info.audio.length) for (const [s, d] of [[0, r.start / fps], [r.out, r.end / fps]]) if (d > 0.02 && !r.sound) {      // would trimming cut off something you can hear?
      const t = await run(this.bin.ffmpeg, ['-hide_banner', '-nostdin', '-ss', s.toFixed(4), '-t', d.toFixed(4), '-i', info.path, '-map', '0:a:0', '-af', 'volumedetect', '-f', 'null', '-']), m = t.err.match(/max_volume:\s+(-?[\d.]+) dB/); if (m && +m[1] > -50) r.sound = true;
    }
    return r;
  }
  // What kind of key is this, and is there anything on the first or last frame? start/end in seconds, as they will be exported.
  // straight: colours not darkened by the key. premult: already darkened. hard: no soft edges, so it makes no difference. solid: nothing is transparent.
  async key(info, start = 0, end = null) {
    const v = info.video; if (!v || !v.alpha || v.undecodable || !this.bin) return null;
    const fps = v.rate.v, total = Math.max(1, Math.round(info.duration * fps)), a0 = Math.round((start || 0) * fps), a1 = Math.min(total, end == null ? total : Math.round(end * fps)), n = Math.max(1, a1 - a0);
    const W = v.w, H = v.h, SZ = W * H, mat = v.h >= 720 ? 'bt709' : 'smpte170m';
    const grab = (from, count, vf, pix, bytes) => new Promise((res) => {
      const a = Cmd.BASE.slice(); if (info.sequence) a.push('-framerate', Cmd.fr(v.rate), '-start_number', String(info.sequence.start)); if (v.codec === 'vp9') a.push('-c:v', 'libvpx-vp9');
      if (from > 0) a.push('-ss', ((from - 0.25) / fps).toFixed(6)); a.push('-i', info.path, '-map', '0:v:0', '-vf', vf, '-frames:v', String(count), '-f', 'rawvideo', '-pix_fmt', pix, '-');
      const c = spawn(this.bin.ffmpeg, a, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }), out = []; let buf = [], len = 0;
      c.stdout.on('data', (d) => { while (d.length) { const t = Math.min(bytes - len, d.length); buf.push(d.subarray(0, t)); len += t; d = d.subarray(t); if (len === bytes) { out.push(Buffer.concat(buf)); if (out.length > 1) out.shift(); buf = []; len = 0; } } });
      c.on('error', () => res(null)); c.on('close', () => res(out[out.length - 1] || null));          // the last whole frame read
    });
    const empty = (b) => { if (!b) return true; let k = 0; for (let i = 0; i < b.length; i++) if (b[i] > 3 && ++k > 2) return false; return true; };
    const alphaOf = (from, count) => grab(from, count, 'alphaextract,format=gray', 'gray', SZ);
    const tailN = Math.min(n, Math.ceil(fps)), [first, last] = await Promise.all([alphaOf(a0, 1), alphaOf(a1 - tailN, tailN)]);
    const r = { head: !empty(first), tail: !empty(last) };
    let semi = 0, over = 0, clear = 0, dirty = 0, seen = 0, solid = true; const at = [...new Set(Array.from({ length: 9 }, (_, i) => a0 + Math.floor((i + 0.5) * n / 9)))];
    const look = (b) => {
      if (!b) return; seen++;
      for (let i = 0; i < b.length; i += 8) {
        const al = b.readUInt16LE(i + 6); if (al < 65000) solid = false; if (al > 62000) continue;
        const m = Math.max(b.readUInt16LE(i), b.readUInt16LE(i + 2), b.readUInt16LE(i + 4));
        if (al < 130) { clear++; if (m > 2600) dirty++; } else if (al > 3300) { semi++; if (m > al + 3900) over++; }
      }
    };
    for (let i = 0; i < at.length; i += 3) (await Promise.all(at.slice(i, i + 3).map(f => grab(f, 1, /^yuv/.test(v.pix) ? `scale=in_color_matrix=${mat}:flags=neighbor` : 'null', 'rgba64le', SZ * 8)))).forEach(look);
    r.stray = dirty > 50; r.state = !seen ? 'unknown' : solid ? 'solid' : semi < 60 ? 'hard' : over > semi * 0.06 ? 'straight' : 'premult';
    return r;
  }
  bridgePath(p) { return this.wrap ? 'Z:' + p.replace(/\//g, '\\') : p; }

  // ---------------------------------------------------------------- running a job
  // returns { promise, cancel }. onProgress({ pct, fps, speed, stage, eta })
  start(info, settings, outBase, onProgress) {
    const job = { procs: new Set(), cancelled: false, log: [] }, tmp = [], made = [];
    const self = this; let p = Cmd.plan(info, settings);
    const t0 = Date.now();
    const report = (stage, frac, x = {}) => { const el = (Date.now() - t0) / 1000; onProgress && onProgress({ stage, pct: Math.max(0, Math.min(1, frac)) * 100, eta: frac > 0.01 ? el * (1 - frac) / frac : null, ...x }); };
    const proc = (bin, args, stdio) => { job.log.push([path.basename(bin), ...args].map(a => /[\s;'"\[\]|&()]/.test(a) ? `"${String(a).replace(/"/g, '\\"')}"` : a).join(' ')); const c = spawn(bin, args, { stdio, windowsHide: true }); job.procs.add(c); c.on('close', () => job.procs.delete(c)); return c; };
    const done = (c, name) => new Promise((res, rej) => { let e = ''; if (c.stderr) c.stderr.on('data', d => { e = (e + d).slice(-32000); }); c.on('error', rej); c.on('close', (k) => { if (job.cancelled) return rej(new Error('Cancelled')); if (k === 0 || c.stoppedByUs) return res(e); const err = new Error(name === 'bridge' ? bridgeError(e) : friendly(e)); err.detail = e; rej(err); }); });
    const decoder = () => { if (!self.xp.decode) throw new Error(info.warning || 'The XPression Video Codec is needed to read this file.'); const r = info.video.rate.v, st = Math.round(p.start * r), n = Math.max(1, Math.round(p.dur * r)); const c = self.bridgeSpawn(['decode', '--in', self.bridgePath(info.path), '--start', String(st), '--count', String(n)], ['ignore', 'pipe', 'pipe']); job.procs.add(c); c.on('close', () => job.procs.delete(c)); return c; };
    // If the receiving program stops early the sender would block for ever on a full pipe, so stop it too (that isn't its fault).
    const link = (from, to) => { from.stdout.pipe(to.stdin); to.stdin.on('error', () => { }); to.on('close', () => setTimeout(() => { if (from.exitCode == null && from.signalCode == null) { from.stoppedByUs = true; from.kill('SIGKILL'); } }, 800)); };
    const partName = (f) => { const e = path.extname(f); return f.slice(0, f.length - e.length) + '.part' + e; };

    // Macs read H.265 several times faster on the video chip, with identical pictures (H.264 was no faster, and not identical). If it ever fails, the processor does it instead.
    const v = info.video; let caps = self.caps;
    if (caps && caps.hwdec && !(v && !v.interlaced && p.s.srcScan === 'auto' && v.codec === 'hevc' && /^yuv420p(10le)?$/.test(v.pix))) caps = { ...caps, hwdec: false };
    const exec = async () => {
      if (p.errors.length) throw new Error(p.errors[0]);
      const pipeIn = info.video && info.video.undecodable && p.video && !p.video.copy;
      if (p.video && /keep|pair/.test(p.video.alpha) && (p.s.fill === 'premult' || p.s.edges)) {        // look at the pictures before deciding: never premultiply twice, never add a frame that isn't needed
        report('Checking the key', 0); const k = await self.key(info, p.start, p.end); if (job.cancelled) throw new Error('Cancelled');
        const keyed = { premult: p.s.fill === 'premult' && (!k || k.state !== 'premult'), head: !!(k && p.s.edges && k.head), tail: !!(k && p.s.edges && k.tail) };
        p = Cmd.plan(info, { ...settings, keyed, ...(keyed.head && p.copyAudio ? { acodec: F.C[p.s.container].a.find(x => x !== 'copy' && x !== 'none') } : {}) });
      }
      // 1. loudness is measured first, then corrected in one clean gain move
      let measured = null; const levels = [];
      const wantLoud = (p.s.loudness !== 'off' || Cmd.ceiling(p.s) != null) && p.audio.length && !p.copyAudio;
      if (wantLoud) {
        measured = []; report('Measuring loudness', 0);
        const measure = (tracks, level) => done(proc(self.bin.ffmpeg, Cmd.buildMeasure(info, p, tracks, level), ['ignore', 'ignore', 'pipe']), 'ffmpeg');
        const all = p.audio.map((t, i) => i), first = await measure(all);
        for (let i = 0; i < p.audio.length; i++) {
          const m = Cmd.readMeasure(first, i); if (!m) { measured.push({ gain: 0, limit: false }); continue; }      // silence is left alone
          const lv = Cmd.solveGain(p.s, m), want = Cmd.targetLUFS(p.s); let out = null;
          if (lv.limit && want != null) {              // limiting takes a little loudness away: check the result and make it up
            const goal = want + (+p.s.gain || 0), start = lv.gain;
            for (let k = 0; k < 5; k++) { out = Cmd.readMeasure(await measure([i], lv), i); if (!out || k === 4 || Math.abs(goal - out.i) < 0.15 || lv.gain - start >= 6) break; lv.gain = Math.min(start + 6, lv.gain + goal - out.i); }
          }
          measured.push(lv); levels.push({ from: m.i, peak: m.tp, gain: lv.gain, limited: lv.limit, short: out && want != null && want + (+p.s.gain || 0) - out.i > 0.5 ? out.i : null });
        }
      }
      const parts = p.video && p.video.alpha === 'pair' ? ['fill', 'key'] : [null];
      for (let k = 0; k < parts.length; k++) {
        const part = parts[k], suffix = part ? `_${part.toUpperCase()}` : '', ext = p.container.ext;
        const span = (f) => (k + f) / parts.length, stage = part ? `Making ${part}` : 'Transcoding';
        if (p.s.container === 'seq') {
          const dir = outBase + suffix; fs.mkdirSync(dir, { recursive: true }); made.push(dir);
          const name = path.basename(outBase) + suffix;
          await runFF(Cmd.build(info, p, { out: path.join(dir.replace(/%/g, '%%'), `${name.replace(/%/g, '%%')}_%05d.${F.V[p.s.vcodec].ext}`), wav: path.join(dir, `${name}.wav`), part, measured, caps, pipeIn }), pipeIn, (f, x) => report(stage, span(f), x));
          continue;
        }
        const out = `${outBase}${suffix}.${ext}`, work = partName(out); tmp.push(work);
        if (p.native) {
          if (!self.xp.encode) throw new Error(process.platform === 'win32' || self.wrap ? 'The XPression Video Codec is not installed on this PC. Install XPression or Ross’s codec installer, or use “ProRes 4444 for XPression”.' : 'Native XPression AVI needs Ross’s codec, which is Windows only. On a Mac, use “ProRes 4444 for XPression”, which XPression imports.');
          const o = p.video, bits = o.pix === 'bgra' ? 32 : 24; let pcm = null;
          if (p.audio.length && part !== 'key') { pcm = path.join(os.tmpdir(), `ablive-${process.pid}-${Date.now()}.pcm`); tmp.push(pcm); report('Preparing audio', 0); await done(proc(self.bin.ffmpeg, Cmd.buildNativeAudio(info, p, { out: pcm, measured }), ['ignore', 'ignore', 'pipe']), 'ffmpeg'); }
          const ff = proc(self.bin.ffmpeg, Cmd.buildNativeVideo(info, p, { part, caps, pipeIn }), [pipeIn ? 'pipe' : 'ignore', 'pipe', 'pipe']);
          const waits = [done(ff, 'ffmpeg')];
          if (pipeIn) { const d = decoder(); link(d, ff); waits.push(done(d, 'bridge')); }
          const a = ['encode', '--w', o.pix === 'bgr24' ? Math.ceil(o.w / 4) * 4 : o.w, '--h', o.h, '--num', o.rate.n, '--den', o.rate.d, '--bits', bits, '--out', self.bridgePath(work), '--state', self.bridgePath(self.stateFile)];
          if (pcm) a.push('--pcm', self.bridgePath(pcm), '--ar', p.audio[0].rate, '--ac', p.audio[0].ch, '--abits', p.s.acodec === 'pcm24' ? 24 : 16);
          const br = self.bridgeSpawn(a.map(String), ['pipe', 'ignore', 'pipe']); job.procs.add(br); br.on('close', () => job.procs.delete(br)); job.log.push('vfwbridge ' + a.join(' '));
          const total = Math.max(1, p.outDur * o.rate.v); let t1 = Date.now();
          br.stderr.on('data', (d) => { const m = String(d).match(/frame=(\d+)/g); if (m) { const n = +m[m.length - 1].slice(6); report(stage, span(Math.min(0.999, n / total)), { fps: n / ((Date.now() - t1) / 1000) }); } });
          link(ff, br); waits.push(done(br, 'bridge'));
          const r = await Promise.allSettled(waits); const bad = r[r.length - 1].status === 'rejected' ? r[r.length - 1] : r.find(x => x.status === 'rejected'); if (bad) { for (const c of job.procs) c.kill(); throw bad.reason; }
        } else {
          const via = caps.v60 && p.s.container === 'mxf' && p.s.vcodec === 'prores' ? work.replace(/\.mxf$/, '.mov') : null; if (via) tmp.push(via);
          const go = async () => { await runFF(Cmd.build(info, p, { out: via || work, viaMov: !!via, part, measured, caps, pipeIn }), pipeIn, (f, x) => report(stage, span(f), x)); if (via) await done(proc(self.bin.ffmpeg, Cmd.rewrapMxf(info, p, via, work), ['ignore', 'ignore', 'pipe']), 'ffmpeg'); };
          try { await go(); } catch (e) { if (!caps.hwdec || job.cancelled) throw e; caps = { ...caps, hwdec: false }; await go(); }
          if (p.s.vcodec === 'prores' && p.s.container === 'mov' && p.video.alpha === 'keep') fixAlphaDepth(work);
          if (p.s.vcodec === 'prores' && p.s.container === 'mov') finishProres(work, p.video.rate.id);
        }
        fs.renameSync(work, out); made.push(out);
      }
      report('Done', 1);
      return { files: made, levels, plan: p, seconds: (Date.now() - t0) / 1000, log: job.log };
    };
    async function runFF(args, pipeIn, onp) {
      const c = proc(self.bin.ffmpeg, args, [pipeIn ? 'pipe' : 'ignore', 'pipe', 'pipe']); const waits = [done(c, 'ffmpeg')];
      if (pipeIn) { const d = decoder(); link(d, c); waits.push(done(d, 'bridge')); }
      let buf = ''; const x = {};
      c.stdout.on('data', (d) => { buf += d; const l = buf.split('\n'); buf = l.pop(); for (const s of l) { const [k, v] = s.split('='); if (k === 'fps') x.fps = +v; if (k === 'speed') x.speed = parseFloat(v) || 0; if (k === 'out_time_us' || k === 'out_time_ms') { const t = +v / 1e6; if (t >= 0 && p.outDur) onp(Math.min(0.999, t / p.outDur), x); } } });
      const r = await Promise.allSettled(waits); if (r[0].status === 'rejected') { const b = r[1] && r[1].status === 'rejected' && /codec/i.test(r[1].reason.message) ? r[1] : r[0]; throw b.reason; }
    }
    const promise = exec().catch((e) => { if (!job.cancelled) e.log = job.log; if (p.s.container === 'seq' && job.cancelled) for (const d of made) fs.rmSync(d, { recursive: true, force: true }); throw e; }).finally(() => { for (const f of tmp) { try { fs.unlinkSync(f); } catch { /* renamed or never made */ } } });
    return { promise, log: job.log, cancel() { job.cancelled = true; for (const c of job.procs) { try { c.kill('SIGKILL'); } catch { } } } };
  }
}

function collect(c, feeder) { return new Promise((res) => { const b = []; if (feeder) { feeder.stdout.pipe(c.stdin); c.stdin.on('error', () => { }); feeder.on('error', () => { }); } c.stdout.on('data', d => b.push(d)); c.on('error', () => res(null)); c.on('close', () => res(b.length ? Buffer.concat(b) : null)); }); }
const bridgeError = (e) => (String(e).match(/error=(.*)/) || [])[1] || 'The XPression codec stopped unexpectedly.';
function friendly(e) {
  const t = String(e);
  if (/No space left/i.test(t)) return 'The disk is full.';
  if (/Permission denied|Read-only file system/i.test(t)) return 'The app isn’t allowed to write to that folder. Choose another destination.';
  if (/No such file/i.test(t)) return 'The file or destination folder has moved or been unplugged.';
  if (/moov atom not found/i.test(t)) return 'This file was never finished (no index), so it can’t be read.';
  const l = t.split('\n').map(s => s.replace(/^\[[^\]]*\]\s*/, '').trim()).filter(s => s && !/Conversion failed|^Error (opening|while)/i.test(s));
  return l[0] || 'FFmpeg stopped without an explanation.';
}
// Some FFmpeg versions label ProRes 4444 with a key as 24-bit, and players then ignore the key. Set it to 32-bit.
// Finish a ProRes MOV the way Apple's and Adobe's encoders do. FFmpeg leaves the frame rate inside every frame as "unknown" and names itself
// as the maker, and some playout software goes by those rather than by the file's own timing. Only labels change, never pictures.
const RATE_CODE = { 23.976: 1, 24: 2, 25: 3, 29.97: 4, 30: 5, 50: 6, 59.94: 7, 60: 8, 100: 9, 119.88: 10, 120: 11 };
const PRORES = { apco: 'Apple ProRes 422 Proxy', apcs: 'Apple ProRes 422 LT', apcn: 'Apple ProRes 422', apch: 'Apple ProRes 422 HQ', ap4h: 'Apple ProRes 4444', ap4x: 'Apple ProRes 4444 XQ' };
function finishProres(file, rateId) {
  const fd = fs.openSync(file, 'r+');
  try {
    const size = fs.fstatSync(fd).size, rd = (at, n) => { const b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, at); return b; };
    let moovAt = -1, moov = null; for (let a = 0; a + 8 <= size;) { const h = rd(a, 16); let n = h.readUInt32BE(0); if (n === 1) n = Number(h.readBigUInt64BE(8)); if (n === 0) n = size - a; if (n < 8) break; if (h.toString('latin1', 4, 8) === 'moov') { moovAt = a; moov = rd(a, n); break; } a += n; }
    if (!moov) return;
    const kids = (from, to) => { const out = {}; for (let a = from; a + 8 <= to;) { const n = moov.readUInt32BE(a); if (n < 8) break; (out[moov.toString('latin1', a + 4, a + 8)] ||= []).push([a + 8, a + n]); a += n; } return out; };
    for (const [ta, tb] of kids(8, moov.length).trak || []) {
      const md = (kids(ta, tb).mdia || [])[0], mi = md && (kids(...md).minf || [])[0], st = mi && (kids(...mi).stbl || [])[0]; if (!st) continue; const t = kids(...st), e = t.stsd[0][0] + 8, name = PRORES[moov.toString('latin1', e + 4, e + 8)]; if (!name) continue;
      const label = Buffer.alloc(32); label[0] = name.length; label.write(name, 1, 'latin1'); fs.writeSync(fd, Buffer.from('appl'), 0, 4, moovAt + e + 20); fs.writeSync(fd, label, 0, 32, moovAt + e + 50);
      const code = RATE_CODE[rateId]; if (!code) continue;
      const u = (a) => moov.readUInt32BE(a), sz = t.stsz[0][0], fixed = u(sz + 4), count = u(sz + 8), sc = t.stsc[0][0], runs = u(sc + 4), big = !!t.co64, co = (t.co64 || t.stco)[0][0], chunks = u(co + 4);
      let f = 0, run = 0; for (let c = 0; c < chunks && f < count; c++) {
        while (run + 1 < runs && u(sc + 8 + (run + 1) * 12) <= c + 1) run++; let at = big ? Number(moov.readBigUInt64BE(co + 8 + c * 8)) : u(co + 8 + c * 4);
        for (let k = u(sc + 8 + run * 12 + 4); k > 0 && f < count; k--, f++) { const h = rd(at, 22); if (h.toString('latin1', 4, 8) === 'icpf' && !(h[21] & 15)) fs.writeSync(fd, Buffer.from([h[21] | code]), 0, 1, at + 21); at += fixed || u(sz + 12 + f * 4); }
      }
    }
  } finally { fs.closeSync(fd); }
}
function fixAlphaDepth(file) {
  const fd = fs.openSync(file, 'r+');
  try {
    const size = fs.fstatSync(fd).size, h = Buffer.alloc(16); let pos = 0;
    while (pos + 8 <= size) {
      fs.readSync(fd, h, 0, 16, pos); let n = h.readUInt32BE(0); const id = h.toString('latin1', 4, 8); if (n === 1) n = Number(h.readBigUInt64BE(8)); if (n === 0) n = size - pos; if (n < 8) return false;
      if (id === 'moov') { const b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, pos); for (const t of ['ap4h', 'ap4x']) { const i = b.indexOf(t, 0, 'latin1'); if (i > 0) { const at = i + 4 + 8 + 2 + 2 + 12 + 4 + 4 + 8 + 4 + 2 + 32; if (b.readUInt16BE(at) === 24) { const d = Buffer.from([0, 32]); fs.writeSync(fd, d, 0, 2, pos + at); } return true; } } return false; }
      pos += n;
    }
  } finally { fs.closeSync(fd); }
  return false;
}

// ---------------------------------------------------------------- image sequences
const SEQ_EXT = /\.(png|tga|tiff?|dpx|exr|jpe?g|bmp)$/i;
function findSequence(file, names) {        // names: the folder's listing, if the caller already has it
  const dir = path.dirname(file), m = path.basename(file).match(/^(.*?)(\d+)(\.[^.]+)$/); if (!m) return null;
  const [, pre, num, ext] = m, pad = num.length; const set = new Map();
  for (const f of names || fs.readdirSync(dir)) if (f.startsWith(pre) && f.toLowerCase().endsWith(ext.toLowerCase())) { const d = f.slice(pre.length, f.length - ext.length); if (/^\d+$/.test(d) && (d.length === pad || (d.length > pad && !d.startsWith('0')))) set.set(+d, f); }
  let a = +num, b = +num; while (set.has(a - 1)) a--; while (set.has(b + 1)) b++;
  if (b - a < 1) return null;
  const st = fs.statSync(file).size, esc = (s) => s.replace(/%/g, '%%');
  const name = (pre.replace(/[ ._-]+$/, '') || path.basename(dir));
  return { members: Array.from({ length: b - a + 1 }, (_, k) => path.join(dir, set.get(a + k))), pattern: path.join(esc(dir), `${esc(pre)}%0${pad}d${ext}`), start: a, count: b - a + 1, name: `${name}${ext}`, bytes: st * (b - a + 1) };
}
function codecLabel(s, v) {
  const p = String(s.profile || ''), n = s.codec_name;
  const map = { prores: `ProRes ${/^(Proxy|LT|Standard|HQ|4444|XQ|4444XQ)$/.test(p) ? p.replace('Standard', '422').replace('HQ', '422 HQ').replace(/^XQ$/, '4444 XQ') : ''}`, dnxhd: /DNXHR/i.test(p) ? p.replace('DNXHR', 'DNxHR') : 'DNxHD', h264: 'H.264', hevc: 'H.265', mpeg2video: 'MPEG-2', v210: 'v210', rawvideo: 'Uncompressed', qtrle: 'Animation', dvvideo: 'DV', cfhd: 'CineForm', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', targa: 'TGA', png: 'PNG', tiff: 'TIFF', mjpeg: 'JPEG', hap: 'HAP', dpx: 'DPX', exr: 'EXR', gif: 'GIF', ffv1: 'FFV1', utvideo: 'Ut Video' };
  return (v.undecodable === 'xpvc' ? 'XPression XPVC' : map[n] || String(n).toUpperCase()).trim();
}

module.exports = { Engine, findSequence, SEQ_EXT, fixAlphaDepth };
