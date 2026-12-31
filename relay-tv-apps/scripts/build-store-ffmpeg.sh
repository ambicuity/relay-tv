#!/bin/bash
# Builds the ffmpeg and ffprobe of the Mac App Store version from FFmpeg's official source, for both kinds of Mac.
# The App Store's terms do not fit the GPL, so nothing GPL is enabled (no x264/x265): FFmpeg is then under the
# LGPL 2.1. Encoding uses the Mac's own VideoToolbox and secure connections use the Mac's Secure Transport.
#   scripts/build-store-ffmpeg.sh <folder for the source and objects>
set -euo pipefail
VERSION=9.1
SHA256=1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433
OUT="$(cd "$(dirname "$0")/../desktop" && pwd)/build/media-bin"
WORK="${1:?folder for the build}"
JOBS=6
mkdir -p "$WORK" "$OUT"; cd "$WORK"
TAR="ffmpeg-$VERSION.tar.xz"
[ -f "$TAR" ] || curl -sfL -o "$TAR" "https://ffmpeg.org/releases/$TAR"
echo "$SHA256  $TAR" | shasum -a 256 -c -
[ -d "ffmpeg-$VERSION" ] || tar xf "$TAR"
for ARCH in arm64 x86_64; do
  NAME=$([ "$ARCH" = arm64 ] && echo arm64 || echo x64)
  mkdir -p "$ARCH"; cd "$ARCH"
  EXTRA=(); [ "$ARCH" = x86_64 ] && EXTRA=(--enable-cross-compile --target-os=darwin --disable-x86asm)
  "../ffmpeg-$VERSION/configure" --arch="$ARCH" --cc="clang -arch $ARCH" ${EXTRA[@]+"${EXTRA[@]}"} \
    --extra-cflags="-mmacosx-version-min=12.0" --extra-ldflags="-mmacosx-version-min=12.0" \
    --disable-autodetect --enable-videotoolbox --enable-audiotoolbox --enable-securetransport --enable-zlib \
    --disable-ffplay --disable-doc --disable-debug --disable-avdevice --disable-shared --enable-static > configure.log
  grep -E "^License" configure.log
  make -j"$JOBS" ffmpeg ffprobe > make.log 2>&1
  for TOOL in ffmpeg ffprobe; do cp "$TOOL" "$OUT/$TOOL-mas-$NAME"; strip "$OUT/$TOOL-mas-$NAME"; done
  cd ..
done
ls -l "$OUT" | grep mas
