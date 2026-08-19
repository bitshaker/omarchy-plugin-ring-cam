#!/bin/bash

set -euo pipefail

ring_mqtt_version="v5.9.3"
config_home="${XDG_CONFIG_HOME:-$HOME/.config}"
state_home="${XDG_STATE_HOME:-$HOME/.local/state}"
data_home="${XDG_DATA_HOME:-$HOME/.local/share}"
ring_dir="$data_home/omarchy-ring/ring-mqtt"
lib_dir="$HOME/.local/lib/omarchy-ring"
update=${1:-}
fresh_install=false

echo "Installing native Arch dependencies…"
omarchy pkg add git nodejs-lts-jod npm mosquitto jq mpv ffmpeg qt6-multimedia
omarchy pkg aur add go2rtc

for command in node npm mosquitto mosquitto_sub jq mpv go2rtc; do
  command -v "$command" >/dev/null || {
    echo "Required command is missing after package setup: $command" >&2
    exit 1
  }
done

mkdir -p \
  "$config_home/omarchy-ring" \
  "$state_home/omarchy-ring/mosquitto" \
  "$data_home/omarchy-ring"
chmod 700 "$config_home/omarchy-ring" "$state_home/omarchy-ring" "$state_home/omarchy-ring/mosquitto"

[[ ! -d $ring_dir/.git ]] || git -C "$ring_dir" config core.fileMode false

if [[ ! -d $ring_dir/.git ]]; then
  echo "Installing ring-mqtt $ring_mqtt_version…"
  git clone --branch "$ring_mqtt_version" --depth 1 \
    https://github.com/tsightler/ring-mqtt.git "$ring_dir"
  fresh_install=true
elif [[ $update == "--update" ]]; then
  echo "Updating ring-mqtt to $ring_mqtt_version…"
  cp -f "$ring_dir/config.json" "$ring_dir/config.json.user-backup"
  if [[ -f $ring_dir/ring-state.json ]]; then
    cp -f "$ring_dir/ring-state.json" "$ring_dir/ring-state.json.user-backup"
  fi
  git -C "$ring_dir" checkout -- config.json
  git -C "$ring_dir" fetch --depth 1 origin "refs/tags/$ring_mqtt_version:refs/tags/$ring_mqtt_version"
  git -C "$ring_dir" checkout --detach "$ring_mqtt_version"
  cp -f "$ring_dir/config.json.user-backup" "$ring_dir/config.json"
  if [[ -f $ring_dir/ring-state.json.user-backup ]]; then
    cp -f "$ring_dir/ring-state.json.user-backup" "$ring_dir/ring-state.json"
  fi
else
  echo "Keeping the existing ring-mqtt checkout at $ring_dir"
fi

git -C "$ring_dir" config core.fileMode false
mkdir -p "$ring_dir/config"
chmod 700 "$ring_dir/config"
chmod 755 \
  "$ring_dir/scripts/start-stream.sh" \
  "$ring_dir/scripts/monitor-stream.sh"

echo "Installing ring-mqtt runtime dependencies…"
npm --prefix "$ring_dir" ci --omit=dev

if [[ $fresh_install == true || ! -f $ring_dir/config.json ]]; then
  install -m 600 "$lib_dir/ring-mqtt.json" "$ring_dir/config.json"
fi
chmod 600 "$ring_dir/config.json"
[[ ! -f $ring_dir/ring-state.json ]] || chmod 600 "$ring_dir/ring-state.json"

systemctl --user daemon-reload
systemctl --user enable --now omarchy-ring-mosquitto.service
systemctl --user enable --now omarchy-ring-bridge.service

if [[ -s $ring_dir/ring-state.json ]]; then
  systemctl --user enable --now omarchy-ring-mqtt.service
  echo
  echo "Native Ring services are running."
else
  # Do not enable ring-mqtt before a token exists. Without one, upstream
  # starts its unauthenticated setup web UI. The bar widget uses a private
  # stdin/stdout helper instead, so that web UI is never exposed accidentally.
  systemctl --user disable --now omarchy-ring-mqtt.service >/dev/null 2>&1 || true
  echo
  echo "Native backend installed. Open the Ring bar widget to sign in."
  echo "You can also run: omarchy-ring authenticate"
fi
