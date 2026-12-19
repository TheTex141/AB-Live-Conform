// AB LIVE Transcoder — VfW bridge (Windows only)
// FFmpeg has no XPression (XPVC) encoder or decoder. Ross ship theirs as a Video for Windows codec, so this
// small program drives whichever VfW codec is installed on the PC and reads/writes the AVI itself (OpenDML, so >2 GB is fine).
//
//   vfwbridge info      --fourcc XPVC
//   vfwbridge configure --fourcc XPVC --state state.bin
//   vfwbridge encode    --fourcc XPVC --w W --h H --num N --den D --out f.avi [--bits 32|24] [--pcm a.raw --ar 48000 --ac 2 --abits 16] [--quality 0-10000] [--state state.bin]
//        stdin:  raw BGRA/BGR frames, bottom-up (rows padded to 4 bytes)
//   vfwbridge decode    --in f.avi [--start N] [--count N]
//        stdout: raw BGRA frames, top-down
#define WIN32_LEAN_AND_MEAN
#define _FILE_OFFSET_BITS 64
#include <windows.h>
#include <mmsystem.h>
#include <vfw.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <io.h>
#include <fcntl.h>
#include <shellapi.h>

static void die(const char *m, long code) { fprintf(stderr, "error=%s (%ld)\n", m, code); fflush(stderr); ExitProcess(2); }
static DWORD cc4(const wchar_t *s) { char c[4] = {' ',' ',' ',' '}; for (int i = 0; i < 4 && s[i]; i++) c[i] = (char)s[i]; return mmioFOURCC(c[0], c[1], c[2], c[3]); }

static int argc_; static wchar_t **argv_;
static const wchar_t *opt(const wchar_t *name, const wchar_t *def) {
  for (int i = 2; i + 1 < argc_; i++) if (!wcscmp(argv_[i], name)) return argv_[i + 1];
  return def;
}
static long long optn(const wchar_t *name, long long def) { const wchar_t *v = opt(name, NULL); return v ? _wtoi64(v) : def; }

static size_t read_full(FILE *f, void *buf, size_t n) {
  size_t got = 0; while (got < n) { size_t r = fread((char *)buf + got, 1, n - got, f); if (!r) break; got += r; } return got;
}

static HIC open_codec(DWORD fcc, UINT mode) {
  HIC h = ICOpen(ICTYPE_VIDEO, fcc, mode);
  return h;
}
static void load_state(HIC h, const wchar_t *path) {
  if (!path) return;
  FILE *f = _wfopen(path, L"rb"); if (!f) return;
  fseek(f, 0, SEEK_END); long n = ftell(f); fseek(f, 0, SEEK_SET);
  if (n > 0 && n < 1 << 20) { void *b = malloc(n); if (read_full(f, b, n) == (size_t)n) ICSetState(h, b, n); free(b); }
  fclose(f);
}
static void bmi(BITMAPINFOHEADER *b, int w, int h, int bits) {
  memset(b, 0, sizeof *b); b->biSize = sizeof *b; b->biWidth = w; b->biHeight = h; b->biPlanes = 1; b->biBitCount = (WORD)bits;
  b->biCompression = BI_RGB; b->biSizeImage = (DWORD)(((w * bits / 8 + 3) & ~3) * h);
}

