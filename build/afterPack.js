// Ad-hoc sign the macOS app when no real Developer ID is configured (same approach as RouteBridge),
// including the FFmpeg tools inside it: Apple Silicon refuses to run unsigned programs.
'use strict';
const { execFileSync } = require('child_process');
const path = require('path'), fs = require('fs');
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  if (process.env.CSC_LINK) return;                    // real signing happens later
  if (/-temp$/.test(context.appOutDir)) return;        // halves of a universal build: sign the merged app only
  const ent = path.join(__dirname, 'entitlements.mac.plist'), sign = (...a) => execFileSync('codesign', ['--force', '--sign', '-', ...a], { stdio: 'inherit' });
  const ff = path.join(appPath, 'Contents', 'Resources', 'ffmpeg');
  for (const d of fs.readdirSync(ff)) for (const b of ['ffmpeg', 'ffprobe']) sign(path.join(ff, d, b));
  sign('--deep', '--entitlements', ent, appPath);
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], { stdio: 'inherit' });
};
