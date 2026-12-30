#!/bin/bash

set -euo pipefail

ring_mqtt_version="v5.10.0-dev"
ring_mqtt_commit="6bd8ed692ccb8c2dd67bd8053ebacc17c7b399d1"
node_version="v22.24.0"
# Bump this when copied helpers or service contracts change, and keep the
# matching requiredBackendVersion in Panel.qml in sync.
backend_version=8
plugin_id="bitshaker.ring-cam"
source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
config_home="${XDG_CONFIG_HOME:-$HOME/.config}"
state_home="${XDG_STATE_HOME:-$HOME/.local/state}"
data_home="${XDG_DATA_HOME:-$HOME/.local/share}"
cache_home="${XDG_CACHE_HOME:-$HOME/.cache}"
ring_dir="$data_home/omarchy-ring/ring-mqtt"
lib_dir="$HOME/.local/lib/omarchy-ring"
bin_dir="$HOME/.local/bin"
unit_dir="$config_home/systemd/user"
marker_file="$data_home/omarchy-ring/.installed"
node_dir="$data_home/omarchy-ring/node"
node_shim="$bin_dir/omarchy-ring-node"
system_node="${OMARCHY_RING_SYSTEM_NODE:-/usr/bin/node}"
system_npm_cli="${OMARCHY_RING_SYSTEM_NPM_CLI:-/usr/lib/node_modules/npm/bin/npm-cli.js}"
node_binary="${OMARCHY_RING_NODE_BINARY:-}"
npm_cli="${OMARCHY_RING_NPM_CLI:-}"
update=false
plugin_manager=false
fresh_install=false
managed_go2rtc=false
managed_node=false

if [[ -f $marker_file ]] && grep -q '"managedGo2rtc":true' "$marker_file"; then
  managed_go2rtc=true
fi

for option in "$@"; do
  case "$option" in
    --update) update=true ;;
    --plugin-manager) plugin_manager=true ;;
    *) echo "Unknown setup option: $option" >&2; exit 2 ;;
  esac
done

progress() {
  printf '%s\n' "$*"
}

