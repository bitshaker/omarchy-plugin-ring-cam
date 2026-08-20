#!/bin/bash

set -euo pipefail

source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
plugin_id="bitshaker.ring-cameras"
plugin_dir="$HOME/.config/omarchy/plugins/$plugin_id"

mkdir -p "$plugin_dir"

for file in manifest.json BarWidget.qml Panel.qml LICENSE README.md; do
  if [[ $source_dir/$file != "$plugin_dir/$file" ]]; then
    install -m 644 "$source_dir/$file" "$plugin_dir/$file"
  fi
done

for directory in bin bridge config scripts systemd; do
  if [[ $source_dir/$directory != "$plugin_dir/$directory" ]]; then
    mkdir -p "$plugin_dir/$directory"
    cp -R "$source_dir/$directory/." "$plugin_dir/$directory/"
  fi
done

chmod 755 \
  "$plugin_dir/bin/omarchy-ring" \
  "$plugin_dir/scripts/setup-native.sh" \
  "$plugin_dir/scripts/remove-backend.sh"

omarchy plugin validate "$plugin_dir"
omarchy-shell shell rescanPlugins
omarchy plugin enable "$plugin_id" --section right

printf '\n%s\n' "Omarchy Ring is in the bar. Open it and choose Install backend."
