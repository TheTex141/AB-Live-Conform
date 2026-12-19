#!/bin/sh
# Rebuild the Windows XPression helper (Linux/macOS/MSYS with mingw-w64).
set -e; cd "$(dirname "$0")"; mkdir -p bin
for a in x86_64:x64 i686:ia32; do
  ${a%%:*}-w64-mingw32-gcc -O2 -s -static -Wall -municode -o bin/vfwbridge-${a##*:}.exe vfwbridge.c -lvfw32 -lwinmm -lshell32 -luser32 2>/dev/null \
  || ${a%%:*}-w64-mingw32-gcc -O2 -s -static -Wall -o bin/vfwbridge-${a##*:}.exe vfwbridge.c -lvfw32 -lwinmm -lshell32 -luser32
done
