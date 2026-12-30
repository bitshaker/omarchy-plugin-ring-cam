#!/bin/bash

set -euo pipefail

plugin_id="bitshaker.ring-cam"
config_home="${XDG_CONFIG_HOME:-$HOME/.config}"
state_home="${XDG_STATE_HOME:-$HOME/.local/state}"
data_home="${XDG_DATA_HOME:-$HOME/.local/share}"
cache_home="${XDG_CACHE_HOME:-$HOME/.cache}"
plugin_dir="$config_home/omarchy/plugins/$plugin_id"
legacy_dir="$config_home/omarchy/plugins/bitshaker.ring-cameras"
unit_dir="$config_home/systemd/user"
marker_file="$data_home/omarchy-ring/.installed"

if [[ ${1:-} != "--if-plugin-missing" ]]; then
  echo "Refusing cleanup without --if-plugin-missing." >&2
  exit 2
fi

# Both IDs use the same services, credentials and cache during migration.
if [[ -f $plugin_dir/manifest.json || -f $legacy_dir/manifest.json ]]; then
  exit 0
fi

managed_go2rtc=false
if [[ -f $marker_file ]] && grep -q '"managedGo2rtc":true' "$marker_file"; then
  managed_go2rtc=true
fi

systemctl --user disable --now \
  omarchy-ring-mqtt.service \
  omarchy-ring-bridge.service \
  omarchy-ring-mosquitto.service \
  omarchy-ring-cleanup.path >/dev/null 2>&1 || true

rm -f -- \
  "$unit_dir/omarchy-ring-mqtt.service" \
  "$unit_dir/omarchy-ring-bridge.service" \
  "$unit_dir/omarchy-ring-mosquitto.service" \
  "$unit_dir/omarchy-ring-cleanup.service" \
  "$unit_dir/omarchy-ring-cleanup.path" \
  "$HOME/.local/bin/omarchy-ring" \
  "$HOME/.local/bin/omarchy-ring-node"

if [[ $managed_go2rtc == true ]]; then
  rm -f -- "$HOME/.local/bin/go2rtc"
fi

rm -rf -- \
  "$config_home/omarchy-ring" \
  "$state_home/omarchy-ring" \
  "$data_home/omarchy-ring" \
  "$cache_home/omarchy-ring" \
  "$HOME/.local/lib/omarchy-ring"

systemctl --user daemon-reload
