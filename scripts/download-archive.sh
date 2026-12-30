#!/bin/bash
# The caller supplies a private staging file, verifies its pinned checksum
# before use, and removes partial downloads on exit.
set -euo pipefail
url=$1
output=$2
max_bytes=$3
[[ $max_bytes =~ ^[1-9][0-9]{0,8}$ ]] || exit 2

# Keep the on-disk bound even with no Content-Length or an older curl.
# Read one extra byte to distinguish overflow from an exact-size response.
timeout --kill-after=5s 310s curl -q --fail --silent --show-error \
  --location --max-redirs 5 --proto '=https' --proto-redir '=https' --tlsv1.2 \
  --connect-timeout 20 --max-time 300 --max-filesize "$max_bytes" -- "$url" \
  | head -c "$((max_bytes + 1))" >"$output"
size=$(stat -c %s -- "$output")
if (( size > max_bytes )); then
  echo "Runtime archive exceeds the download limit." >&2
  exit 1
fi