// ------------------------------------------------------------------ info / configure
static void json_w(const wchar_t *s) {
  char u[1024]; WideCharToMultiByte(CP_UTF8, 0, s, -1, u, sizeof u, NULL, NULL); u[1023] = 0;
  putchar('"'); for (char *p = u; *p; p++) { if (*p == '"' || *p == '\\') putchar('\\'); if ((unsigned char)*p >= 32) putchar(*p); } putchar('"');
}
static int cmd_info(void) {
  DWORD fcc = cc4(opt(L"--fourcc", L"XPVC"));
  HIC e = open_codec(fcc, ICMODE_COMPRESS), d = open_codec(fcc, ICMODE_DECOMPRESS);
  ICINFO ii; memset(&ii, 0, sizeof ii); ii.dwSize = sizeof ii;
  if (e) ICGetInfo(e, &ii, sizeof ii); else if (d) ICGetInfo(d, &ii, sizeof ii);
  int a32 = 0, a24 = 0;
  if (e) { BITMAPINFOHEADER b; bmi(&b, 1920, 1080, 32); a32 = ICCompressQuery(e, &b, NULL) == ICERR_OK; bmi(&b, 1920, 1080, 24); a24 = ICCompressQuery(e, &b, NULL) == ICERR_OK; }
  printf("{\"bits\":%d,\"encode\":%s,\"decode\":%s,\"bgra\":%s,\"bgr\":%s,\"configure\":%s,\"name\":", (int)sizeof(void *) * 8,
    e ? "true" : "false", d ? "true" : "false", a32 ? "true" : "false", a24 ? "true" : "false", e && ICQueryConfigure(e) ? "true" : "false");
  json_w(ii.szDescription); printf("}\n");
  if (e) ICClose(e);
  if (d) ICClose(d);
  return 0;
}
static int cmd_configure(void) {
  HIC h = open_codec(cc4(opt(L"--fourcc", L"XPVC")), ICMODE_COMPRESS);
  if (!h) die("The codec is not installed on this PC", 0);
  const wchar_t *st = opt(L"--state", NULL);
  load_state(h, st);
  LRESULT r = ICConfigure(h, GetForegroundWindow());
  if (st && r == ICERR_OK) {
    DWORD n = ICGetStateSize(h);
    if ((long)n > 0 && n < 1u << 20) { void *b = calloc(1, n); ICGetState(h, b, n); FILE *f = _wfopen(st, L"wb"); if (f) { fwrite(b, 1, n, f); fclose(f); } free(b); }
  }
  ICClose(h); return 0;
}

// ------------------------------------------------------------------ AVI writer (OpenDML / AVI 2.0)
#define RIFF_MAX 1000000000LL          // start a new RIFF segment after ~1 GB
#define SUPER 1024                     // super-index slots per stream
typedef struct { uint64_t off; uint32_t size, dur; } Super;
typedef struct { uint32_t off, size; } Ent;
typedef struct { char id[5], ix[5]; Super *sup; int nsup; Ent *e; int n, cap; long long superPos, lenPos; uint32_t tick; uint64_t total; uint32_t maxsz; long long maxPos; } Strm;
static FILE *O;
static void w32(uint32_t v) { fwrite(&v, 4, 1, O); }
static void w16(uint16_t v) { fwrite(&v, 2, 1, O); }
static void w64(uint64_t v) { fwrite(&v, 8, 1, O); }
static void wcc(const char *s) { fwrite(s, 4, 1, O); }
static long long pos_(void) { return _ftelli64(O); }
static void patch32(long long pos, uint32_t v) { long long p = pos_(); _fseeki64(O, pos, SEEK_SET); w32(v); _fseeki64(O, p, SEEK_SET); }
static long long begin(const char *id) { wcc(id); long long p = pos_(); w32(0); return p; }
static long long beginl(const char *l, const char *id) { long long p = begin(l); wcc(id); return p; }
static void end(long long p) { long long e = pos_(); patch32(p, (uint32_t)(e - p - 4)); if (e & 1) fputc(0, O); }

static Strm S[2]; static int NS = 1, riffs = 0; static long long riffPos, moviPos, moviBase; static uint32_t framesFirst = 0;
typedef struct { char id[4]; uint32_t flags, off, size; } Idx1;
static Idx1 *I1; static int nI1 = 0, capI1 = 0;