install_support_files() {
  progress "Preparing private plugin files…"
  mkdir -p \
    "$config_home/omarchy-ring" \
    "$state_home/omarchy-ring/mosquitto" \
    "$cache_home/omarchy-ring/snapshots" \
    "$data_home/omarchy-ring" \
    "$lib_dir" \
    "$bin_dir" \
    "$unit_dir"
  chmod 700 \
    "$config_home/omarchy-ring" \
    "$state_home/omarchy-ring" \
    "$state_home/omarchy-ring/mosquitto" \
    "$cache_home/omarchy-ring" \
    "$cache_home/omarchy-ring/snapshots" \
    "$data_home/omarchy-ring" \
    "$lib_dir"

  install -m 755 "$source_dir/bin/omarchy-ring" "$bin_dir/omarchy-ring"
  install -m 755 "$source_dir/bridge/bridge.mjs" "$lib_dir/bridge.mjs"
  install -m 755 "$source_dir/bridge/auth-helper.mjs" "$lib_dir/auth-helper.mjs"
  install -m 644 "$source_dir/bridge/core.mjs" "$lib_dir/core.mjs"
  install -m 755 "$source_dir/scripts/setup-native.sh" "$lib_dir/setup-native.sh"
  install -m 644 "$source_dir/scripts/mqtt-security.mjs" "$lib_dir/mqtt-security.mjs"
  install -m 755 "$source_dir/scripts/remove-backend.sh" "$lib_dir/remove-backend.sh"
  install -m 600 "$source_dir/config/ring-mqtt.json" "$lib_dir/ring-mqtt.json"

  [[ -f $config_home/omarchy-ring/config.json ]] || \
    install -m 600 "$source_dir/config/config.json" "$config_home/omarchy-ring/config.json"
  if [[ ! -f $state_home/omarchy-ring/state.json ]]; then
    printf '%s\n' '{"version":1,"connected":false,"error":"Backend setup is in progress","cameras":[],"lastEvent":null}' \
      >"$state_home/omarchy-ring/state.json"
    chmod 600 "$state_home/omarchy-ring/state.json"
  fi

  for unit in "$source_dir"/systemd/*.{service,path}; do
    [[ -e $unit ]] || continue
    install -m 644 "$unit" "$unit_dir/$(basename "$unit")"
  done
  systemctl --user daemon-reload
  systemctl --user enable --now omarchy-ring-cleanup.path
}

install_official_packages() {
  local -a packages=(git curl mosquitto jq mpv ffmpeg qt6-multimedia)
  local -a missing=()
  local package

  for package in "${packages[@]}"; do
    pacman -Q "$package" >/dev/null 2>&1 || missing+=("$package")
  done
  ((${#missing[@]} > 0)) || return 0

  progress "System authentication is required for media dependencies…"
  if [[ $plugin_manager == true || ! -t 0 ]]; then
    command -v pkexec >/dev/null || {
      echo "Graphical system authentication is unavailable (pkexec is missing)." >&2
      exit 1
    }
    pkexec /usr/bin/pacman -S --noconfirm --needed "${missing[@]}"
  else
    omarchy pkg add "${missing[@]}"
  fi
}

runtime_supported() {
  local candidate_node=$1 candidate_npm=$2 version major

  [[ -x $candidate_node && -r $candidate_npm ]] || return 1
  version=$("$candidate_node" --version 2>/dev/null) || return 1
  major=${version#v}
  major=${major%%.*}
  case "$major" in
    20|22|24) return 0 ;;
    *) return 1 ;;
  esac
}

install_node() (
  local asset checksum url temporary stage

  case "$(uname -m)" in
    x86_64)
      asset="node-$node_version-linux-x64"
      checksum="d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2"
      ;;
    aarch64)
      asset="node-$node_version-linux-arm64"
      checksum="2c80687029b236cb3db838be270e061391b6cee0bf32ac9aa303a3f15c405152"
      ;;
    *)
      echo "Unsupported architecture for the pinned Node.js runtime: $(uname -m)" >&2
      exit 1
      ;;
  esac

  progress "Installing verified Node.js $node_version for this user…"
  url="https://nodejs.org/dist/$node_version/$asset.tar.xz"
  temporary=$(mktemp "$data_home/omarchy-ring/.node.XXXXXX")
  stage=$(mktemp -d "$data_home/omarchy-ring/.node-stage.XXXXXX")
  trap 'rm -rf -- "$temporary" "$stage"' EXIT
  curl --fail --location --proto '=https' --tlsv1.2 "$url" --output "$temporary"
  printf '%s  %s\n' "$checksum" "$temporary" | sha256sum --check --status || {
    echo "The downloaded Node.js checksum did not match; refusing to install it." >&2
    exit 1
  }
  tar -xJf "$temporary" -C "$stage" --strip-components=1
  rm -rf -- "$node_dir"
  mv -- "$stage" "$node_dir"
)

resolve_runtime() {
  local managed_node_binary="$node_dir/bin/node"
  local managed_npm_cli="$node_dir/lib/node_modules/npm/bin/npm-cli.js"

  if [[ -n $node_binary || -n $npm_cli ]]; then
    node_binary="${node_binary:-$system_node}"
    npm_cli="${npm_cli:-$system_npm_cli}"
    runtime_supported "$node_binary" "$npm_cli" || {
      echo "The Node.js runtime selected by OMARCHY_RING_NODE_BINARY/OMARCHY_RING_NPM_CLI is missing or unsupported." >&2
      echo "The pinned Ring client supports Node.js 20, 22, or 24." >&2
      exit 1
    }
  elif runtime_supported "$system_node" "$system_npm_cli"; then
    node_binary=$system_node
    npm_cli=$system_npm_cli
  else
    progress "No supported system Node.js was found; using a private runtime for this plugin…"
    runtime_supported "$managed_node_binary" "$managed_npm_cli" || install_node
    node_binary=$managed_node_binary
    npm_cli=$managed_npm_cli
    managed_node=true
    runtime_supported "$node_binary" "$npm_cli" || {
      echo "The private Node.js runtime at $node_dir is unusable." >&2
      exit 1
    }
  fi

  if [[ $node_binary == "$node_dir/"* || $npm_cli == "$node_dir/"* ]]; then
    managed_node=true
  fi
  if [[ $managed_node == false && -d $node_dir ]]; then
    progress "Removing the private Node.js runtime that the system runtime replaces…"
    rm -rf -- "$node_dir"
  fi

  printf '#!/bin/sh\nexec %q "$@"\n' "$node_binary" >"$node_shim"
  chmod 755 "$node_shim"
  progress "Using supported Node.js $("$node_binary" --version) at $node_binary."
}

npm_command() {
  "$node_binary" "$npm_cli" "$@"
}

audit_dependencies() {
  local audit_file summary critical high moderate low total
  audit_file=$(mktemp "$data_home/omarchy-ring/.npm-audit.XXXXXX")

  npm_command --prefix "$ring_dir" audit --omit=dev --json \
    >"$audit_file" 2>/dev/null || true
  summary=$(jq -er '
    .metadata.vulnerabilities
    | [.critical, .high, .moderate, .low, .total]
    | @tsv
  ' "$audit_file" 2>/dev/null) || summary=""
  rm -f -- "$audit_file"

  if [[ -z $summary ]]; then
    progress "Dependency audit was unavailable; the verified pinned install will continue."
    return
  fi

  IFS=$'\t' read -r critical high moderate low total <<<"$summary"
  if ((total == 0)); then
    progress "Dependency audit found no known production advisories."
  else
    progress "Dependency audit: $critical critical, $high high, $moderate moderate, $low low production advisories in pinned ring-mqtt $ring_mqtt_version."
    progress "The plugin will not rewrite upstream's verified dependency lock automatically."
  fi
}

install_streaming_helper() {
  local asset
  local ffmpeg_package="$ring_dir/node_modules/ffmpeg-for-homebridge"

  case "$(uname -m)" in
    x86_64) asset="ringstream_linux_amd64" ;;
    aarch64) asset="ringstream_linux_arm64" ;;
    *)
      echo "Unsupported architecture for the ring-mqtt streaming helper: $(uname -m)" >&2
      exit 1
      ;;
  esac

  [[ -f $ring_dir/ringstream/bin/$asset ]] || {
    echo "The verified ring-mqtt checkout does not contain $asset." >&2
    exit 1
  }

  progress "Installing the ring-mqtt streaming helper…"
  git -C "$ring_dir" diff --quiet "$ring_mqtt_commit" -- "ringstream/bin/$asset" || {
    echo "The bundled streaming helper differs from the pinned checkout." >&2
    exit 1
  }
  # The pinned streamer imports ffmpeg-for-homebridge, which returns undefined
  # unless a binary exists next to index.js. npm ci recreates this directory
  # on every update. Keep download scripts disabled and use Arch's FFmpeg.
  if [[ ! -x /usr/bin/ffmpeg || ! -f $ffmpeg_package/index.js ||
        -L $ring_dir/node_modules || -L $ffmpeg_package ]]; then
    echo "Cannot configure recorded playback: missing system FFmpeg or invalid ffmpeg-for-homebridge package." >&2
    exit 1
  fi
  ln -sT /usr/bin/ffmpeg "$ffmpeg_package/ffmpeg"
  install -m 755 "$ring_dir/ringstream/bin/$asset" "$ring_dir/ringstream/ringstream"
}

install_ring_mqtt() {
  local clone_stage resolved_commit

  if [[ -e $ring_dir && ! -d $ring_dir/.git ]]; then
    echo "Cannot safely update $ring_dir because it is not a git checkout." >&2
    exit 1
  fi

  if [[ ! -d $ring_dir/.git ]]; then
    progress "Installing pinned ring-mqtt $ring_mqtt_version…"
    clone_stage=$(mktemp -d "$data_home/omarchy-ring/.ring-mqtt.XXXXXX")
    trap 'rm -rf -- "$clone_stage"' RETURN
    git -C "$clone_stage" init
    git -C "$clone_stage" remote add origin https://github.com/tsightler/ring-mqtt.git
    git -C "$clone_stage" fetch --depth 1 origin "$ring_mqtt_commit"
    git -C "$clone_stage" checkout --detach "$ring_mqtt_commit"
    mv -- "$clone_stage" "$ring_dir"
    trap - RETURN
    fresh_install=true
  elif [[ $update == true ]]; then
    progress "Updating ring-mqtt to $ring_mqtt_version…"
    cp -f "$ring_dir/config.json" "$ring_dir/config.json.user-backup"
    [[ ! -f $ring_dir/ring-state.json ]] || \
      cp -f "$ring_dir/ring-state.json" "$ring_dir/ring-state.json.user-backup"
    git -C "$ring_dir" checkout -- config.json
    git -C "$ring_dir" fetch --depth 1 origin "$ring_mqtt_commit"
    git -C "$ring_dir" checkout --detach "$ring_mqtt_commit"
    cp -f "$ring_dir/config.json.user-backup" "$ring_dir/config.json"
    [[ ! -f $ring_dir/ring-state.json.user-backup ]] || \
      cp -f "$ring_dir/ring-state.json.user-backup" "$ring_dir/ring-state.json"
  else
    progress "Using the existing pinned ring-mqtt checkout…"
  fi

  resolved_commit=$(git -C "$ring_dir" rev-parse HEAD)
  if [[ $resolved_commit != "$ring_mqtt_commit" ]]; then
    echo "ring-mqtt $ring_mqtt_version resolved to an unexpected commit; refusing to run it." >&2
    echo "Expected $ring_mqtt_commit but found $resolved_commit." >&2
    exit 1
  fi

  git -C "$ring_dir" config core.fileMode false
  mkdir -p "$ring_dir/config"
  chmod 700 "$ring_dir/config"

  progress "Installing pinned ring-mqtt runtime dependencies…"
  npm_command --prefix "$ring_dir" ci --omit=dev --no-audit --ignore-scripts
  audit_dependencies
  install_streaming_helper

  if [[ $fresh_install == true || ! -f $ring_dir/config.json ]]; then
    install -m 600 "$lib_dir/ring-mqtt.json" "$ring_dir/config.json"
  fi
  chmod 600 "$ring_dir/config.json"
  [[ ! -f $ring_dir/ring-state.json ]] || chmod 600 "$ring_dir/ring-state.json"
}

start_services() {
  progress "Starting private local Ring services…"
  systemctl --user daemon-reload
  systemctl --user enable omarchy-ring-mosquitto.service
  systemctl --user restart omarchy-ring-mosquitto.service
  systemctl --user enable omarchy-ring-bridge.service
  systemctl --user restart omarchy-ring-bridge.service

  if [[ -s $ring_dir/ring-state.json ]] && "$node_shim" "$lib_dir/auth-helper.mjs" status \
      | jq -e '.authenticated == true' >/dev/null; then
    systemctl --user enable omarchy-ring-mqtt.service
    systemctl --user restart omarchy-ring-mqtt.service
  else
    systemctl --user disable --now omarchy-ring-mqtt.service >/dev/null 2>&1 || true
  fi

  printf '{"pluginId":"%s","backendVersion":%s,"ringMqtt":"%s","ringMqttCommit":"%s","managedGo2rtc":%s,"managedNode":%s}\n' \
    "$plugin_id" "$backend_version" "$ring_mqtt_version" "$ring_mqtt_commit" "$managed_go2rtc" "$managed_node" >"$marker_file"
  chmod 600 "$marker_file"
  progress "Backend installed. Return to the Ring panel to sign in."
}

install_support_files
install_official_packages
resolve_runtime
install_ring_mqtt
# Stop the old anonymous listener before replacing its credentials and ACL.
systemctl --user stop omarchy-ring-mosquitto.service
"$node_shim" "$lib_dir/mqtt-security.mjs" "$config_home/omarchy-ring" \
  "$state_home/omarchy-ring" "$ring_dir/config.json" "$source_dir/config/mosquitto.conf"
start_services
