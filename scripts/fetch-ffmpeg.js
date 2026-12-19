// Downloads the FFmpeg + FFprobe 6.1.1 builds that ship inside the installers.
//   node scripts/fetch-ffmpeg.js darwin-arm64 darwin-x64 win32-x64
// Source: the GitHub release behind the widely used "ffmpeg-static" npm package, pinned to one tag.
// To lock the exact binaries, copy the SHA-256 values this prints into scripts/ffmpeg.sha256.json.
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const TAG = 'b6.1.1', BASE = `https://github.com/eugeneware/ffmpeg-static/releases/download/${TAG}/`;
let pins = {}; try { pins = JSON.parse(fs.readFileSync(path.join(__dirname, 'ffmpeg.sha256.json'), 'utf8')); } catch { /* not pinned yet */ }
(async () => {
  for (const t of process.argv.slice(2).length ? process.argv.slice(2) : [`${process.platform}-${process.arch}`]) {
    const dir = path.join(__dirname, '..', 'ffmpeg', t), ext = t.startsWith('win32') ? '.exe' : ''; fs.mkdirSync(dir, { recursive: true });
    for (const b of ['ffmpeg', 'ffprobe']) {
      const out = path.join(dir, b + ext), name = `${b}-${t}`; if (fs.existsSync(out)) { console.log(`${name} already here`); continue; }
      const r = await fetch(`${BASE}${name}.gz`); if (!r.ok) throw new Error(`${name}: download failed (${r.status})`);
      const bin = zlib.gunzipSync(Buffer.from(await r.arrayBuffer())), sum = crypto.createHash('sha256').update(bin).digest('hex');
      if (pins[name] && pins[name] !== sum) throw new Error(`${name}: SHA-256 doesn't match the pinned value`);
      fs.writeFileSync(out, bin, { mode: 0o755 }); console.log(`${name}  ${(bin.length / 1e6).toFixed(1)} MB  sha256 ${sum}`);
    }
    for (const l of ['LICENSE', 'README']) { const r = await fetch(`${BASE}${t}.${l}`); if (r.ok) fs.writeFileSync(path.join(dir, `FFMPEG-${l}.txt`), Buffer.from(await r.arrayBuffer())); }
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
