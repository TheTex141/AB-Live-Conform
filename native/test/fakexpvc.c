// TEST ONLY. A stand-in VfW codec registered as "XPVC" so the bridge can be exercised without Ross's software.
// It stores the raw BGRA frame XORed with 0x5A — enough to prove frames go through a codec and come back intact.
#include <windows.h>
#include <mmsystem.h>
#include <vfw.h>
#define XPVC mmioFOURCC('X','P','V','C')
static void x(unsigned char *d, const unsigned char *s, DWORD n) { for (DWORD i = 0; i < n; i++) d[i] = s[i] ^ 0x5A; }
LRESULT WINAPI DriverProc(DWORD_PTR id, HDRVR h, UINT m, LPARAM a, LPARAM b) {
  switch (m) {
    case DRV_LOAD: case DRV_FREE: case DRV_ENABLE: case DRV_DISABLE: case DRV_CLOSE: return 1;
    case DRV_OPEN: return 1;
    case ICM_GETINFO: { ICINFO *i = (ICINFO *)a; memset(i, 0, sizeof *i); i->dwSize = sizeof *i; i->fccType = ICTYPE_VIDEO; i->fccHandler = XPVC; i->dwVersionICM = ICVERSION; lstrcpyW(i->szDescription, L"Fake XPVC (test)"); return sizeof *i; }
    case ICM_COMPRESS_QUERY: { BITMAPINFOHEADER *i = (void *)a; return i->biCompression == BI_RGB && i->biBitCount >= 24 ? ICERR_OK : ICERR_BADFORMAT; }
    case ICM_COMPRESS_GET_FORMAT: if (!b) return sizeof(BITMAPINFOHEADER); *(BITMAPINFOHEADER *)b = *(BITMAPINFOHEADER *)a; ((BITMAPINFOHEADER *)b)->biCompression = XPVC; return ICERR_OK;
    case ICM_COMPRESS_GET_SIZE: return ((BITMAPINFOHEADER *)a)->biSizeImage;
    case ICM_COMPRESS_BEGIN: case ICM_COMPRESS_END: case ICM_DECOMPRESS_BEGIN: case ICM_DECOMPRESS_END: case ICM_COMPRESS_FRAMES_INFO: return ICERR_OK;
    case ICM_COMPRESS: { ICCOMPRESS *c = (void *)a; DWORD n = c->lpbiInput->biSizeImage; x(c->lpOutput, c->lpInput, n); c->lpbiOutput->biSizeImage = n; if (c->lpdwFlags) *c->lpdwFlags = AVIIF_KEYFRAME; return ICERR_OK; }
    case ICM_DECOMPRESS_QUERY: return ((BITMAPINFOHEADER *)a)->biCompression == XPVC ? ICERR_OK : ICERR_BADFORMAT;
    case ICM_DECOMPRESS: { ICDECOMPRESS *c = (void *)a; x(c->lpOutput, c->lpInput, c->lpbiInput->biSizeImage); return ICERR_OK; }
    case ICM_GETDEFAULTQUALITY: *(DWORD *)a = 7500; return ICERR_OK;
  }
  return m < DRV_USER ? 1 : ICERR_UNSUPPORTED;
}
