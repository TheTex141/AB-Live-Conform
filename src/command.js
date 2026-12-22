// Turns (source info + settings) into FFmpeg arguments. Pure functions: nothing here touches the disk.
'use strict';
const F = require('./formats');

const even = (n) => Math.max(2, Math.round(n / 2) * 2);
const fr = (r) => `${r.n}/${r.d}`;

// ---------------------------------------------------------------- time
function parseTime(str, fps) {                     // "90", "1:30", "00:01:30.5", "00:01:30:12" (frames) → seconds, or null
  const t = String(str == null ? '' : str).trim(); if (!t) return null;
  const p = t.split(/[:;]/); if (p.length > 4 || p.some(x => !/^\d+(\.\d+)?$/.test(x))) return null;
  if (p.length === 4) { const f = fps || 25, nom = Math.round(f); return ((+p[0] * 3600 + +p[1] * 60 + +p[2]) * nom + +p[3]) / f; }       // timecode counts frames: at 29.97 that isn't quite clock time
  return p.reduce((a, x) => a * 60 + +x, 0);
}
function shiftTimecode(tc, srcFps, outRate, addSeconds) {     // keep clock time, re-express the frames in the new rate
  const m = String(tc || '').match(/^(\d\d):(\d\d):(\d\d)[:;.](\d\d+)$/); if (!m) return null;
  const nomIn = Math.round(srcFps || outRate.v), nom = Math.round(outRate.v);
  const drop = outRate.d === 1001 && nom % 30 === 0;
  let total = (+m[1] * 3600 + +m[2] * 60 + +m[3]) * nom + Math.round(+m[4] / nomIn * nom + (addSeconds || 0) * (drop ? nom : outRate.v));
  total = ((total % (86400 * nom)) + 86400 * nom) % (86400 * nom);
  let ff = total % nom, s = Math.floor(total / nom); const hh = Math.floor(s / 3600), mm = Math.floor(s / 60) % 60, ss = s % 60;
  if (drop && ss === 0 && mm % 10 && ff < nom / 15) ff = nom / 15;       // frame numbers that don't exist in drop-frame
  const z = (n) => String(n).padStart(2, '0');
  return `${z(hh)}:${z(mm)}:${z(ss)}${drop ? ';' : ':'}${z(ff)}`;
}

