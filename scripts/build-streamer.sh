#!/bin/bash
# Build from the same immutable source as ring-mqtt. Never fall back to the
# upstream binary, which can only receive its RTSP password on the command line.
set -euo pipefail
umask 077
source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
ring_dir=$1
commit=$2
cache_dir=$3
stage=$(mktemp -d "$(dirname "$ring_dir")/.streamer.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
version=go1.27.5
case "$(uname -m)" in
  x86_64) arch=amd64; digest=174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91 ;;
  aarch64) arch=arm64; digest=6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb ;;
  *) echo "Unsupported ringstream architecture." >&2; exit 1 ;;
esac
archive="$version.linux-$arch.tar.gz"
mkdir -p "$cache_dir"
verify() { printf '%s  %s\n' "$digest" "$1" | sha256sum --check --status; }
if [[ ! -f $cache_dir/$archive ]] || ! verify "$cache_dir/$archive"; then
  echo "Downloading the verified $version build tools…"
  curl -q --fail --location --proto '=https' --proto-redir '=https' --silent --show-error \
    "https://go.dev/dl/$archive" --output "$stage/go.tar.gz"
  verify "$stage/go.tar.gz" || { echo "Go archive checksum mismatch." >&2; exit 1; }
  mv -fT "$stage/go.tar.gz" "$cache_dir/$archive"
fi
tar -xzf "$cache_dir/$archive" -C "$stage"
git -C "$ring_dir" archive "$commit" 'ringstream/*.go' lib/streamer.js | tar -xf - -C "$stage"
cd "$stage"
git apply --whitespace=error "$source_dir/runtime/ringstream/secure.patch"
cp "$source_dir"/runtime/ringstream/go.{mod,sum} ringstream/
export GOENV=off GOWORK=off GOTOOLCHAIN=local CGO_ENABLED=0 GOFLAGS=-modcacherw
export GOPATH="$cache_dir/gopath" GOCACHE="$cache_dir/go-build"
cd ringstream
"$stage/go/bin/go" mod download
"$stage/go/bin/go" mod verify
"$stage/go/bin/go" build -buildvcs=false -mod=readonly -trimpath -o "$stage/helper" .
if [[ ${4:-} == --test ]]; then
  cp "$source_dir/runtime/ringstream/security_test.go" .
  "$stage/go/bin/go" test -buildvcs=false -mod=readonly -count=1 ./...
fi
install -m 755 "$stage/helper" "$ring_dir/ringstream/.helper-new"
mv -fT "$ring_dir/ringstream/.helper-new" "$ring_dir/ringstream/ringstream"
install -m 600 "$stage/lib/streamer.js" "$ring_dir/lib/.streamer-new"
mv -fT "$ring_dir/lib/.streamer-new" "$ring_dir/lib/streamer.js"
