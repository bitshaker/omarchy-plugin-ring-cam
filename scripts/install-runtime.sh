#!/bin/bash
# Install the plugin's reviewed production lock without touching upstream's
# package metadata, user configuration or the running service during download.
set -euo pipefail
umask 077
source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
ring_dir=$1
node_binary=$2
npm_cli=$3
stage=$(mktemp -d "$(dirname "$ring_dir")/.runtime.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT

install -m 600 "$source_dir"/runtime/node/package{,-lock}.json "$stage/"
npm_command() { "$node_binary" "$npm_cli" --prefix "$stage" "$@"; }
npm_command ci --omit=dev --ignore-scripts --no-audit --no-fund
(
  cd "$stage"
  "$node_binary" --input-type=module <<'JS'
import { RingApi } from '@tsightler/ring-client-api';
import { RingRestClient } from './node_modules/@tsightler/ring-client-api/lib/rest-client.js';
import { WeriftPeerConnection } from './node_modules/@tsightler/ring-client-api/lib/streaming/peer-connection.js';
if (typeof RingApi !== 'function' || typeof RingRestClient !== 'function')
  throw new Error('Incompatible Ring client');
await new WeriftPeerConnection().close();
JS
)
npm_command audit --omit=dev --json >"$stage/audit.json" 2>/dev/null || true
if ! jq -er '.metadata.vulnerabilities | select(.total != null) |
    "Production dependency audit: \(.critical) critical, \(.high) high, \(.moderate) moderate, \(.low) low."' "$stage/audit.json"; then
  echo "Dependency audit unavailable. Using the verified production lock."
fi

[[ -d $stage/node_modules && ! -L $stage/node_modules && ! -L $ring_dir/node_modules ]]
if [[ -d $ring_dir/node_modules ]]; then
  mv -T "$ring_dir/node_modules" "$stage/previous"
fi
if ! mv -T "$stage/node_modules" "$ring_dir/node_modules"; then
  [[ ! -d $stage/previous ]] || mv -T "$stage/previous" "$ring_dir/node_modules"
  exit 1
fi