// ---------------------------------------------------------------- work out what the finished file will be
function plan(info, raw) {
  const s = F.normalise(raw), notes = [], v = info.video, c = F.C[s.container], vc = F.V[s.vcodec];
  const out = { s, notes, errors: [], container: c };
  const hasV = !!v && s.vcodec !== 'none' && !c.audio;
  out.video = null;
  if (hasV && s.vcodec === 'copy') { out.video = { copy: true, w: v.w, h: v.h, rate: v.rate, interlaced: v.interlaced, label: v.label }; if (v.undecodable === 'xpvc') out.errors.push('Copying XPVC video is not supported. Pick a codec to convert to.'); }
  else if (hasV) {
    // "Smaller files": a 4444 file only earns its size from a key or full-colour (RGB, 4:4:4) pictures. Otherwise 422 HQ is a third smaller with no visible difference (measured: usually closer to the source, never more than 1 dB worse).
    if (s.small && s.vcodec === 'prores' && s.vprofile === '4444' && s.preset !== 'hd-4444' && !v.alpha && /^(yuvj?4(20|22|11)|nv12|nv16|p[02]1[0246]|uyvy|yuyv)/.test(v.pix || '')) { s.vprofile = 'hq'; notes.push('Smaller files: this source has no key and no extra colour for 4444 to hold, so it will be ProRes 422 HQ: about a third smaller, no visible difference.'); }
    const prof = F.profile(s);
    const o = out.video = { pix: prof[2] };
    const srcField = s.srcScan === 'auto' ? v.field : s.srcScan;     // progressive | tff | bff
    const srcInt = srcField !== 'progressive';
    // rate
    let rate = s.fps === 'same' ? v.rate : F.parseRate(s.fps);
    if (!rate) { out.errors.push('That frame rate is not valid.'); rate = v.rate; }
    let wantInt = s.scan === 'same' ? srcInt : s.scan !== 'progressive';
    // "50" from an interlaced source means 50 full frames, unless interlaced was asked for (or the codec's 1080 format can't run that fast)
    if (s.scan === 'same' && srcInt && s.fps !== 'same' && rate.v > 31 && !/^(xdcam|avci|dv)$/.test(s.vcodec)) wantInt = false;
    if (s.vcodec === 'prores' && s.encoder !== 'cpu' && wantInt) { s.encoder = 'cpu'; notes.push('Interlaced ProRes needs the processor encoder, so that will be used.'); }
    if (wantInt && (!vc.interlace || s.encoder !== 'cpu' && vc.hw)) { wantInt = false; if (s.scan !== 'same' || srcInt) notes.push(`${vc.hw && s.encoder !== 'cpu' ? 'The graphics-card encoder' : vc.name} is progressive only, so the picture will be deinterlaced.`); }
    if (wantInt && rate.v > 31) rate = F.snapRate(rate.n, rate.d * 2);          // 1080i50 = 25 frames, 50 fields
    o.field = !wantInt ? 'progressive' : s.scan === 'same' ? srcField : s.scan;
    // size
    const srcDar = v.w * (v.sar || 1) / v.h;
    let W, H, dar;
    const sz = F.SIZES.find(x => x.id === s.size);
    if (s.size === 'same' || !sz) { W = v.w; H = v.h; dar = srcDar; }
    else if (s.size === 'custom') { W = +s.w || v.w; H = +s.h || v.h; dar = W / H; }
    else { W = sz.w; H = sz.h; dar = sz.dar || W / H; }
    // ---- codecs that only exist at certain sizes and rates
    const force = (w, h, why) => { if (W !== w || H !== h) { if (why) notes.push(why); W = w; H = h; } };
    const id = rate.id;
    if (s.vcodec === 'xdcam' || s.vcodec === 'avci') {
      const n = vc.name.replace(/ \(.*/, '');
      const hd720 = H === 720 && !wantInt && ['50', '59.94'].includes(id), thin = s.vcodec === 'avci' && s.vprofile === '50';
      if (hd720) { W = thin ? 960 : 1280; dar = 16 / 9; }
      else {
        if (thin) force(1440, 1080); else force(1920, 1080, `${n} is a 1920 × 1080 format, so the picture will be resized to fit.`);
        dar = 16 / 9;
        const ok = ['23.976', '25', '29.97'];
        if (!ok.includes(id)) { const near = rate.v < 24.5 ? '23.976' : rate.d === 1 && rate.v % 25 === 0 ? '25' : '29.97'; notes.push(`${n} at 1080 runs at 23.976, 25 or 29.97, so this will be ${near}.`); rate = F.rateById(near); }
      }
    }
    if (s.vcodec === 'dv') {
      const pal = rate.d === 1 && rate.v % 25 === 0 || rate.id === '24';
      if (s.vprofile === 'dvcprohd') {
        if (H === 720 && !wantInt) { force(960, 720); rate = F.rateById(pal ? '50' : '59.94'); }
        else { force(pal ? 1440 : 1280, 1080); rate = F.rateById(pal ? '25' : '29.97'); if (!wantInt) { o.field = 'tff'; o.psf = true; notes.push('DVCPRO HD 1080 is an interlaced format, so progressive pictures are carried inside it (PsF).'); } }
        dar = 16 / 9;
      } else {
        force(720, pal ? 576 : 480, 'DV is standard definition, so the picture will be scaled down.'); rate = F.rateById(pal ? '25' : '29.97');
        if (Math.abs(dar - 4 / 3) > 0.05) dar = 16 / 9;
        o.field = 'bff'; if (!wantInt) o.psf = true;
        o.pix = s.vprofile === 'dv25' ? (pal ? 'yuv420p' : 'yuv411p') : 'yuv422p';
      }
    }
    if (s.vcodec === 'dnx') {
      o.dnx = dnxMode(s.vprofile, W, H, rate, wantInt);
      if (!o.dnx.kbps && wantInt) { o.field = 'progressive'; wantInt = false; notes.push('DNxHR is progressive only, so the picture will be deinterlaced.'); }
      if (s.vprofile === '444' && !o.dnx.kbps && H < 1080) notes.push('444 will use DNxHR 444.');
    }
    if (s.vcodec === 'hap') { if (W % 4 || H % 4) force(Math.ceil(W / 4) * 4, Math.ceil(H / 4) * 4, 'HAP needs sizes divisible by 4, so the frame will be padded slightly.'); }
    if (s.vcodec === 'cineform') { W = Math.round(W / 16) * 16; if (H % 8 && H !== 1080) H = Math.round(H / 8) * 8; }
    if (s.vcodec === 'xpvc') W = Math.ceil(W / 4) * 4;
    W = even(W); H = /420/.test(o.pix) || o.field !== 'progressive' ? even(H) : Math.round(H);
    if (s.vcodec === 'mpeg2' && ![23.976, 24, 25, 29.97, 30, 50, 59.94, 60].some(x => Math.abs(x - rate.v) < 0.01)) { rate = F.rateById(rate.v > 40 ? '50' : '25'); notes.push(`MPEG-2 doesn't support that frame rate, so this will be ${rate.id}.`); }
    if (s.vcodec === 'h264' && s.vprofile === '42210' && s.container === 'mov' && o.field !== 'progressive') out.errors.push('Interlaced 10-bit 4:2:2 H.264 doesn’t play back from a .mov. Choose MP4 or Matroska as the container, or ProRes.');
    o.w = W; o.h = H; o.rate = rate; o.interlaced = o.field !== 'progressive'; o.sar = dar * H / W; o.srcField = srcField; o.srcInt = srcInt; o.srcDar = srcDar; o.dar = dar;
    if (Math.abs(o.sar - 1) < 0.002) o.sar = 1;
    // key
    const can = !!prof[3] && !(s.vcodec === 'vp9' && s.container === 'mp4');      // players only honour VP9 transparency in WebM/Matroska
    o.alpha = 'none';
    if (v.alpha) {
      if (s.alpha === 'pair') o.alpha = 'pair';
      else if (s.alpha === 'flat') o.alpha = 'flat';
      else if (can) o.alpha = 'keep';
      else { o.alpha = 'flat'; notes.push(`${vc.name} ${prof[1]} can't carry a key, so transparent areas will be black. Pick a fill + key format to keep it.`); }
    } else if (s.alpha === 'pair') notes.push('This source has no key, so only one file will be made.');
    if (s.vcodec === 'prores' && s.encoder === 'videotoolbox') o.pix = o.alpha === 'keep' ? 'ayuv64le' : /4444/.test(s.vprofile) ? 'p410le' : 'p210le';      // what Apple's encoder takes
    // frame rate method
    o.ratio = rate.v / v.rate.v; o.speed = s.fpsMethod === 'conform' && Math.abs(o.ratio - 1) > 1e-6 ? o.ratio : 1;
    o.through = srcInt && o.interlaced && H === v.h && (Math.abs(o.ratio - 1) < 1e-6 || o.speed !== 1);      // fields can pass straight through
    if (s.vcodec === 'h264' && s.vprofile !== '420' && s.encoder !== 'cpu') { notes.push('10-bit H.264 needs the processor encoder, so that will be used.'); s.encoder = 'cpu'; }
    if (s.vcodec === 'h265' && s.vprofile === '42210' && s.encoder !== 'cpu') { notes.push('10-bit 4:2:2 H.265 needs the processor encoder, so that will be used.'); s.encoder = 'cpu'; }
    if (v.hdr && s.color !== 'sdr' && !/10|12|16|64|48/.test(o.pix)) notes.push('This is an HDR source going to an 8-bit format. Set colour to “Convert HDR to SDR”.');
    if (s.fpsMethod === 'motion' && Math.abs(o.ratio - 1) > 1e-6) notes.push('Motion-compensated conversion is slow: expect several times the clip length.');
  }
  if (out.video && s.container === 'seq') notes.push(`Picture files don’t store a frame rate. When you import this folder, set it to ${out.video.rate.id} fps, or the program will assume its own rate.`);
  // audio
  out.audio = [];
  const tracks = info.audio || [];
  if (s.acodec !== 'none' && tracks.length) {
    const pick = s.tracks === 'all' ? tracks : s.tracks === 'first' ? tracks.slice(0, 1) : tracks.filter(t => String(t.n) === String(s.tracks));
    const single = c.audio && !['mka', 'm4a'].includes(s.container) || s.vcodec === 'xpvc' || s.container === 'seq' || s.container === 'gif';
    const use = single || (c.audio) ? pick.slice(0, 1) : pick;
    if (use.length < pick.length) notes.push(`${vc.native ? 'XPression AVI' : c.name} holds one audio track, so the first is used.`);
    const ac = F.A[s.acodec];
    out.copyAudio = s.acodec === 'copy';
    if (out.copyAudio && out.video && out.video.speed !== 1 && !out.video.copy) notes.push('Copied audio cannot follow a speed change. Pick an audio codec instead.');
    for (const t of use) {
      let ch = s.channels === 'same' ? t.channels : +s.channels;
      if (ac.max && ch > ac.max) { notes.push(`${ac.name} carries up to ${ac.max} channels.`); ch = ac.max; }
      out.audio.push({ src: t.n, inCh: t.channels, layout: t.layout || '', ch, rate: ac.rate || +s.arate || t.rate || 48000 });
    }
  }
  if (!out.copyAudio && (s.loudness !== 'off' || ceiling(s) != null)) for (const t of out.audio) if (byPair(t)) { notes.push(`The sound has ${t.inCh} channels with no surround layout, so its level is measured on channels 1 and 2 (normally the main mix) and the same change is made to all ${t.ch}.`); break; }
  if (out.audio.length && out.copyAudio && (s.loudness !== 'off' || ceiling(s) != null)) notes.push('Copied audio can’t be normalised. Pick an audio codec on the Audio tab instead.');
  if (s.loudness === 'custom' && !(+s.loudT >= -60 && +s.loudT <= -5)) out.errors.push('The loudness target must be between −60 and −5 LUFS.');
  if (!out.video && !out.audio.length) out.errors.push(v && !c.audio ? 'Nothing to export: video and audio are both off.' : 'There is no audio in this file to convert.');
  // trim
  const sf = v ? v.rate.v : 25;
  out.start = parseTime(s.inT, sf) || 0; const e = parseTime(s.outT, sf);
  if (s.inT && parseTime(s.inT, sf) == null) out.errors.push('The in point is not a valid time.');
  if (s.outT && e == null) out.errors.push('The out point is not a valid time.');
  if (e != null && e <= out.start) out.errors.push('The out point is before the in point.');
  out.dur = Math.max(0, (e != null ? Math.min(e, info.duration || e) : info.duration || 0) - out.start); out.end = e;
  out.outDur = out.video && out.video.speed ? out.dur / out.video.speed : out.dur;
  // key work. "premult" and "edges" depend on what is in the pictures, so the engine looks first and then says do or don't (s.keyed).
  const k = out.video && !out.video.copy && /keep|pair/.test(out.video.alpha) ? s.keyed || {} : null, one = k && 1 / out.video.rate.v;
  out.key = { premult: !!k && (s.fill === 'force' || !!k.premult), stray: !!k && s.stray, head: k && k.head ? one : 0, tail: k && k.tail ? one : 0 };
  out.outDur += out.key.head + out.key.tail;
  if (out.video && !info.video.alpha && (s.fill !== 'asis' || s.edges)) notes.push('This source has no key, so there is nothing to premultiply.');
  else if (out.video && s.fill !== 'asis' && out.video.alpha === 'none') notes.push('The key settings aren’t used with this output.');
  out.native = s.vcodec === 'xpvc' && !!out.video;
  return out;
}

// DNxHD only exists at set sizes/rates/bitrates. Everything else is DNxHR.
function dnxMode(p, w, h, rate, int) {
  const r = ['23.976', '24', '25', '29.97', '30', '50', '59.94', '60'].indexOf(rate.id);
  const hr = { profile: { lb: 'dnxhr_lb', sq: 'dnxhr_sq', hq: 'dnxhr_hq', hqx: 'dnxhr_hqx', '444': 'dnxhr_444' }[p], name: { lb: 'DNxHR LB', sq: 'DNxHR SQ', hq: 'DNxHR HQ', hqx: 'DNxHR HQX', '444': 'DNxHR 444' }[p] };
  let t = null;
  if (w === 1920 && h === 1080) {
    if (int) t = ({ sq: [0, 0, 120, 145, 145], hq: [0, 0, 185, 220, 220], hqx: [0, 0, 185, 220, 220] })[p];
    else t = ({ lb: [36, 36, 36, 45, 45, 75, 90, 90], sq: [115, 115, 120, 145, 145, 240, 290, 290], hq: [175, 175, 185, 220, 220, 365, 440, 440], hqx: [175, 175, 185, 220, 220, 365, 440, 440] })[p];
  } else if (w === 1280 && h === 720 && !int) t = ({ sq: [60, 60, 60, 75, 75, 120, 145, 145], hq: [90, 90, 90, 110, 110, 180, 220, 220], hqx: [90, 90, 90, 110, 110, 180, 220, 220] })[p];
  const k = t && r >= 0 && t[r]; if (!k) return hr;
  return { kbps: k, name: `DNxHD ${k}${p === 'hqx' ? 'x' : ''}` };
}

// ---------------------------------------------------------------- video filters
const isRGB = (pf) => /^(bgra|bgr|rgb|rgba|argb|abgr|gbr|pal8|monob|monow|gray)/.test(pf || '');
function matrixOf(name, h) { return ({ bt709: 'bt709', smpte170m: 'smpte170m', bt470bg: 'bt470bg', bt2020nc: 'bt2020', bt2020c: 'bt2020', smpte240m: 'smpte240m', fcc: 'fcc' })[name] || (h >= 720 ? 'bt709' : 'smpte170m'); }

function videoFilters(info, p, part, caps) {          // part: 'key' renders the key of a fill/key pair
  const v = info.video, o = p.video, s = p.s, f = [];
  const rgbOut = isRGB(o.pix), rgbIn = isRGB(v.pix);
  const keep = o.alpha === 'keep', aSrc = v.alpha;
  const deep = /1[0246]|p9|48|64|f32/.test(v.pix || '') || /1[0246]le|1[0246]be|64/.test(o.pix);
  let inMat = matrixOf(v.matrix, v.h), outMat = v.hdr && s.color !== 'sdr' ? 'bt2020' : o.h >= 720 || o.w >= 1280 ? 'bt709' : 'smpte170m';
  if (s.srcScan !== 'auto') f.push(`setfield=${s.srcScan === 'progressive' ? 'prog' : s.srcScan}`);
  if (part === 'key') { f.push('alphaextract'); }
  // deinterlace only when fields can't be carried through
  let cur = v.rate, fields = false;
  if (o.srcInt && !o.through) {
    const wantFields = o.interlaced || o.rate.v > v.rate.v * 1.5 || s.fpsMethod === 'motion' || s.fpsMethod === 'blend';
    if (aSrc && part !== 'key' && keep) f.push('format=' + (deep ? 'yuva444p10le' : 'yuva444p'));
    f.push(`${s.deint}=mode=${wantFields ? 'send_field' : 'send_frame'}:parity=${o.srcField}:deint=all`);
    if (wantFields) { fields = true; cur = F.snapRate(v.rate.n * 2, v.rate.d); }
  }
  // HDR to SDR
  if (v.hdr && s.color === 'sdr' && part !== 'key' && (!caps || caps.filters.has('zscale'))) {
    f.push(`zscale=tin=${v.transfer === 'arib-std-b67' ? 'arib-std-b67' : 'smpte2084'}:min=2020_ncl:pin=2020:rin=tv:t=linear:npl=100,format=gbrpf32le,zscale=p=709,tonemap=hable:desat=0,zscale=t=709:m=709:p=709:r=tv,format=yuv444p10le`);
    inMat = 'bt709';
  }
  // frame rate. Interlaced output is built from twice as many pictures as it has frames.
  const building = o.interlaced && !o.through && !o.psf;
  const target = building ? { n: o.rate.n * 2, d: o.rate.d } : o.rate;
  if (o.speed !== 1) f.push(`setpts=(PTS-STARTPTS)/${(o.ratio).toFixed(10)}`);
  const changing = Math.abs(target.n / target.d - cur.v * (o.speed !== 1 ? o.ratio : 1)) > 1e-4;
  const alphaNow = aSrc && keep && part !== 'key';
  if (changing && o.speed === 1 && s.fpsMethod === 'blend') {
    if (alphaNow) f.push('format=yuva444p', ...interp(`minterpolate=fps=${fr(target)}:mi_mode=blend`, p));
    else f.push(`fps=${fr(cur)}`, `format=${deep ? 'yuv422p10le' : 'yuv444p'}`, `framerate=fps=${fr(target)}:interp_start=0:interp_end=255:scene=8.2`);
  } else if (changing && o.speed === 1 && s.fpsMethod === 'motion') {
    f.push(`fps=${fr(cur)}`, `format=${alphaNow ? 'yuva444p' : 'yuv444p'}`, ...interp(`minterpolate=fps=${fr(target)}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1`, p));
  } else if (!o.through) f.push(`fps=${fr(target)}`);
  // any YUV conversions above (from an RGB source) used FFmpeg's default matrix; be explicit by converting RGB first
  if (rgbIn && f.some(x => /^format=yuv/.test(x))) { f.splice(f.findIndex(x => /^format=yuv/.test(x)), 0, `scale=out_color_matrix=${outMat}:out_range=tv`); inMat = outMat; }
  const yuvNow = !rgbIn || f.some(x => /format=yuv/.test(x));
  // size
  const resized = o.w !== v.w || o.h !== v.h || Math.abs(o.dar - o.srcDar) > 0.01;
  const cols = [];
  if (yuvNow && part !== 'key') cols.push(`in_color_matrix=${inMat}`);
  if (!rgbOut && part !== 'key') cols.push(`out_color_matrix=${outMat}`, `out_range=${/^yuvj/.test(o.pix) ? 'pc' : 'tv'}`);
  if (rgbOut && part !== 'key') cols.push('out_range=pc');
  if (part === 'key') cols.push('in_range=pc', rgbOut ? 'out_range=pc' : 'out_range=tv');
  const flags = 'flags=lanczos+accurate_rnd+full_chroma_int' + (o.through && o.interlaced ? ':interl=1' : '');
  let w = o.w, h = o.h, after = null;
  if (resized && s.fit !== 'stretch' && Math.abs(o.dar - o.srcDar) > 0.01) {
    const wide = o.srcDar > o.dar, pad = s.fit === 'pad';
    if (wide === pad) h = even(o.h * o.dar / o.srcDar); else w = even(o.w * o.srcDar / o.dar);
    after = pad ? `pad=${o.w}:${o.h}:(ow-iw)/2:(oh-ih)/2:color=${keep && part !== 'key' ? 'black@0' : 'black'}` : `crop=${o.w}:${o.h}`;
  }
  // transparency that the target can't hold is composited over black (in RGB, before any colour conversion)
  if (aSrc && o.alpha === 'flat' && part !== 'key') { f.push(`format=${deep ? 'gbrap10le' : 'gbrap'}`, 'premultiply=inplace=1', `format=${deep ? 'gbrp10le' : 'gbrp'}`); const i = cols.findIndex(x => x.startsWith('in_color_matrix')); if (i >= 0) { f.splice(f.length - 3, 0, `scale=in_color_matrix=${inMat}`); cols.splice(i, 1); } }
  // premultiply the fill by the key, and/or clear colour where the key is fully transparent. Done in deep RGB, with the key left alone.
  if (aSrc && part !== 'key' && (p.key.premult || p.key.stray) && o.alpha !== 'flat') {
    const i = cols.findIndex(x => x.startsWith('in_color_matrix')); if (i >= 0) { f.push(`scale=in_color_matrix=${inMat}`); cols.splice(i, 1); }
    f.push('format=gbrap16le'); if (p.key.premult) f.push('premultiply=inplace=1');
    else f.push("split=3[ks][kz][km];[kz]lutrgb=r=0:g=0:b=0:a=0[k0];[km]colorchannelmixer=rr=0:gg=0:bb=0:ra=1:ga=1:ba=1,lutrgb=r='if(gt(val,130),65535,0)':g='if(gt(val,130),65535,0)':b='if(gt(val,130),65535,0)':a='if(gt(val,130),65535,0)',colorchannelmixer=rr=2:gg=2:bb=2:aa=2[k1];[k0][ks][k1]maskedmerge");
  }
  // already exactly what the encoder wants? Then don't push every pixel through the scaler for nothing
  const same = !resized && !rgbIn && !rgbOut && !part && v.pix === o.pix && !/^yuvj/.test(v.pix) && v.range !== 'pc' && inMat === outMat && !(caps && caps.hwdec) && !f.some(x => /^(format|scale|zscale)=/.test(x));
  if (!same) f.push(`scale=${w}:${h}:${flags}${cols.length ? ':' + cols.join(':') : ''}`);
  const outPix = o.pix === 'pal8' ? 'rgb24' : o.pix === 'dv' ? 'yuv420p' : o.pix;
  f.push(`format=${outPix}`);
  if (after) f.push(after);
  f.push(`setsar=${o.sar === 1 ? 1 : ratio(o.sar)}`);
  if (building) {
    const planar = /^yuva?4/.test(outPix) && !/16/.test(outPix);
    // weave pairs of pictures into fields, with a light vertical filter to stop interlace twitter.
    // Packed/RGB formats are woven as planar RGB-safe data without the filter, so no colour conversion happens here.
    const mode = `tinterlace=mode=${o.field === 'bff' ? 'interleave_bottom' : 'interleave_top'}`;
    if (planar) f.push(`${mode}:flags=vlpf`);
    else f.push(...weavePacked(o.field, outPix));
    f.push(`setfield=${o.field}`);
  } else if (o.interlaced) {
    if (o.through && o.srcField !== o.field) f.push(`fieldorder=${o.field}`);
    f.push(`setfield=${o.field}`);
  } else f.push('setfield=prog');
  if (/^(p[24]10|ayuv64)le$/.test(outPix)) f.push(`format=${outPix}`);             // adding bars can change the layout
  if (p.key.head || p.key.tail) f.push(`tpad=start=${p.key.head ? 1 : 0}:stop=${p.key.tail ? 1 : 0}:color=black@0`, `setfield=${o.interlaced ? o.field : 'prog'}`, `format=${outPix}`);      // an empty frame at either end
  if (s.vcodec === 'uncompressed' && s.container === 'avi' && /bgr/.test(s.vprofile)) f.push('vflip');      // these AVIs store the bottom line first (the header says so)
  if (o.pix === 'pal8') f.push('split[ga][gb];[ga]palettegen=stats_mode=diff[gp];[gb][gp]paletteuse=dither=sierra2_4a');
  return f.join(',');
}
// the interpolator swallows the last few frames, so feed it some spare ones and cut back to length
const interp = (f, p) => ['tpad=stop_mode=clone:stop=4', f, ...(p.dur ? [`trim=duration=${p.dur.toFixed(6)}`] : [])];
// tinterlace only takes planar YUV, so for RGB/packed output weave with separatefields + select + weave
function weavePacked(field) { return ['setfield=tff', 'separatefields', `select='${field === 'bff' ? 'eq(mod(n\\,4)\\,1)+eq(mod(n\\,4)\\,2)' : 'eq(mod(n\\,4)\\,0)+eq(mod(n\\,4)\\,3)'}'`, `setfield=${field}`, `weave=first_field=${field === 'bff' ? 'bottom' : 'top'}`]; }
function ratio(x) { let best = [1, 1], err = 1e9; for (let d = 1; d < 200; d++) { const n = Math.round(x * d), e = Math.abs(n / d - x); if (e < err - 1e-6) { err = e; best = [n, d]; } } return best.join('/'); }

// ---------------------------------------------------------------- encoder arguments
function videoEncoder(p, caps, info) {
  const s = p.s, o = p.video, vc = F.V[s.vcodec], a = [], int = o.interlaced && !o.psf, gop = Math.max(1, Math.round(o.rate.v));
  const rate = () => [`-b:v`, `${s.kbps}k`, '-maxrate', `${Math.round(s.kbps * 1.5)}k`, '-bufsize', `${s.kbps * 2}k`];
  switch (s.vcodec) {
    case 'prores':
      if (s.encoder === 'videotoolbox') { a.push('-c:v', 'prores_videotoolbox', '-profile:v', { proxy: 'proxy', lt: 'lt', '422': 'standard', hq: 'hq', '4444': '4444', '4444xq': 'xq' }[s.vprofile], '-allow_sw', 1); break; }
      a.push('-c:v', 'prores_ks', '-profile:v', { proxy: 0, lt: 1, '422': 2, hq: 3, '4444': 4, '4444xq': 5 }[s.vprofile], '-vendor', 'apl0'); if (/4444/.test(s.vprofile)) a.push('-alpha_bits', o.alpha === 'keep' ? 16 : 0); if (int) a.push('-flags', '+ildct'); break;
    case 'dnx': a.push('-c:v', 'dnxhd'); if (o.dnx.kbps) a.push('-b:v', `${o.dnx.kbps}M`); else a.push('-profile:v', o.dnx.profile); if (int) a.push('-flags', '+ildct'); break;
    case 'uncompressed':
      if (s.vprofile === 'v210') a.push('-c:v', 'v210'); else if (s.vprofile === 'r210') a.push('-c:v', 'r210'); else a.push('-c:v', 'rawvideo');
      if (s.vprofile === 'uyvy') a.push('-tag:v', s.container === 'mov' ? '2vuy' : 'UYVY');
      if (s.container === 'avi' && /bgr/.test(s.vprofile)) a.push('-flipped_raw_rgb', 1);
      break;
    case 'cineform': a.push('-c:v', 'cfhd', '-quality', 'film2'); break;
    case 'h264': case 'h265': {
      const hevc = s.vcodec === 'h265', k = s.encoder;
      const q = s.rateMode === 'quality';
      if (k === 'cpu') {
        a.push('-c:v', vc.enc, '-preset', s.speed); if (q) a.push('-crf', s.crf); else a.push(...rate());
        if (!hevc) { a.push('-profile:v', { '420': 'high', '42010': 'high10', '42210': 'high422' }[s.vprofile], '-g', gop * 2); if (int) a.push('-flags', '+ildct+ilme', '-x264-params', `${o.field}=1`); }
        else a.push('-x265-params', 'log-level=error', '-g', gop * 2);
      } else {
        a.push('-c:v', `${hevc ? 'hevc' : 'h264'}_${k}`);
        if (k === 'videotoolbox') a.push(...(q ? ['-q:v', Math.round(100 - s.crf * 1.6)] : ['-b:v', `${s.kbps}k`]), '-allow_sw', 1);
        if (k === 'nvenc') a.push('-preset', 'p5', ...(q ? ['-rc', 'vbr', '-cq', s.crf, '-b:v', 0] : rate()));
        if (k === 'qsv') a.push(...(q ? ['-global_quality', s.crf] : rate()));
        if (k === 'amf') a.push('-quality', 'quality', ...(q ? ['-rc', 'cqp', '-qp_i', s.crf, '-qp_p', s.crf] : rate()));
        a.push('-g', gop * 2); if (hevc && o.pix === 'yuv420p10le') a.push('-profile:v', 'main10');
      }
      if (hevc && /mov|mp4/.test(s.container)) a.push('-tag:v', 'hvc1');
      break;
    }
    case 'av1':
      if (caps && !caps.encoders.has('libsvtav1') && caps.encoders.has('libaom-av1')) { a.push('-c:v', 'libaom-av1', '-cpu-used', 6, '-row-mt', 1, ...(s.rateMode === 'quality' ? ['-crf', s.crf, '-b:v', 0] : ['-b:v', `${s.kbps}k`]), '-g', gop * 4); break; }
      a.push('-c:v', 'libsvtav1', '-preset', 7); if (s.rateMode === 'quality') a.push('-crf', s.crf); else a.push('-b:v', `${s.kbps}k`); a.push('-g', gop * 4); break;
    case 'vp9': a.push('-c:v', 'libvpx-vp9', '-row-mt', 1, '-deadline', 'good', '-cpu-used', 3); if (s.rateMode === 'quality') a.push('-crf', s.crf, '-b:v', 0); else a.push('-b:v', `${s.kbps}k`); if (o.alpha === 'keep') a.push('-auto-alt-ref', 0, '-metadata:s:v:0', 'alpha_mode=1'); break;
    case 'xdcam': a.push('-c:v', 'mpeg2video', '-profile:v', 0, '-level:v', 2, '-b:v', '50M', '-minrate', '50M', '-maxrate', '50M', '-bufsize', 36408333, '-g', o.rate.v > 26 ? 15 : 12, '-bf', 2, '-dc', 10, '-intra_vlc', 1, '-non_linear_quant', 1, '-qmin', 1, '-qmax', 12, '-sc_threshold', 1000000000, '-rc_max_vbv_use', 1, '-rc_min_vbv_use', 1, '-lmin', '1*QP2LAMBDA'); if (int) a.push('-flags', '+ildct+ilme', '-top', 1); if (caps && caps.v60) a.push('-mbd', 2); break;      // FFmpeg 6.0 on Macs smears fast movement without it
    case 'avci': a.push('-c:v', 'libx264', '-avcintra-class', s.vprofile, '-preset', 'medium'); if (int) a.push('-flags', '+ildct+ilme', '-x264-params', 'tff=1'); break;
    case 'dv': a.push('-c:v', 'dvvideo'); break;
    case 'mpeg2': a.push('-c:v', 'mpeg2video', ...rate(), '-g', o.rate.v > 26 ? 15 : 12, '-bf', 2); if (int) a.push('-flags', '+ildct+ilme'); if (caps && caps.v60) a.push('-mbd', 2); break;
    case 'hap': a.push('-c:v', 'hap', '-format', s.vprofile); break;
    case 'pngv': case 's_png': a.push('-c:v', 'png', '-compression_level', s.small ? 6 : 1, '-pred', s.small && !info.video.alpha ? 'none' : 'up'); break;      // lossless either way; twice as fast, and smaller for graphics
    case 'qtrle': case 'utvideo': case 'gif': a.push('-c:v', vc.enc); break;
    case 'ffv1': a.push('-c:v', 'ffv1', '-level', 3, '-g', 1, '-slices', 16, '-slicecrc', 1); break;
    case 'mjpeg': a.push('-c:v', 'mjpeg', '-q:v', 2); break;
    case 's_jpg': a.push('-c:v', 'mjpeg', '-q:v', 1, '-qmin', 1); break;
    case 's_tiff': a.push('-c:v', 'tiff', ...(s.small ? ['-compression_algo', 'deflate'] : [])); break;
    case 's_tga': a.push('-c:v', 'targa', '-rle', 0); break;
    default: a.push('-c:v', vc.enc);
  }
  if (int && s.vcodec !== 'dv') a.push('-field_order', o.field === 'bff' ? 'bb' : 'tt');
  if (!isRGB(o.pix) && s.vcodec !== 'dv' && !/^s_/.test(s.vcodec)) {
    const hdr = info.video.hdr && s.color !== 'sdr';
    const hd = o.h >= 720 || o.w >= 1280, pal = Math.abs(o.rate.v % 25) < 0.01;
    const tags = hdr ? ['bt2020', info.video.transfer, 'bt2020nc'] : hd ? ['bt709', 'bt709', 'bt709'] : pal ? ['bt470bg', 'bt709', 'smpte170m'] : ['smpte170m', 'bt709', 'smpte170m'];
    a.push('-color_primaries', tags[0], '-color_trc', tags[1], '-colorspace', tags[2]); if (!/^yuvj/.test(o.pix)) a.push('-color_range', 'tv');
  }
  return a;
}

// ---------------------------------------------------------------- audio: returns { graph, maps, args }
function audioGraph(info, p, measured, input) {
  const s = p.s, graph = [], maps = [], args = [], ac = F.A[s.acodec];
  if (!p.audio.length) return { graph, maps, args: ['-an'] };
  if (p.copyAudio) { for (const t of p.audio) maps.push(`${input}:a:${t.src}`); return { graph, maps, args: ['-c:a', 'copy'] }; }
  p.audio.forEach((t, i) => {
    const pre = audioPre(p, t);
    const m = measured && measured[i];
    pre.push(...levelFilters(s, m ? m.gain : +s.gain || 0, m ? m.limit : ceiling(s) != null, t.rate));
    // FFmpeg 6.0 (the Mac build) can lose track of the channel layout here, so state it either side of the resampler
    const lay = (m || ceiling(s) != null) && { 1: 'mono', 2: 'stereo', 3: '2.1', 4: '4.0', 5: '5.0', 6: '5.1', 7: '6.1', 8: '7.1', 16: 'hexadecagonal' }[t.ch];
    if (lay) pre.push(`aformat=channel_layouts=${lay}`);
    pre.push(`aresample=${t.rate}:async=1:first_pts=0`);
    if (lay) pre.push(`aformat=channel_layouts=${lay}`);
    const head = `[${input}:a:${t.src}]${pre.join(',')}`;
    if (s.split === 'mono' && t.ch > 1) {
      graph.push(`${head},asplit=${t.ch}${Array.from({ length: t.ch }, (_, c) => `[s${i}_${c}]`).join('')}`);
      for (let c = 0; c < t.ch; c++) { graph.push(`[s${i}_${c}]pan=mono|c0=c${c}[a${i}_${c}]`); maps.push(`[a${i}_${c}]`); }
    } else { graph.push(`${head}[a${i}]`); maps.push(`[a${i}]`); }
  });
  let enc = ac.enc; if (s.container === 'aiff') enc = enc.replace('le', 'be');
  args.push('-c:a', enc); if (ac.kbps) args.push('-b:a', `${+s.akbps || ac.kbps}k`); if (enc === 'libopus' && p.audio.some(t => t.ch > 2)) args.push('-mapping_family', 1);
  return { graph, maps, args };
}
// ---- levels. One steady gain per track, with a true-peak limiter after it only when something would go over the maximum.
const targetLUFS = (s) => s.loudness === 'custom' ? +s.loudT : /^-\d/.test(s.loudness) ? +s.loudness : null;
function ceiling(s) {                               // the most the sound may reach, in dBTP (null = no limit)
  const v = s.maxPeak === '' || s.maxPeak == null ? null : Math.max(-20, Math.min(0, +s.maxPeak));
  return v != null && !isNaN(v) ? v : s.loudness === 'off' ? null : s.loudness === '-24' ? -2 : -1;
}
function levelFilters(s, gain, limit, rate) {
  const f = []; if (Math.abs(gain) > 0.001) f.push(`volume=${gain.toFixed(3)}dB`);
  // oversampled, so peaks between samples are caught too; 0.15 dB in hand for resampling back down
  if (limit) f.push(`aresample=${rate * 4}`, `alimiter=limit=${Math.pow(10, (ceiling(s) - 0.15) / 20).toFixed(6)}:attack=5:release=80:level=0:latency=1`);
  return f;
}
// what gain a track needs, from its measured loudness and true peak
function solveGain(s, m) {
  const t = targetLUFS(s), c = ceiling(s), trim = +s.gain || 0;
  const gain = (s.loudness === 'peak' ? c - m.tp : t != null ? t - m.i : 0) + trim;
  return { gain, limit: c != null && m.tp + gain > c + 0.01 };
}
// More than two channels that aren't a surround layout (broadcast splits: mix, commentary, effects…) are measured on 1 and 2 only.
// Adding all ten together would overstate the level, and FFmpeg's loudness meter refuses channels it can't name.
const SURROUND = /^(5\.1|5\.1\(side\)|7\.1|7\.1\(wide\)|7\.1\(wide-side\)|quad|quad\(side\)|2\.1|3\.0|4\.0|5\.0|5\.0\(side\)|6\.1|hexagonal)$/;
const byPair = (t) => t.ch > 2 && !SURROUND.test(t.layout || '');
function audioPre(p, t) {
  const pre = [];
  const sp = p.video && p.video.speed || 1;
  if (sp !== 1) pre.push(`atempo=${sp.toFixed(8)}`);
  if (t.ch !== t.inCh) {
    if (t.ch === 1) pre.push(t.inCh === 2 ? 'pan=mono|c0=0.5*c0+0.5*c1' : 'aformat=channel_layouts=mono');
    else if (t.ch > t.inCh) pre.push(`pan=${LAYOUT(t.ch)}|${Array.from({ length: t.ch }, (_, c) => c < t.inCh ? `c${c}=c${c}` : t.inCh === 1 && c === 1 ? 'c1=c0' : `c${c}=0*c0`).join('|')}`);
    else pre.push(`aformat=channel_layouts=${LAYOUT(t.ch)}`);
  }
  if (p.key && p.key.head) pre.push(`adelay=${(p.key.head * 1000).toFixed(4)}:all=1`);      // stay in sync with added frames
  if (p.key && p.key.tail) pre.push(`apad=pad_dur=${p.key.tail.toFixed(6)}`);
  return pre;
}
const LAYOUT = (n) => ({ 1: 'mono', 2: 'stereo', 6: '5.1', 8: '7.1', 16: 'hexadecagonal' })[n] || `${n} channels`;

// ---------------------------------------------------------------- whole command lines
function inputArgs(info, p, opts = {}) {
  const a = [], v = info.video;
  const us = (t) => (Math.floor(t * 1e6 + 1e-3) / 1e6).toFixed(6);            // never round up past the frame
  if (p.start) a.push('-ss', us(p.start));
  if (p.end != null) a.push('-to', us(p.end));
  if (info.sequence) a.push('-framerate', fr(v.rate), '-start_number', info.sequence.start);
  if (v && v.alpha && !opts.noVideo) { if (v.codec === 'vp9') a.push('-c:v', 'libvpx-vp9'); if (v.codec === 'vp8') a.push('-c:v', 'libvpx'); }
  if (opts.hwdec) a.push('-hwaccel', 'videotoolbox');
  a.push('-i', info.path);
  return a;
}
const BASE = ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error'];

// opts: { out, part, measured, caps, pipeIn: {w,h,rate} }
function build(info, p, opts) {
  const s = p.s, o = p.video, a = [...BASE, '-progress', 'pipe:1', '-stats_period', '0.4'];
  let vIn = 0, aIn = 0;
  if (opts.pipeIn) {                                  // XPVC source: decoded frames arrive on stdin, sound still comes from the AVI
    a.splice(a.indexOf('-nostdin'), 1);
    a.push('-f', 'rawvideo', '-pix_fmt', 'bgra', '-video_size', `${info.video.w}x${info.video.h}`, '-framerate', fr(info.video.rate), '-i', 'pipe:0', '-vn', ...inputArgs(info, p, { noVideo: true })); aIn = 1;
  } else a.push(...inputArgs(info, p, { hwdec: o && !o.copy && opts.caps && opts.caps.hwdec }));
  const au = opts.part === 'key' ? { graph: [], maps: [], args: ['-an'] } : audioGraph(info, p, opts.measured, aIn);
  const g = [...au.graph], seq = s.container === 'seq';
  if (o && !o.copy) g.unshift(`[${vIn}:v:0]${videoFilters(info, p, opts.part, opts.caps)}[v]`);
  if (g.length) a.push('-filter_complex', g.join(';'));
  if (o) {
    a.push('-map', o.copy ? `${vIn}:v:0` : '[v]');
    if (o.copy) a.push('-c:v', 'copy'); else a.push(...videoEncoder(p, opts.caps, info), '-r', fr(o.rate), '-fps_mode', 'cfr');
  }
  if (!seq) { for (const m of au.maps) a.push('-map', m); a.push(...au.args); }
  a.push('-map_metadata', 0, '-sn', '-dn');
  if (p.container.tc && o) {
    const tc = startTimecode(info, p); a.push('-write_tmcd', tc ? 1 : 0); if (p.container.mux === 'mxf') a.splice(-2, 2); if (tc) a.push('-timecode', tc);
  }
  if (o && !o.copy && s.container === 'mov') a.push('-video_track_timescale', o.rate.d === 1 ? o.rate.n * 1000 : o.rate.n);       // 50000 and 1000 a frame, as Apple and Adobe count, not 12800
  if (/^(mov|mp4|ipod)$/.test(p.container.mux)) a.push('-movflags', s.container === 'mov' ? '+write_colr' : '+faststart+write_colr');
  if (p.container.mux === 'avi' || p.container.mux === 'wav') a.push('-fflags', '+bitexact'), p.container.mux === 'wav' && a.push('-rf64', 'auto', '-write_bext', 1);
  if (seq) a.push('-start_number', 0, '-f', 'image2', opts.out); else a.push('-f', opts.viaMov ? 'mov' : p.container.mux, opts.out);
  if (seq && au.maps.length && opts.wav) { for (const m of au.maps) a.push('-map', m); a.push(...au.args, '-f', 'wav', opts.wav); }
  return a.map(String);
}
// FFmpeg 6.0 (the Mac build) can't write ProRes straight into MXF, so it goes into a temporary MOV first and is then moved across untouched
function rewrapMxf(info, p, from, out) { const tc = startTimecode(info, p); return [...BASE, '-i', from, '-map', '0:v', '-map', '0:a?', '-c', 'copy', '-r', fr(p.video.rate), ...(tc ? ['-timecode', tc] : []), '-f', 'mxf', out].map(String); }
function startTimecode(info, p) {
  const s = p.s, o = p.video; if (s.tc === 'none') return null;
  if (s.tc === 'custom') return shiftTimecode(String(s.tcStart).replace(';', ':'), o.rate.v, o.rate, 0) || '00:00:00:00';
  if (!info.timecode) return s.container === 'mxf' || (s.container === 'mov' && s.vcodec === 'prores') ? shiftTimecode('00:00:00:00', o.rate.v, o.rate, 0) : null;
  if (!p.start && !p.key.head && o.rate.id === info.video.rate.id) return info.timecode;
  return shiftTimecode(info.timecode, info.video.rate.v, o.rate, p.start - p.key.head);       // the content keeps its own timecode
}
// XPression AVI: raw frames on stdout for the bridge; audio first, to a temp file
function buildNativeVideo(info, p, opts) {
  const a = [...BASE];
  if (opts.pipeIn) { a.splice(a.indexOf('-nostdin'), 1); a.push('-f', 'rawvideo', '-pix_fmt', 'bgra', '-video_size', `${info.video.w}x${info.video.h}`, '-framerate', fr(info.video.rate), '-i', 'pipe:0'); }
  else a.push(...inputArgs(info, p));
  a.push('-filter_complex', `[0:v:0]${videoFilters(info, p, opts.part, opts.caps)},vflip${p.video.pix === 'bgr24' ? `,pad=ceil(iw/4)*4:ih` : ''}[v]`, '-map', '[v]', '-r', fr(p.video.rate), '-fps_mode', 'cfr', '-f', 'rawvideo', '-pix_fmt', p.video.pix, 'pipe:1');
  return a.map(String);
}
function buildNativeAudio(info, p, opts) {
  const s = p.s, au = audioGraph(info, p, opts.measured, 0);
  return [...BASE, ...inputArgs(info, p, { noVideo: true }), '-filter_complex', au.graph.join(';'), '-map', au.maps[0], '-f', s.acodec === 'pcm24' ? 's24le' : 's16le', '-c:a', s.acodec === 'pcm24' ? 'pcm_s24le' : 'pcm_s16le', opts.out].map(String);
}
// Loudness and true peak of the given tracks, all in one read of the file. level: measure the result of a planned gain + limiter instead
function buildMeasure(info, p, tracks, level) {
  const g = tracks.map((i) => {
    const t = p.audio[i], pre = audioPre(p, t); if (byPair(t)) pre.push('pan=stereo|c0=c0|c1=c1'); else if (t.ch > 2 && !t.layout) pre.push(`aformat=channel_layouts=${LAYOUT(t.ch)}`); if (level) pre.push(...levelFilters(p.s, level.gain, level.limit, t.rate), `aresample=${t.rate}`);
    return `[0:a:${t.src}]${[...pre, `ebur128@m${i}=framelog=quiet${level ? '' : ':peak=true'}`].join(',')}[m${i}]`;
  });
  return ['-hide_banner', '-nostdin', '-nostats', '-y', ...inputArgs(info, p, { noVideo: true }), '-filter_complex', g.join(';'), ...tracks.flatMap(i => ['-map', `[m${i}]`]), '-f', 'null', '-'].map(String);
}
function readMeasure(text, i) {
  const at = Math.max(text.lastIndexOf(`[ebur128@m${i} @`), text.lastIndexOf(`[m${i} @`));       // FFmpeg 6.0 leaves the filter's name out
  if (at < 0) throw new Error('The sound in this file could not be measured.');
  const t = text.slice(at), I = parseFloat((t.match(/I:\s+(\S+) LUFS/) || [])[1]), tp = parseFloat((t.match(/Peak:\s+(\S+) dBFS/) || [])[1]);
  return isFinite(I) && I > -70 && (isFinite(tp) || !/Peak:/.test(t)) ? { i: I, tp: tp + 0.05 } : null;      // the meter rounds to 0.1 dB, so lean to the safe side
}

// ---------------------------------------------------------------- words for the interface
// A file this app already made ends in its format and codec ("_1080i50_ProRes-422-HQ"). Converting it again should replace that, not add to it.
const codecTag = (n) => n.replace(/^Apple |^GoPro | \(.*/g, '').split(' /')[0].replace(/\s*\+\s*/g, '').replace(/\s+/g, '-').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TAGS = new RegExp(`(?:_(?:\\d{2,4}(?:×\\d{2,4})?[ip]\\d{2,3}(?:\\.\\d+)?|Audio)_(?:${[...new Set(['DNx', 'XPVC', 'Copy', ...Object.values(F.V).map(v => codecTag(v.name)), ...Object.values(F.A).map(a => codecTag(a.name))])].filter(Boolean).join('|')})[^_]*(?:_\\d{1,2})?)+$`);
const cleanStem = (stem) => { const s = stem.replace(/(\{(PG|UFF|LFF)\})(_\d{1,2})?$/, '') || stem; return s.replace(TAGS, '') || s; };
// XPression's INcoder reads these from the file name: progressive, upper field first, lower field first (INcoder User Guide, Default Clip Store Metadata)
const incoderTag = (p) => !p.video || p.video.copy || p.s.container === 'seq' || p.video.alpha === 'pair' ? '' : !p.video.interlaced || p.video.psf ? '{PG}' : p.video.field === 'bff' ? '{LFF}' : '{UFF}';
function describe(p) {
  const s = p.s, o = p.video, r = {};
  if (o) {
    r.format = `${/^(1920|1280|3840|4096|2048)$/.test(o.w) && o.h >= 720 ? o.h : `${o.w}×${o.h}`}${o.interlaced && !o.psf ? 'i' : 'p'}${o.interlaced && !o.psf ? F.snapRate(o.rate.n * 2, o.rate.d).id : o.rate.id}`;
    r.codec = o.copy ? 'Copy' : s.vcodec === 'dnx' ? o.dnx.name : s.vcodec === 'xpvc' ? `XPVC ${o.alpha === 'keep' ? 'fill + key' : ''}`.trim() : /^(h264|h265|av1|vp9|mpeg2)$/.test(s.vcodec) ? F.V[s.vcodec].name.split(' /')[0] : `${F.V[s.vcodec].name.replace(/^Apple |^GoPro | \(.*/g, '')} ${/^(xdcam|s_tga|s_jpg|gif|mjpeg|hap)$/.test(s.vcodec) ? '' : F.profile(s)[1].replace(/ \(.*/, '')}`.trim();
  } else { r.format = 'Audio'; r.codec = F.A[s.acodec].name; }
  r.container = s.container === 'seq' ? 'Sequence' : p.container.ext.toUpperCase();
  r.audio = p.audio.length ? (p.copyAudio ? 'Audio copied' : `${s.split === 'mono' ? p.audio.reduce((a, t) => a + t.ch, 0) + ' × mono' : p.audio.length > 1 ? p.audio.length + ' tracks' : `${p.audio[0].ch} ch`} ${F.A[s.acodec].name.replace(/ \(.*/, '')}`) : 'No audio';
  const lu = targetLUFS(s); if (p.audio.length && !p.copyAudio) { if (lu != null) r.audio += ` ${lu} LUFS`; else if (s.loudness === 'peak') r.audio += ` ${ceiling(s)} dB peak`; }
  return r;
}

module.exports = { plan, build, rewrapMxf, buildNativeVideo, buildNativeAudio, buildMeasure, readMeasure, describe, cleanStem, incoderTag, solveGain, targetLUFS, ceiling, parseTime, shiftTimecode, dnxMode, videoFilters, BASE, fr };
