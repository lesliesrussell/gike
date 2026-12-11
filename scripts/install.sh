#!/bin/sh
# Install a verified prebuilt Gike release. No Bun, Rust or root access required.
set -eu
usage() { echo 'Usage: sh install.sh [--archive FILE.tar.gz] [--prefix DIRECTORY]'; }
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
prefix=${GIKE_INSTALL_PREFIX:-"$HOME/.local"}
archive=''
while [ "$#" -gt 0 ]; do
 case "$1" in
  --archive|--prefix) option=$1; shift; [ "$#" -gt 0 ] || { usage >&2; exit 1; }; if [ "$option" = --archive ]; then archive=$1; else prefix=$1; fi ;;
  --help|-h) usage; exit 0 ;;
  *) usage >&2; exit 1 ;;
 esac
 shift
done
case $(uname -s) in Darwin) platform=darwin ;; Linux) platform=linux ;; *) echo 'Gike releases support macOS and Linux.' >&2; exit 1 ;; esac
case $(uname -m) in arm64|aarch64) arch=arm64 ;; x86_64|amd64) arch=x64 ;; *) echo 'Unsupported CPU architecture.' >&2; exit 1 ;; esac
if [ -z "$archive" ]; then
 archive="$script_dir/gike-$platform-$arch.tar.gz"
 [ -f "$archive" ] || archive="$script_dir/../dist/gike-$platform-$arch.tar.gz"
fi
case "$archive" in /*) ;; *) archive="$PWD/$archive" ;; esac
[ -f "$archive" ] && [ -f "$archive.sha256" ] || { echo 'Release archive/checksum missing. Download the matching install bundle, or build with bun run build.' >&2; exit 1; }
case "$prefix" in /*) ;; *) prefix="$PWD/$prefix" ;; esac
checksum() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1"; else echo 'Install sha256sum or shasum to verify this release.' >&2; exit 1; fi; }
verify() {
 expected=$(awk 'NR==1 {print $1}' "$2")
 [ "${#expected}" -eq 64 ] || { echo 'Invalid checksum file.' >&2; exit 1; }
 case "$expected" in *[!0-9a-f]*) echo 'Invalid checksum file.' >&2; exit 1 ;; esac
 actual=$(checksum "$1"); actual=${actual%% *}
 [ "$actual" = "$expected" ] || { echo 'Checksum mismatch. Nothing was installed.' >&2; exit 1; }
}
verify "$archive" "$archive.sha256"
# Extract only the two expected regular files; reject links and path traversal.
entries=$(tar -tzf "$archive")
[ "$entries" = "$(printf 'gike\ngike.sha256')" ] || { echo 'Unexpected release archive contents.' >&2; exit 1; }
types=$(tar -tvzf "$archive" | cut -c1)
[ "$types" = "$(printf '%s\n%s' - -)" ] || { echo 'Release archive must contain regular files only.' >&2; exit 1; }
staging=$(mktemp -d "${TMPDIR:-/tmp}/gike-install.XXXXXX")
install_tmp=''
cleanup() { if [ -n "$install_tmp" ]; then rm -f -- "$install_tmp"; fi; rm -rf -- "$staging"; }
trap cleanup EXIT HUP INT TERM
tar -xzf "$archive" -C "$staging" gike gike.sha256
verify "$staging/gike" "$staging/gike.sha256"
chmod 755 "$staging/gike"
# Verify architecture/runtime compatibility before replacing an installed binary.
if ! "$staging/gike" --version >/dev/null; then echo "This release cannot run on this system. Nothing was installed." >&2; exit 1; fi
mkdir -p "$prefix/bin"
[ ! -L "$prefix/bin/gike" ] || { echo 'Install target is a symlink; choose another prefix.' >&2; exit 1; }
[ ! -d "$prefix/bin/gike" ] || { echo 'Install target is a directory.' >&2; exit 1; }
install_tmp=$(mktemp "$prefix/bin/.gike-install.XXXXXX")
cp "$staging/gike" "$install_tmp"
chmod 755 "$install_tmp"
mv -f -- "$install_tmp" "$prefix/bin/gike"
install_tmp=''
printf 'Installed %s\nStart: "%s"\n' "$prefix/bin/gike" "$prefix/bin/gike"
case ":$PATH:" in *":$prefix/bin:"*) ;; *) printf 'To use the gike command, add this directory to PATH: %s\n' "$prefix/bin" ;; esac
