# AB LIVE Conform

Formerly AB LIVE Transcoder. Converts video and audio between formats and frame rates, on Windows and Mac. Built for broadcast: native XPression AVI, Blackmagic HyperDeck and ATEM formats, XDCAM, DNxHD, ProRes, web formats and audio delivery.

## Using it

1. Drop in files, a folder, or any image from a numbered sequence.
2. Pick a preset. The white and red strip shows what is going in and what is coming out.
3. Change anything you need to, then press **Start**.

Select several files (Shift or Ctrl/Cmd click) to change them together. **Watch folder** converts whatever lands in a folder.

## Progressive and interlaced
**Scan** on the Video tab converts either way. **Progressive (p)** turns 50i into 50p, keeping all the movement. **Interlaced (i)** turns 50p into 50i with correct fields. 50i is 25 frames a second made of 50 fields, so most programs, XPression included, list it as 25. Choosing 50 as the frame rate always means 50 full frames unless Interlaced is on.

## Export all
**Export all** (bottom right) uses one set of settings for every file in the queue: a preset, or the settings of the file you have selected. Choose where to export, check what each file will become, and press **Export**. Files keep their own in and out points. Sound-only files stay as sound, and anything that can't be exported is listed with the reason. Pick a **Resolution** there to make every file the same size (any standard size, or your own width and height). **Copy to files** gives every file those settings without exporting, so you can check or change any of them and press **Start** later. **Start** still runs each file with its own settings.

## Black at the start and end
Each clip is checked as it's added. If it starts or ends on black (or on empty frames, for clips with a key), the app says how many frames and offers **Remove**, for one file or all of them. It sets the in and out points, so the source is never touched and **Keep them** puts it back. It also says if there is sound under the black, since that would be cut too. **Settings** can do it every time. XPression (XPVC) AVIs aren't checked.

## Key tab
For clips with transparency. It says whether the key is **straight** or **premultiplied**, and can:
- **Premultiply** the fill, for an ATEM key with Pre Multiplied Key on. A clip that looks premultiplied already is never done twice, unless you choose Always.
- **Add an empty frame** at the start and end when something is on them, so nothing shows while a HyperDeck is cued or holds. Sound and timecode stay in step with the picture.
- **Remove stray colour** where the key is fully transparent.

**Set up for HyperDeck to ATEM**, or the preset of the same name, does it in one click and works with Export all. Dark graphics and bright glows can fool the check, so look at the result on the ATEM.

## XPression Clip Store says 50i for a 50p clip
Clips reach the Clip Store through XPression's INcoder, which has its own **Default Frame Rate** for each watched folder (INcoder Manager, Configuration, Sources). Set it to match your clips. **Settings, Tag file names** adds the INcoder's own `{PG}`, `{UFF}` or `{LFF}` tag to each file name so it is told which it is.

## Smaller files, same quality
The switch under the queue (on to start with) drops wasted space only. ProRes 4444 becomes 422 HQ when the source has no key and no RGB or 4:4:4 colour (no visible difference), and PNG and TIFF are packed tighter with identical pictures. Everything else is left alone, including the HyperDeck ProRes 4444 preset and TGA for ATEM.
For graphics, **Lossless MOV for graphics** keeps every pixel and the key, at a fraction of the size of an uncompressed AVI. For camera footage it is bigger than ProRes.

## Export location and speed
- **Export to** (bottom left) saves next to each source file or into any folder you choose. The last six folders stay in the list. If a drive is unplugged, the job stops with a message rather than saving somewhere unexpected.
- **H.265 sources on a Mac** are read by the video chip, which gives the same pictures several times faster. If it fails, the processor takes over.
- **ProRes on a Mac** can use Apple's encoder (Video tab, Encoder). It is about four times faster, with slightly less colour detail, so the processor stays the default. Progressive only.

## Matching audio levels

**Match audio levels**, under the queue, brings every file to the same loudness. Choose a standard (−23 LUFS for EBU R 128, for example), your own target, or match peaks. **Max level** is the ceiling, from −20 to 0 dBTP. If a file can't reach the target without going over the maximum, the maximum wins and the app tells you.

To set one file differently, leave that off and use the file's Audio tab.

## XPression AVI

XPression's own codec (XPVC) belongs to Ross and only exists for Windows, so it can't be shipped inside this app.

| Where you are | What to use |
|---|---|
| Windows PC with XPression, or with Ross's codec installer | **XPression AVI** presets. These write real XPVC files with fill and key, and can read XPVC files too. |
| Mac, or a PC without the codec | **ProRes 4444 for XPression**, which XPression imports. |
| Anywhere, going through Ross's XPression Video Coder | **Uncompressed AVI** |

Quality and colour settings for XPVC are Ross's: open them with **Codec settings** at the top of the window.

## Frame rate conversion

| Method | What it does |
|---|---|
| Repeat or drop frames | Sharpest. Best for graphics, and for 25 to 50 |
| Blend frames | Smoother, slightly soft |
| Motion compensated | Builds new in-between frames. Slow |
| Change speed to fit | Keeps every frame (23.976 to 25, for example). Sound stays in pitch |

Interlaced output is built from real fields at twice the frame rate. Interlaced sources are deinterlaced only when they need to be.

## Not supported

- **Blackmagic RAW (.braw)** and **RED (.r3d)**: both need their maker's own decoder. Export from DaVinci Resolve first.

- **Making HAP on Windows**: the FFmpeg bundled there has no HAP encoder. Point the app at a fuller FFmpeg in Settings to turn it on. The Mac version can make HAP.

## Building

Every push to `main` builds the Mac `.dmg` and the Windows installer and portable `.exe`. Raise `version` in `package.json` and the workflow also publishes a Release, which installed copies pick up by themselves: they check on opening and every four hours, download it, and install it when the app is closed (or straight away with **Restart now**). See `SIGNING.md` for code signing.

```
npm install
npm run fetch-ffmpeg     # or have ffmpeg and ffprobe on your PATH
npm start
npm test                 # quick checks
npm run test:matrix      # about 500 real transcodes, takes a while
```

- `src/formats.js`: every codec, container, size, rate and preset
- `src/command.js`: turns settings into FFmpeg arguments
- `src/engine.js`: reads files and runs jobs
- `native/vfwbridge.c`: the Windows helper that drives Ross's codec (`native/build.sh` rebuilds it)

## Licence

GPL-3.0-or-later. The installers include FFmpeg (6.0 on Mac, 6.1.1 on Windows), built with GPL parts such as x264 and x265. Fonts are under the SIL Open Font Licence.
