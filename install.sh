#!/bin/bash

set -euo pipefail

source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
plugin_id="local.ring-cameras"
plugin_dir="$HOME/.config/omarchy/plugins/$plugin_id"
config_dir="$HOME/.config/omarchy-ring"
state_dir="$HOME/.local/state/omarchy-ring"
cache_dir="$HOME/.cache/omarchy-ring"
lib_dir="$HOME/.local/lib/omarchy-ring"
bin_dir="$HOME/.local/bin"
unit_dir="$HOME/.config/systemd/user"

mkdir -p "$plugin_dir" "$config_dir" "$state_dir/mosquitto" "$cache_dir/snapshots" "$lib_dir" "$bin_dir" "$unit_dir"
chmod 700 "$config_dir" "$state_dir" "$state_dir/mosquitto" "$cache_dir" "$cache_dir/snapshots"

for file in manifest.json BarWidget.qml Panel.qml; do
  if [[ $source_dir/$file != "$plugin_dir/$file" ]]; then
    install -m 644 "$source_dir/$file" "$plugin_dir/$file"
  fi
done

install -m 755 "$source_dir/bin/omarchy-ring" "$bin_dir/omarchy-ring"
install -m 755 "$source_dir/bridge/bridge.mjs" "$lib_dir/bridge.mjs"
install -m 755 "$source_dir/bridge/auth-helper.mjs" "$lib_dir/auth-helper.mjs"
install -m 644 "$source_dir/bridge/core.mjs" "$lib_dir/core.mjs"
install -m 755 "$source_dir/scripts/setup-native.sh" "$lib_dir/setup-native.sh"
install -m 600 "$source_dir/config/ring-mqtt.json" "$lib_dir/ring-mqtt.json"

if [[ ! -f $config_dir/config.json ]]; then
  install -m 600 "$source_dir/config/config.json" "$config_dir/config.json"
fi
if [[ ! -f $config_dir/mosquitto.conf ]]; then
  install -m 600 "$source_dir/config/mosquitto.conf" "$config_dir/mosquitto.conf"
fi
if [[ ! -f $state_dir/state.json ]]; then
  install -m 600 /dev/null "$state_dir/state.json"
  printf '%s\n' '{"version":1,"connected":false,"error":"Backend not configured","cameras":[],"lastEvent":null}' >"$state_dir/state.json"
fi

for unit in "$source_dir"/systemd/*.service; do
  install -m 644 "$unit" "$unit_dir/$(basename "$unit")"
done
systemctl --user daemon-reload

omarchy plugin validate "$plugin_dir"
omarchy-shell shell rescanPlugins || true
omarchy plugin enable "$plugin_id" --section right

echo
echo "Omarchy Ring is installed in the bar."
echo "Install the native camera backend next:"
echo "  omarchy-ring setup-native"