static void super_placeholder(Strm *s) {
  long long p = begin("indx"); s->superPos = pos_();
  w16(4); fputc(0, O); fputc(0, O); w32(0); wcc(s->id); w32(0); w32(0); w32(0);
  for (int i = 0; i < SUPER; i++) { w64(0); w32(0); w32(0); }
  end(p);
}
static void start_riff(void) {
  riffPos = beginl("RIFF", "AVIX"); moviPos = beginl("LIST", "movi"); moviBase = moviPos + 4;
}
static void finish_riff(void) {
  for (int k = 0; k < NS; k++) {                      // standard index (ix00 / ix01) per RIFF
    Strm *s = &S[k]; if (!s->n) continue;
    if (s->nsup >= SUPER) die("File is too large for the AVI index", 0);
    long long at = pos_(); long long p = begin(s->ix);
    w16(2); fputc(0, O); fputc(1, O); w32(s->n); wcc(s->id); w64((uint64_t)moviBase); w32(0);
    uint32_t dur = 0;
    for (int i = 0; i < s->n; i++) { w32(s->e[i].off); w32(s->e[i].size); dur += k == 0 ? 1 : (s->e[i].size & 0x7fffffff) / s->tick; }
    end(p);
    s->sup[s->nsup].off = (uint64_t)at; s->sup[s->nsup].size = (uint32_t)(pos_() - at); s->sup[s->nsup].dur = dur; s->nsup++; s->n = 0;
  }
  end(moviPos);
  if (riffs == 0) {                                   // legacy idx1 for the first RIFF
    long long p = begin("idx1");
    for (int i = 0; i < nI1; i++) { fwrite(I1[i].id, 4, 1, O); w32(I1[i].flags); w32(I1[i].off); w32(I1[i].size); }
    end(p); framesFirst = (uint32_t)S[0].total;
  }
  end(riffPos); riffs++;
}
static void put_chunk(int k, const void *data, uint32_t size, int key) {
  Strm *s = &S[k];
  if (pos_() - riffPos > RIFF_MAX && k == 0) { finish_riff(); start_riff(); }
  if (s->n == s->cap) { s->cap = s->cap ? s->cap * 2 : 4096; s->e = realloc(s->e, s->cap * sizeof(Ent)); }
  long long at = pos_(); wcc(s->id); w32(size);
  if (size && fwrite(data, 1, size, O) != size) die("Could not write the file — is the disk full?", (long)GetLastError());
  if (size & 1) fputc(0, O);
  s->e[s->n].off = (uint32_t)(at + 8 - moviBase); s->e[s->n].size = size | (key ? 0 : 0x80000000u); s->n++;
  if (riffs == 0) {
    if (nI1 == capI1) { capI1 = capI1 ? capI1 * 2 : 8192; I1 = realloc(I1, capI1 * sizeof(Idx1)); }
    memcpy(I1[nI1].id, s->id, 4); I1[nI1].flags = key ? AVIIF_KEYFRAME : 0; I1[nI1].off = (uint32_t)(at - moviBase); I1[nI1].size = size; nI1++;
  }
  s->total += k == 0 ? 1 : size / s->tick;
  if (size > s->maxsz) s->maxsz = size;
}

