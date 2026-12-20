// What the app can make. Shared by the main process and the interface (plain script, no dependencies).
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.Formats = factory(); })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------- frame rates
  const RATES = [
    ['23.976', 24000, 1001], ['24', 24, 1], ['25', 25, 1], ['29.97', 30000, 1001], ['30', 30, 1],
    ['47.952', 48000, 1001], ['48', 48, 1], ['50', 50, 1], ['59.94', 60000, 1001], ['60', 60, 1],
    ['100', 100, 1], ['119.88', 120000, 1001], ['120', 120, 1], ['12', 12, 1], ['15', 15, 1]
  ].map(([id, n, d]) => ({ id, n, d, v: n / d }));
  const rateById = (id) => RATES.find(r => r.id === String(id)) || null;
  // Snap a measured rate to the nearest broadcast rate (within 0.1%: tight enough to keep 23.976 and 24 apart)
  function snapRate(n, d) {
    const v = n / d; let best = null;
    for (const r of RATES) if (!best || Math.abs(r.v - v) < Math.abs(best.v - v)) best = r;
    return best && Math.abs(best.v - v) / v < 0.0004 ? best : { id: String(+v.toFixed(3)), n, d, v };
  }
  function parseRate(id) {
    const r = rateById(id); if (r) return r;
    const m = String(id || '').trim().match(/^(\d+(?:\.\d+)?)(?:\/(\d+))?$/); if (!m) return null;
    const n = parseFloat(m[1]), d = m[2] ? +m[2] : 1; if (!n || !d || n / d < 1 || n / d > 480) return null;
    const k = Number.isInteger(n) ? 1 : 1000;
    return snapRate(Math.round(n * k), d * k);
  }

  // ---------------------------------------------------------------- sizes  (dar = display aspect of the finished frame)
  const SIZES = [
    { id: 'same', name: 'Same as source' },
    { id: '1280x720', name: 'HD 1280 × 720', w: 1280, h: 720 },
    { id: '1920x1080', name: 'Full HD 1920 × 1080', w: 1920, h: 1080 },
    { id: '2048x1080', name: 'DCI 2K 2048 × 1080', w: 2048, h: 1080 },
    { id: '2560x1440', name: 'QHD 2560 × 1440', w: 2560, h: 1440 },
    { id: '3840x2160', name: 'Ultra HD 3840 × 2160', w: 3840, h: 2160 },
    { id: '4096x2160', name: 'DCI 4K 4096 × 2160', w: 4096, h: 2160 },
    { id: '720x576w', name: 'PAL SD 720 × 576 (16:9)', w: 720, h: 576, dar: 16 / 9 },
    { id: '720x576', name: 'PAL SD 720 × 576 (4:3)', w: 720, h: 576, dar: 4 / 3 },
    { id: '720x486', name: 'NTSC SD 720 × 486 (4:3)', w: 720, h: 486, dar: 4 / 3 },
    { id: '720x480w', name: 'NTSC DV 720 × 480 (16:9)', w: 720, h: 480, dar: 16 / 9 },
    { id: '1080x1920', name: 'Vertical 1080 × 1920', w: 1080, h: 1920 },
    { id: '1080x1350', name: 'Portrait 1080 × 1350', w: 1080, h: 1350 },
    { id: '1080x1080', name: 'Square 1080 × 1080', w: 1080, h: 1080 },
    { id: 'custom', name: 'Custom…' }
  ];

  // ---------------------------------------------------------------- video codecs
  // profiles: [id, label, pixel format, alpha?]   q: how quality is chosen
  const V = {
    xpvc: { name: 'XPression Video Codec', enc: null, native: true, q: 'none', interlace: true, profiles: [['alpha', 'Fill + key (32-bit)', 'bgra', true], ['rgb', 'Fill only (24-bit)', 'bgr24']] },
    prores: { name: 'Apple ProRes', enc: 'prores_ks', hw: ['videotoolbox'], q: 'none', interlace: true, profiles: [['proxy', '422 Proxy', 'yuv422p10le'], ['lt', '422 LT', 'yuv422p10le'], ['422', '422', 'yuv422p10le'], ['hq', '422 HQ', 'yuv422p10le'], ['4444', '4444 (fill + key)', 'yuva444p10le', true], ['4444xq', '4444 XQ (fill + key)', 'yuva444p10le', true]] },
    dnx: { name: 'Avid DNxHD / DNxHR', enc: 'dnxhd', q: 'none', interlace: true, profiles: [['lb', 'LB (36–45)', 'yuv422p'], ['sq', 'SQ (115–145)', 'yuv422p'], ['hq', 'HQ (175–220)', 'yuv422p'], ['hqx', 'HQX 10-bit (175x–220x)', 'yuv422p10le'], ['444', '444 10-bit', 'yuv444p10le']] },
    uncompressed: { name: 'Uncompressed', enc: 'rawvideo', q: 'none', interlace: true, profiles: [['v210', '10-bit 4:2:2 (v210)', 'yuv422p10le'], ['uyvy', '8-bit 4:2:2 (UYVY)', 'uyvy422'], ['bgra', '8-bit RGB + key', 'bgra', true], ['bgr24', '8-bit RGB', 'bgr24'], ['r210', '10-bit RGB (r210)', 'gbrp10le']] },
    cineform: { name: 'GoPro CineForm', enc: 'cfhd', q: 'none', profiles: [['422', '10-bit 4:2:2', 'yuv422p10le'], ['444', '12-bit RGB', 'gbrp12le'], ['4444', '12-bit RGB + key', 'gbrap12le', true]] },
    h264: { name: 'H.264 / AVC', enc: 'libx264', q: 'crf', crf: [0, 18, 51], speed: true, hw: true, interlace: true, profiles: [['420', '8-bit 4:2:0 (plays anywhere)', 'yuv420p'], ['42010', '10-bit 4:2:0', 'yuv420p10le'], ['42210', '10-bit 4:2:2', 'yuv422p10le']] },
    h265: { name: 'H.265 / HEVC', enc: 'libx265', q: 'crf', crf: [0, 20, 51], speed: true, hw: true, profiles: [['420', '8-bit 4:2:0', 'yuv420p'], ['42010', '10-bit 4:2:0', 'yuv420p10le'], ['42210', '10-bit 4:2:2', 'yuv422p10le']] },
    av1: { name: 'AV1', enc: 'libsvtav1', alt: 'libaom-av1', q: 'crf', crf: [1, 28, 63], profiles: [['42010', '10-bit 4:2:0', 'yuv420p10le'], ['420', '8-bit 4:2:0', 'yuv420p']] },
    vp9: { name: 'VP9', enc: 'libvpx-vp9', q: 'crf', crf: [0, 28, 63], profiles: [['420', '8-bit 4:2:0', 'yuv420p'], ['alpha', '8-bit + transparency', 'yuva420p', true]] },
    xdcam: { name: 'XDCAM HD422 (50 Mb/s)', enc: 'mpeg2video', q: 'none', interlace: true, profiles: [['50', 'MPEG-2 4:2:2 long GOP', 'yuv422p']] },
    avci: { name: 'AVC-Intra', enc: 'libx264', q: 'none', interlace: true, profiles: [['100', 'Class 100 (10-bit 4:2:2)', 'yuv422p10le'], ['50', 'Class 50 (10-bit 4:2:0)', 'yuv420p10le']] },
    dv: { name: 'DV / DVCPRO', enc: 'dvvideo', q: 'none', interlace: true, profiles: [['dv25', 'DV (25 Mb/s, SD)', 'dv'], ['dvcpro50', 'DVCPRO50 (SD)', 'yuv422p'], ['dvcprohd', 'DVCPRO HD', 'yuv422p']] },
    mpeg2: { name: 'MPEG-2', enc: 'mpeg2video', q: 'bitrate', kbps: 8000, interlace: true, profiles: [['420', 'Main profile 4:2:0', 'yuv420p']] },
    hap: { name: 'HAP (media servers)', enc: 'hap', q: 'none', profiles: [['hap', 'HAP', 'rgba'], ['hap_alpha', 'HAP Alpha (fill + key)', 'rgba', true], ['hap_q', 'HAP Q', 'rgba']] },
    qtrle: { name: 'QuickTime Animation', enc: 'qtrle', q: 'none', profiles: [['argb', 'RGB + key', 'argb', true], ['rgb', 'RGB', 'rgb24']] },
    pngv: { name: 'PNG video', enc: 'png', q: 'none', profiles: [['rgba', 'RGB + key', 'rgba', true], ['rgb', 'RGB', 'rgb24']] },
    ffv1: { name: 'FFV1 (lossless archive)', enc: 'ffv1', q: 'none', interlace: true, profiles: [['422', '10-bit 4:2:2', 'yuv422p10le'], ['444a', '10-bit 4:4:4 + key', 'yuva444p10le', true], ['420', '8-bit 4:2:0', 'yuv420p']] },
    utvideo: { name: 'Ut Video (lossless)', enc: 'utvideo', q: 'none', profiles: [['rgba', 'RGB + key', 'gbrap', true], ['422', '8-bit 4:2:2', 'yuv422p']] },
    mjpeg: { name: 'Motion JPEG', enc: 'mjpeg', q: 'none', profiles: [['422', '8-bit 4:2:2', 'yuvj422p']] },
    gif: { name: 'Animated GIF', enc: 'gif', q: 'none', profiles: [['gif', '256 colours', 'pal8']] },
    s_png: { name: 'PNG', enc: 'png', ext: 'png', q: 'none', profiles: [['rgba', 'RGB + key', 'rgba', true], ['rgb', 'RGB', 'rgb24'], ['rgba16', '16-bit RGB + key', 'rgba64be', true]] },
    s_tga: { name: 'Targa (TGA)', enc: 'targa', ext: 'tga', q: 'none', profiles: [['bgra', 'RGB + key', 'bgra', true], ['bgr', 'RGB', 'bgr24']] },
    s_tiff: { name: 'TIFF', enc: 'tiff', ext: 'tif', q: 'none', profiles: [['rgba', 'RGB + key', 'rgba', true], ['rgba16', '16-bit RGB + key', 'rgba64le', true], ['rgb', 'RGB', 'rgb24']] },
    s_dpx: { name: 'DPX', enc: 'dpx', ext: 'dpx', q: 'none', profiles: [['10', '10-bit RGB', 'gbrp10be']] },
    s_jpg: { name: 'JPEG', enc: 'mjpeg', ext: 'jpg', q: 'none', profiles: [['jpg', 'High quality', 'yuvj444p']] },
    copy: { name: 'Copy (no re-encode)', enc: 'copy', q: 'none', profiles: [['copy', 'Untouched', '']] },
    none: { name: 'No video', enc: null, q: 'none', profiles: [['none', '—', '']] }
  };

  // ---------------------------------------------------------------- audio codecs
  const A = {
    pcm24: { name: 'PCM 24-bit', enc: 'pcm_s24le' }, pcm16: { name: 'PCM 16-bit', enc: 'pcm_s16le' }, pcm32f: { name: 'PCM 32-bit float', enc: 'pcm_f32le' },
    aac: { name: 'AAC', enc: 'aac', kbps: 320, max: 8 }, mp3: { name: 'MP3', enc: 'libmp3lame', kbps: 320, max: 2 }, ac3: { name: 'Dolby Digital (AC-3)', enc: 'ac3', kbps: 448, max: 6 },
    eac3: { name: 'Dolby Digital Plus (E-AC-3)', enc: 'eac3', kbps: 448, max: 6 }, mp2: { name: 'MPEG Layer II', enc: 'mp2', kbps: 384, max: 2 }, opus: { name: 'Opus', enc: 'libopus', kbps: 192, max: 8, rate: 48000 },
    vorbis: { name: 'Vorbis', enc: 'libvorbis', kbps: 256, max: 8 }, flac: { name: 'FLAC (lossless)', enc: 'flac', max: 8 }, alac: { name: 'Apple Lossless', enc: 'alac', max: 8 },
    copy: { name: 'Copy (no re-encode)', enc: 'copy' }, none: { name: 'No audio', enc: null }
  };

  // ---------------------------------------------------------------- containers
  const C = {
    mov: { name: 'QuickTime (.mov)', ext: 'mov', mux: 'mov', v: ['prores', 'dnx', 'h264', 'h265', 'uncompressed', 'cineform', 'hap', 'qtrle', 'pngv', 'mjpeg', 'dv', 'copy', 'none'], a: ['pcm24', 'pcm16', 'pcm32f', 'aac', 'alac', 'ac3', 'copy', 'none'], tc: true },
    mp4: { name: 'MP4 (.mp4)', ext: 'mp4', mux: 'mp4', v: ['h264', 'h265', 'av1', 'vp9', 'copy', 'none'], a: ['aac', 'ac3', 'eac3', 'mp3', 'opus', 'flac', 'alac', 'copy', 'none'], tc: true },
    avi: { name: 'AVI (.avi)', ext: 'avi', mux: 'avi', v: ['xpvc', 'uncompressed', 'dv', 'cineform', 'utvideo', 'ffv1', 'mjpeg', 'h264', 'copy', 'none'], a: ['pcm16', 'pcm24', 'mp3', 'ac3', 'copy', 'none'] },
    mxf: { name: 'MXF OP1a (.mxf)', ext: 'mxf', mux: 'mxf', v: ['dnx', 'xdcam', 'avci', 'prores', 'dv', 'copy', 'none'], a: ['pcm24', 'pcm16', 'copy', 'none'], tc: true },
    mkv: { name: 'Matroska (.mkv)', ext: 'mkv', mux: 'matroska', v: ['h264', 'h265', 'av1', 'vp9', 'ffv1', 'prores', 'utvideo', 'mpeg2', 'copy', 'none'], a: ['aac', 'flac', 'opus', 'pcm24', 'pcm16', 'ac3', 'eac3', 'mp3', 'vorbis', 'copy', 'none'] },
    webm: { name: 'WebM (.webm)', ext: 'webm', mux: 'webm', v: ['vp9', 'av1', 'copy', 'none'], a: ['opus', 'vorbis', 'copy', 'none'] },
    ts: { name: 'Transport stream (.ts)', ext: 'ts', mux: 'mpegts', v: ['h264', 'h265', 'mpeg2', 'copy', 'none'], a: ['aac', 'mp2', 'ac3', 'eac3', 'mp3', 'copy', 'none'] },
    mpg: { name: 'MPEG program (.mpg)', ext: 'mpg', mux: 'vob', v: ['mpeg2', 'copy', 'none'], a: ['mp2', 'ac3', 'copy', 'none'] },
    gif: { name: 'Animated GIF (.gif)', ext: 'gif', mux: 'gif', v: ['gif'], a: ['none'] },
    seq: { name: 'Image sequence (folder)', ext: '', mux: 'image2', v: ['s_tga', 's_png', 's_tiff', 's_dpx', 's_jpg'], a: ['pcm24', 'pcm16', 'none'] },
    wav: { name: 'WAV / Broadcast WAV', ext: 'wav', mux: 'wav', v: ['none'], a: ['pcm24', 'pcm16', 'pcm32f'], audio: true },
    aiff: { name: 'AIFF', ext: 'aif', mux: 'aiff', v: ['none'], a: ['pcm24', 'pcm16'], audio: true },
    mp3: { name: 'MP3', ext: 'mp3', mux: 'mp3', v: ['none'], a: ['mp3'], audio: true },
    m4a: { name: 'M4A', ext: 'm4a', mux: 'ipod', v: ['none'], a: ['aac', 'alac'], audio: true },
    flac: { name: 'FLAC', ext: 'flac', mux: 'flac', v: ['none'], a: ['flac'], audio: true },
    ogg: { name: 'Ogg', ext: 'ogg', mux: 'ogg', v: ['none'], a: ['vorbis', 'opus', 'flac'], audio: true },
    ac3: { name: 'AC-3', ext: 'ac3', mux: 'ac3', v: ['none'], a: ['ac3'], audio: true }
  };

  // ---------------------------------------------------------------- settings
  const DEFAULTS = {
    container: 'mov', vcodec: 'prores', vprofile: 'hq', encoder: 'cpu',
    rateMode: 'quality', crf: 18, kbps: 20000, speed: 'medium',
    fps: 'same', fpsMethod: 'repeat', scan: 'same', srcScan: 'auto',
    size: 'same', w: 1920, h: 1080, fit: 'pad', deint: 'bwdif',
    alpha: 'auto', fill: 'asis', edges: false, stray: false, color: 'keep',
    acodec: 'pcm24', akbps: 0, arate: 48000, channels: 'same', tracks: 'all', split: 'same',
    small: false, loudness: 'off', loudT: -18, maxPeak: '', gain: 0, inT: '', outT: '', tc: 'source', tcStart: '10:00:00:00'
  };
  const P = (id, group, name, note, s) => ({ id, group, name, note, s });
  const PRESETS = [
    P('xp-avi', 'XPression', 'XPression AVI', 'Native XPVC, fill + key. Windows, with Ross codec installed', { container: 'avi', vcodec: 'xpvc', vprofile: 'alpha', acodec: 'pcm16' }),
    P('xp-avi-1080i50', 'XPression', 'XPression AVI 1080i50', 'Native XPVC at 1080i50', { container: 'avi', vcodec: 'xpvc', vprofile: 'alpha', acodec: 'pcm16', size: '1920x1080', fps: '25', scan: 'tff' }),
    P('xp-avi-1080p50', 'XPression', 'XPression AVI 1080p50', 'Native XPVC at 1080p50', { container: 'avi', vcodec: 'xpvc', vprofile: 'alpha', acodec: 'pcm16', size: '1920x1080', fps: '50', scan: 'progressive' }),
    P('xp-4444', 'XPression', 'ProRes 4444 for XPression', 'Fill + key MOV. Make it on a Mac, import in XPression', { container: 'mov', vcodec: 'prores', vprofile: '4444', acodec: 'pcm16' }),
    P('xp-422', 'XPression', 'ProRes 422 HQ for XPression', 'Full-frame clips, no key', { container: 'mov', vcodec: 'prores', vprofile: 'hq', acodec: 'pcm16' }),
    P('xp-lossless', 'XPression', 'Lossless MOV for graphics', 'RGB + key, nothing lost and far smaller than uncompressed. For the XPression Video Coder', { container: 'mov', vcodec: 'qtrle', vprofile: 'argb', scan: 'progressive', acodec: 'pcm16' }),
    P('xp-raw', 'XPression', 'Uncompressed AVI', 'RGB + key, to feed the XPression Video Coder', { container: 'avi', vcodec: 'uncompressed', vprofile: 'bgra', acodec: 'pcm16' }),

    P('hd-hq', 'Blackmagic', 'HyperDeck ProRes HQ', 'QuickTime, PCM 24-bit', { container: 'mov', vcodec: 'prores', vprofile: 'hq' }),
    P('hd-422', 'Blackmagic', 'HyperDeck ProRes 422', 'QuickTime, PCM 24-bit', { container: 'mov', vcodec: 'prores', vprofile: '422' }),
    P('hd-lt', 'Blackmagic', 'HyperDeck ProRes LT', 'QuickTime, PCM 24-bit', { container: 'mov', vcodec: 'prores', vprofile: 'lt' }),
    P('hd-4444', 'Blackmagic', 'HyperDeck ProRes 4444', 'Fill + key out on decks that play 4444', { container: 'mov', vcodec: 'prores', vprofile: '4444' }),
    P('hd-atem', 'Blackmagic', 'HyperDeck to ATEM key', 'ProRes 4444 for an ATEM key with Pre Multiplied Key on. Empty first and last frames', { container: 'mov', vcodec: 'prores', vprofile: '4444', scan: 'progressive', fill: 'premult', edges: true }),
    P('hd-fk', 'Blackmagic', 'Fill + key file pair', 'Two ProRes HQ files for a pair of decks', { container: 'mov', vcodec: 'prores', vprofile: 'hq', alpha: 'pair' }),
    P('hd-dnx', 'Blackmagic', 'HyperDeck DNxHD MOV', 'DNxHD 220x-class, QuickTime', { container: 'mov', vcodec: 'dnx', vprofile: 'hqx' }),
    P('hd-mxf', 'Blackmagic', 'HyperDeck DNxHD MXF', 'DNxHD 220x-class, MXF', { container: 'mxf', vcodec: 'dnx', vprofile: 'hqx' }),
    P('hd-145', 'Blackmagic', 'HyperDeck DNxHD 145', 'Smaller files, QuickTime', { container: 'mov', vcodec: 'dnx', vprofile: 'sq' }),
    P('hd-h264', 'Blackmagic', 'HyperDeck H.264', 'High-quality H.264, QuickTime', { container: 'mov', vcodec: 'h264', vprofile: '420', rateMode: 'bitrate', kbps: 45000, acodec: 'pcm24' }),
    P('hd-h265', 'Blackmagic', 'HyperDeck H.265 Ultra HD', '2160p, 10-bit, QuickTime', { container: 'mov', vcodec: 'h265', vprofile: '42010', rateMode: 'bitrate', kbps: 90000, size: '3840x2160', scan: 'progressive' }),
    P('bm-v210', 'Blackmagic', 'Uncompressed 10-bit', 'v210 for DeckLink, Media Express and older decks', { container: 'mov', vcodec: 'uncompressed', vprofile: 'v210' }),
    P('atem-tga', 'Blackmagic', 'ATEM media pool clip', 'TGA sequence with key, plus a WAV', { container: 'seq', vcodec: 's_tga', vprofile: 'bgra', acodec: 'pcm24', channels: '2' }),
    P('resolve', 'Blackmagic', 'DaVinci Resolve edit', 'DNxHR HQX, safe on every Resolve platform', { container: 'mov', vcodec: 'dnx', vprofile: 'hqx' }),

    P('vmix', 'Playout', 'vMix MP4', 'H.264 High, AAC', { container: 'mp4', vcodec: 'h264', crf: 16, speed: 'fast', acodec: 'aac' }),
    P('hap-a', 'Playout', 'HAP Alpha', 'Resolume, media servers and LED', { container: 'mov', vcodec: 'hap', vprofile: 'hap_alpha', acodec: 'pcm16' }),
    P('hap-q', 'Playout', 'HAP Q', 'Media servers, best picture', { container: 'mov', vcodec: 'hap', vprofile: 'hap_q', acodec: 'pcm16' }),
    P('stinger', 'Playout', 'Stinger WebM', 'VP9 with transparency for OBS', { container: 'webm', vcodec: 'vp9', vprofile: 'alpha', crf: 20, acodec: 'opus' }),

    P('png-key', 'Image sequences', 'PNG sequence', 'Folder of PNGs with the key if there is one, plus a WAV', { container: 'seq', vcodec: 's_png', vprofile: 'rgba', scan: 'progressive', acodec: 'pcm24' }),
    P('png-rgb', 'Image sequences', 'PNG sequence, no key', 'Full-frame PNGs, plus a WAV', { container: 'seq', vcodec: 's_png', vprofile: 'rgb', scan: 'progressive', acodec: 'pcm24' }),
    P('png-16', 'Image sequences', 'PNG sequence, 16-bit', 'For grading and effects, with key. Big files', { container: 'seq', vcodec: 's_png', vprofile: 'rgba16', scan: 'progressive', acodec: 'pcm24' }),

    P('xdcam-i50', 'Broadcast delivery', 'XDCAM HD422 1080i50', 'MXF, 8 mono PCM tracks, −23 LUFS', { container: 'mxf', vcodec: 'xdcam', vprofile: '50', size: '1920x1080', fps: '25', scan: 'tff', acodec: 'pcm24', channels: '8', split: 'mono', tracks: 'first', loudness: '-23' }),
    P('xdcam-i59', 'Broadcast delivery', 'XDCAM HD422 1080i59.94', 'MXF, 8 mono PCM tracks, −24 LKFS', { container: 'mxf', vcodec: 'xdcam', vprofile: '50', size: '1920x1080', fps: '29.97', scan: 'tff', acodec: 'pcm24', channels: '8', split: 'mono', tracks: 'first', loudness: '-24' }),
    P('avci100', 'Broadcast delivery', 'AVC-Intra 100 1080i50', 'MXF, 8 mono PCM tracks', { container: 'mxf', vcodec: 'avci', vprofile: '100', size: '1920x1080', fps: '25', scan: 'tff', acodec: 'pcm24', channels: '8', split: 'mono', tracks: 'first' }),
    P('dvcprohd', 'Broadcast delivery', 'DVCPRO HD 1080i50', 'MXF', { container: 'mxf', vcodec: 'dv', vprofile: 'dvcprohd', size: '1920x1080', fps: '25', scan: 'tff', acodec: 'pcm16', split: 'mono' }),
    P('cineform', 'Broadcast delivery', 'CineForm 10-bit', 'QuickTime', { container: 'mov', vcodec: 'cineform', vprofile: '422' }),
    P('ffv1', 'Broadcast delivery', 'FFV1 archive', 'Lossless, Matroska', { container: 'mkv', vcodec: 'ffv1', vprofile: '422', acodec: 'flac' }),

    P('web1080', 'Web & devices', 'MP4 1080p', 'H.264, plays anywhere', { container: 'mp4', vcodec: 'h264', crf: 19, size: '1920x1080', scan: 'progressive', acodec: 'aac', color: 'sdr' }),
    P('web4k', 'Web & devices', 'YouTube 4K', 'H.264 2160p, −14 LUFS', { container: 'mp4', vcodec: 'h264', rateMode: 'bitrate', kbps: 60000, size: '3840x2160', scan: 'progressive', acodec: 'aac', akbps: 384, loudness: '-14' }),
    P('vertical', 'Web & devices', 'Vertical 1080 × 1920', 'Reels, Shorts and TikTok, centre crop', { container: 'mp4', vcodec: 'h264', crf: 19, size: '1080x1920', fit: 'crop', scan: 'progressive', acodec: 'aac', loudness: '-14', color: 'sdr' }),
    P('small', 'Web & devices', 'Small review copy', '720p, easy to email', { container: 'mp4', vcodec: 'h264', crf: 27, speed: 'fast', size: '1280x720', scan: 'progressive', acodec: 'aac', akbps: 128, color: 'sdr' }),
    P('hevc', 'Web & devices', 'HEVC 10-bit', 'Half the size of H.264', { container: 'mp4', vcodec: 'h265', vprofile: '42010', crf: 21, scan: 'progressive', acodec: 'aac' }),
    P('av1', 'Web & devices', 'AV1', 'Smallest files', { container: 'mp4', vcodec: 'av1', vprofile: '42010', crf: 28, scan: 'progressive', acodec: 'opus' }),
    P('gif', 'Web & devices', 'Animated GIF', '15 fps, 640 wide', { container: 'gif', vcodec: 'gif', vprofile: 'gif', fps: '15', size: 'custom', w: 640, h: 360, scan: 'progressive', acodec: 'none' }),

    P('wav24', 'Audio only', 'WAV 48 kHz 24-bit', 'Broadcast standard', { container: 'wav', vcodec: 'none', vprofile: 'none', acodec: 'pcm24' }),
    P('wavr128', 'Audio only', 'WAV to EBU R 128', '−23 LUFS, −1 dBTP', { container: 'wav', vcodec: 'none', vprofile: 'none', acodec: 'pcm24', loudness: '-23' }),
    P('mp3', 'Audio only', 'MP3 320', '', { container: 'mp3', vcodec: 'none', vprofile: 'none', acodec: 'mp3', akbps: 320, channels: '2', tracks: 'first' }),
    P('aac', 'Audio only', 'AAC 256', 'M4A', { container: 'm4a', vcodec: 'none', vprofile: 'none', acodec: 'aac', akbps: 256, tracks: 'first' }),
    P('flac', 'Audio only', 'FLAC', 'Lossless', { container: 'flac', vcodec: 'none', vprofile: 'none', acodec: 'flac', arate: 0, tracks: 'first' })
  ];

  // Make any settings object valid: choices that don't fit the container fall back to its first option.
  function normalise(x) {
    const s = Object.assign({}, DEFAULTS, x || {});
    if (!C[s.container]) s.container = DEFAULTS.container;
    const c = C[s.container];
    if (!c.v.includes(s.vcodec)) s.vcodec = c.v[0];
    const ps = V[s.vcodec].profiles; if (!ps.some(p => p[0] === s.vprofile)) s.vprofile = ps[0][0];
    if (!c.a.includes(s.acodec)) s.acodec = c.a[0];
    if (!V[s.vcodec].hw) s.encoder = 'cpu';
    return s;
  }
  const preset = (id) => { const p = PRESETS.find(p => p.id === id); return p && Object.assign(normalise(p.s), { preset: id }); };
  const profile = (s) => V[s.vcodec].profiles.find(p => p[0] === s.vprofile) || V[s.vcodec].profiles[0];

  return { RATES, SIZES, V, A, C, DEFAULTS, PRESETS, rateById, snapRate, parseRate, normalise, preset, profile };
});