static int cmd_encode(void) {
  DWORD fcc = cc4(opt(L"--fourcc", L"XPVC"));
  int w = (int)optn(L"--w", 0), h = (int)optn(L"--h", 0), bits = (int)optn(L"--bits", 32);
  uint32_t num = (uint32_t)optn(L"--num", 25), den = (uint32_t)optn(L"--den", 1);
  int ar = (int)optn(L"--ar", 48000), ac = (int)optn(L"--ac", 2), ab = (int)optn(L"--abits", 16);
  const wchar_t *out = opt(L"--out", NULL), *pcm = opt(L"--pcm", NULL);
  if (!w || !h || !out || !num || !den) die("Bad arguments", 0);
  HIC hic = open_codec(fcc, ICMODE_COMPRESS);
  if (!hic) die("The XPression Video Codec is not installed on this PC", 0);
  load_state(hic, opt(L"--state", NULL));
  BITMAPINFOHEADER in; bmi(&in, w, h, bits);
  LRESULT r = ICCompressQuery(hic, &in, NULL);
  if (r != ICERR_OK) die("The codec does not accept this frame size or format", (long)r);
  LONG fs = (LONG)ICCompressGetFormatSize(hic, &in); if (fs < (LONG)sizeof(BITMAPINFOHEADER)) die("The codec gave no output format", fs);
  BITMAPINFOHEADER *of = calloc(1, fs + 64);
  if ((r = ICCompressGetFormat(hic, &in, of)) != ICERR_OK) die("The codec gave no output format", (long)r);
  ICCOMPRESSFRAMES icf; memset(&icf, 0, sizeof icf); icf.lFrameCount = 0x7fffffff; icf.dwRate = num; icf.dwScale = den; icf.lKeyRate = 1;
  long q = (long)optn(L"--quality", -1); icf.lQuality = q < 0 ? (LONG)ICGetDefaultQuality(hic) : q;
  ICSendMessage(hic, ICM_COMPRESS_FRAMES_INFO, (DWORD_PTR)&icf, sizeof icf);      // optional: codecs may ignore it
  DWORD maxOut = ICCompressGetSize(hic, &in, of); if ((LONG)maxOut <= 0) maxOut = in.biSizeImage * 2;
  if ((r = ICCompressBegin(hic, &in, of)) != ICERR_OK) die("The codec would not start", (long)r);

  O = _wfopen(out, L"wb+"); if (!O) die("Could not create the output file", (long)GetLastError());
  setvbuf(O, NULL, _IOFBF, 1 << 20);
  FILE *A = pcm ? _wfopen(pcm, L"rb") : NULL; NS = A ? 2 : 1;
  int block = ac * ab / 8;
  strcpy(S[0].id, "00dc"); strcpy(S[0].ix, "ix00"); S[0].tick = 1; strcpy(S[1].id, "01wb"); strcpy(S[1].ix, "ix01"); S[1].tick = block;
  for (int k = 0; k < 2; k++) S[k].sup = calloc(SUPER, sizeof(Super));

  // ---- headers
  riffPos = beginl("RIFF", "AVI "); long long hdrl = beginl("LIST", "hdrl");
  long long avih = begin("avih"); long long avihAt = pos_();
  w32((uint32_t)(1000000ULL * den / num)); w32(0); w32(0); w32(AVIF_HASINDEX | AVIF_ISINTERLEAVED | 0x800 /* trust ck type */);
  w32(0); w32(0); w32(NS); w32(0); w32(w); w32(h); w32(0); w32(0); w32(0); w32(0); end(avih);
  long long strl = beginl("LIST", "strl"); long long sh = begin("strh");
  wcc("vids"); fwrite(&of->biCompression, 4, 1, O); w32(0); w16(0); w16(0); w32(0); w32(den); w32(num); w32(0);
  S[0].lenPos = pos_(); w32(0); S[0].maxPos = pos_(); w32(0); w32(0xffffffff); w32(0); w16(0); w16(0); w16(w); w16(h); end(sh);
  sh = begin("strf"); fwrite(of, 1, fs, O); end(sh); super_placeholder(&S[0]); end(strl);
  if (A) {
    strl = beginl("LIST", "strl"); sh = begin("strh");
    wcc("auds"); w32(0); w32(0); w16(0); w16(0); w32(0); w32(block); w32(ar * block); w32(0);
    S[1].lenPos = pos_(); w32(0); S[1].maxPos = pos_(); w32(0); w32(0xffffffff); w32(block); w16(0); w16(0); w16(0); w16(0); end(sh);
    sh = begin("strf"); w16(WAVE_FORMAT_PCM); w16(ac); w32(ar); w32(ar * block); w16(block); w16(ab); w16(0); end(sh); super_placeholder(&S[1]); end(strl);
  }
  long long odml = beginl("LIST", "odml"); long long dm = begin("dmlh"); long long dmlhAt = pos_(); w32(0); for (int i = 0; i < 61; i++) w32(0); end(dm); end(odml);
  end(hdrl);
  moviPos = beginl("LIST", "movi"); moviBase = moviPos + 4;      // movi list data starts at its 'movi' tag

  // ---- frames
  _setmode(_fileno(stdin), _O_BINARY); setvbuf(stdin, NULL, _IOFBF, 4 << 20);
  unsigned char *frame = malloc(in.biSizeImage), *comp = malloc(maxOut + 4096), *abuf = malloc((size_t)(ar * (uint64_t)den / num + 2) * block);
  uint64_t n = 0, sent = 0;
  for (;;) {
    size_t got = read_full(stdin, frame, in.biSizeImage);
    if (got < in.biSizeImage) break;
    DWORD ck = 0, fl = 0; BITMAPINFOHEADER o = *of; o.biSizeImage = maxOut;
    memcpy(of, &o, sizeof o);
    r = ICCompress(hic, ICCOMPRESS_KEYFRAME, of, comp, &in, frame, &ck, &fl, (LONG)n, 0, icf.lQuality, NULL, NULL);
    if (r != ICERR_OK) die("The codec failed to compress a frame", (long)r);
    put_chunk(0, comp, of->biSizeImage, 1);
    n++;
    if (A) {                                          // keep sound locked to picture, frame by frame
      uint64_t want = n * (uint64_t)ar * den / num; uint32_t need = (uint32_t)(want - sent);
      size_t b = fread(abuf, 1, (size_t)need * block, A); if (b < (size_t)need * block) memset(abuf + b, 0, (size_t)need * block - b);
      put_chunk(1, abuf, need * block, 1); sent = want;
    }
    if (n % 10 == 0) { fprintf(stderr, "frame=%llu\n", (unsigned long long)n); fflush(stderr); }
  }
  if (!n) die("No video frames arrived", 0);
  finish_riff();
  // ---- patch lengths and super indexes
  patch32(avihAt + 16, framesFirst); patch32(avihAt + 4, (uint32_t)((double)S[0].maxsz * num / den)); patch32(avihAt + 28, S[0].maxsz);
  patch32(dmlhAt, (uint32_t)n);
  for (int k = 0; k < NS; k++) {
    Strm *s = &S[k]; patch32(s->lenPos, (uint32_t)s->total); patch32(s->maxPos, s->maxsz); patch32(s->superPos + 4, s->nsup);
    _fseeki64(O, s->superPos + 24, SEEK_SET);
    for (int i = 0; i < s->nsup; i++) { w64(s->sup[i].off); w32(s->sup[i].size); w32(s->sup[i].dur); }
    _fseeki64(O, 0, SEEK_END);
  }
  if (fflush(O) || fclose(O)) die("Could not finish the file — is the disk full?", (long)GetLastError());
  ICCompressEnd(hic); ICClose(hic);
  fprintf(stderr, "frame=%llu\ndone=1\n", (unsigned long long)n);
  return 0;
}

// ------------------------------------------------------------------ AVI reader + decode
typedef struct { uint64_t off; uint32_t size; } Pkt;
static Pkt *P; static size_t nP = 0, capP = 0;
static BITMAPINFOHEADER *inFmt = NULL; static int vstream = -1, curStream = -1;
static void walk(FILE *f, uint64_t pos, uint64_t endp, int depth) {
  unsigned char hd[12]; char lastType[5] = "";
  while (pos + 8 <= endp) {
    _fseeki64(f, pos, SEEK_SET); if (fread(hd, 1, 8, f) != 8) return;
    uint32_t sz; memcpy(&sz, hd + 4, 4);
    if (!memcmp(hd, "RIFF", 4) || !memcmp(hd, "LIST", 4)) {
      if (fread(hd + 8, 1, 4, f) != 4) return;
      uint64_t e = pos + 8 + sz; if (e > endp || sz == 0) e = endp;
      if (!memcmp(hd + 8, "strl", 4)) curStream++;
      if (depth < 5) walk(f, pos + 12, e, depth + 1);
    } else if (!memcmp(hd, "strh", 4)) {
      if (fread(lastType, 1, 4, f) == 4 && !memcmp(lastType, "vids", 4) && vstream < 0) vstream = curStream;
    } else if (!memcmp(hd, "strf", 4) && vstream == curStream && !inFmt && sz >= 40 && sz < 1 << 20) {
      inFmt = calloc(1, sz + 64); if (fread(inFmt, 1, sz, f) != sz) return;
    } else if (vstream >= 0 && hd[0] == '0' + vstream / 10 && hd[1] == '0' + vstream % 10 && hd[2] == 'd' && (hd[3] == 'c' || hd[3] == 'b')) {
      if (nP == capP) { capP = capP ? capP * 2 : 8192; P = realloc(P, capP * sizeof(Pkt)); }
      P[nP].off = pos + 8; P[nP].size = sz; nP++;
    }
    pos += 8 + (uint64_t)sz + (sz & 1);
  }
}
static int cmd_decode(void) {
  FILE *f = _wfopen(opt(L"--in", L""), L"rb"); if (!f) die("Could not open the file", (long)GetLastError());
  _fseeki64(f, 0, SEEK_END); uint64_t len = _ftelli64(f); walk(f, 0, len, 0);
  if (!inFmt || !nP) die("No video was found in this AVI", 0);
  HIC hic = open_codec(inFmt->biCompression, ICMODE_DECOMPRESS);
  if (!hic) die("The XPression Video Codec is not installed on this PC", 0);
  int w = inFmt->biWidth, h = abs(inFmt->biHeight);
  BITMAPINFOHEADER of; bmi(&of, w, h, 32);
  LRESULT r = ICDecompressQuery(hic, inFmt, &of); if (r != ICERR_OK) die("The codec cannot decode this file to RGB", (long)r);
  if ((r = ICDecompressBegin(hic, inFmt, &of)) != ICERR_OK) die("The codec would not start", (long)r);
  _setmode(_fileno(stdout), _O_BINARY); setvbuf(stdout, NULL, _IOFBF, 4 << 20);
  uint64_t start = (uint64_t)optn(L"--start", 0), count = (uint64_t)optn(L"--count", (long long)nP);
  if (start >= nP) start = nP - 1;
  unsigned char *buf = NULL, *img = calloc(1, of.biSizeImage); size_t cap = 0; int stride = w * 4;
  for (uint64_t i = start; i < nP && i < start + count; i++) {
    if (P[i].size) {                                  // zero-length chunk = repeat the last frame
      if (P[i].size > cap) { cap = P[i].size + 65536; buf = realloc(buf, cap); }
      _fseeki64(f, P[i].off, SEEK_SET); if (read_full(f, buf, P[i].size) != P[i].size) break;
      inFmt->biSizeImage = P[i].size;
      if ((r = ICDecompress(hic, 0, inFmt, buf, &of, img)) < 0) die("The codec failed to decode a frame", (long)r);
    }
    for (int y = h - 1; y >= 0; y--) if (fwrite(img + (size_t)y * stride, 1, stride, stdout) != (size_t)stride) ExitProcess(0);
  }
  fflush(stdout); ICDecompressEnd(hic); ICClose(hic); return 0;
}

int main(void) {
  argv_ = CommandLineToArgvW(GetCommandLineW(), &argc_);
  SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOOPENFILEERRORBOX);
  if (argc_ < 2) die("Usage: vfwbridge info|configure|encode|decode", 0);
  if (!wcscmp(argv_[1], L"info")) return cmd_info();
  if (!wcscmp(argv_[1], L"configure")) return cmd_configure();
  if (!wcscmp(argv_[1], L"encode")) return cmd_encode();
  if (!wcscmp(argv_[1], L"decode")) return cmd_decode();
  die("Unknown command", 0); return 1;
}
