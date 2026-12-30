# Omarchy Ring Cameras

A native Omarchy Quattro bar plugin for Ring camera notifications, live views, and recent recorded events.

![Ring Cameras preview](preview.png)

The bar icon opens a live view for the selected camera. Inline playback starts muted and includes a sound toggle. A doorbell or motion event is added to the camera's recent-events panel and creates an Omarchy notification that deep-links to the recording. Live video can be enlarged into `mpv` when needed, while right-clicking the bar icon refreshes the panel state.

This project is not affiliated with Omarchy, Ring, or Amazon.

## Architecture

The plugin deliberately separates desktop UI from camera access:

- `BarWidget.qml` and `Panel.qml` run inside the existing Omarchy shell.
- `omarchy-ring-bridge.service` listens to local MQTT events, stores snapshots, and sends Omarchy notifications.
- upstream `ring-mqtt` handles Ring authentication, push events, and on-demand RTSP.
- a local-only Mosquitto broker connects the two services.
- Qt Multimedia displays the selected RTSP stream inside the panel only when requested; `mpv` remains available for enlarged and multi-camera views.

Everything runs natively as your user. Docker is not used.

## Install

Find **Ring Cameras** by Joe Homs (`bitshaker.ring-cam`) in the Omarchy plugin manager, then install and enable it there. You can also install directly from GitHub with `omarchy plugin add https://github.com/bitshaker/omarchy-plugin-ring-cam --enable`.

### Moving from `bitshaker.ring-cameras`

The marketplace retired the previous ID. To keep your saved sign-in and camera settings, **leave the old plugin installed until the new backend is running**. Removing the old plugin first can trigger its cleanup watcher and delete the local data.

1. Disable the old widget with `omarchy plugin disable bitshaker.ring-cameras`.
2. Install and enable `bitshaker.ring-cam` as described above.
3. Open the new widget, choose **Update backend**, and wait for setup to finish. Check that your cameras appear.
4. Remove the disabled copy with `omarchy plugin remove bitshaker.ring-cameras`. The updated watcher keeps the backend while either copy is installed.

If you already updated the checkout in place and it identifies itself as `bitshaker.ring-cam`, keep that copy, enable it and choose **Update backend**. Skip the removal step.

### Backend setup

Open the new Ring icon and choose **Install backend**. The panel shows setup progress and, only when system packages are missing, opens Omarchy's graphical system-authentication prompt. You do not need to type or run a terminal command.

Setup installs missing Arch packages (`git`, `curl`, `mosquitto`, `jq`, `mpv`, `ffmpeg`, and `qt6-multimedia`). It reuses Node.js 22 (22.22.2 or later) or 24 (24.15.0 or later) with npm when available. Otherwise it verifies the [Node.js 22.24.0 LTS archive](https://nodejs.org/en/blog/release/v22.24.0) against its published SHA-256 checksum and installs it privately under `~/.local/share/omarchy-ring/node/`. Your system Node.js packages stay in place.

For Ring sign-in, setup uses a [pinned development build of ring-mqtt 5.10.0](https://github.com/tsightler/ring-mqtt/tree/6bd8ed692ccb8c2dd67bd8053ebacc17c7b399d1) with the updated Ring client. Setup verifies the checkout, installs the plugin’s locked production packages with npm scripts disabled, and builds the streaming helper from that checkout. The first build downloads a checksum-verified Go toolchain for x86-64 or ARM64 and Go modules verified against `go.sum`. Build files are cached under `~/.cache/omarchy-ring/build/`. No system Go installation is required. Existing users should choose **Update backend** in the panel after updating the plugin. If a previous sign-in saved an incomplete token, sign in again.

After native setup, open the Ring icon in the bar and sign in there. The panel handles Ring's 2FA challenge and keeps any error visible so you can correct it without reopening a terminal. `omarchy-ring authenticate` opens the same sign-in panel.

Your password and 2FA code travel to the local authentication helper over standard input, never as command-line arguments. Neither value is saved or logged. The helper exchanges them directly with Ring and saves only the resulting refresh token in:

```text
~/.local/share/omarchy-ring/ring-mqtt/ring-state.json
```

The file and parent service directory are user-owned. The installer sets the token file to mode `0600`. Backend updates may keep a private `ring-state.json.user-backup` and `config.json.user-backup` in that directory. Treat the entire directory as sensitive.

Setup contacts GitHub for the pinned source, the npm registry for packages and advisory checks, and Go's download and module services for the build. It contacts nodejs.org if a private runtime is needed. At runtime the plugin uses Ring's cloud services and Google's push service. The bundled MQTT broker, RTSP server and streaming control channel use IPv4 loopback ports 1883, 8554 and 51883 respectively.

## Remove

Remove **Ring Cameras** with the Omarchy plugin manager or run `omarchy plugin remove bitshaker.ring-cam`. If you kept a copy under the previous ID, cleanup waits until both copies are gone.

Once the manager removes the plugin repository, its user-level cleanup watcher:

- stops and disables the three `omarchy-ring-*` services;
- removes the local Ring refresh token, configuration, cached snapshots, state, and pinned `ring-mqtt` checkout;
- removes the runtime launcher, private Node.js installation, and any legacy `go2rtc` binary the plugin installed; and
- leaves shared Arch packages installed so removal cannot break another application.

Cleanup removes the plugin's configuration, service state, downloads, build cache and snapshots under `~/.config/omarchy-ring/`, `~/.local/state/omarchy-ring/`, `~/.local/share/omarchy-ring/` and `~/.cache/omarchy-ring/`. It also removes `~/.local/lib/omarchy-ring/`, the `omarchy-ring` and `omarchy-ring-node` launchers in `~/.local/bin/`, and the plugin's service and path units in `~/.config/systemd/user/`. The XDG directory variables apply where configured. Separate backups, shared package caches and system logs can remain. Disabling the widget alone keeps the backend and session.

## Usage

- Left-click the camera icon to open the panel.
- Choose **Sign in** or **Reconnect** in the panel to authenticate with Ring.
- Select a camera to start its live view inside the panel.
- Choose **Sound off** on the video to enable audio; closing the panel mutes it again.
- Cameras reported offline by `ring-mqtt` are labeled before playback; unknown or stale status is protected by a 12-second live-start timeout.
- Choose **Events** to browse the latest motion and doorbell recordings reported by `ring-mqtt`, plus captured snapshots for up to five events of each type observed by the bridge. Opening a camera's event list clears its new-event count, and that viewed state persists across shell and plugin reloads.
- Choose **View event** to play a recording in the panel, then **Back to live** to return to the camera.
- Choose **Embiggen** to move the selected live view into `mpv` and close the panel.
- Choose **Embiggen all**, or middle-click the icon, to open the available cameras together in one centered `mpv` window and close the panel. The window appears immediately with a loading message while its streams initialize, and cameras reported offline are omitted. The 16:9-aware grid stacks two cameras vertically, uses 2×2 for four, and 2×3 for five or six cameras; incomplete final rows are centered.
- Right-click the icon to refresh state.
- Click a Ring event notification to open the originating camera and recorded event directly.

Useful commands:

```sh
omarchy-ring list
omarchy-ring status
omarchy-ring open [camera-id]
omarchy-ring view <camera-id>
omarchy-ring view-all
omarchy-ring test-notification
omarchy-ring logs bridge
omarchy-ring logs ring-mqtt
omarchy-ring restart
```

## Configure

Run:

```sh
omarchy-ring configure
```

The file is `~/.config/omarchy-ring/config.json`:

```json
{
  "mqttHost": "127.0.0.1",
  "mqttPort": 1883,
  "mqttUsername": "",
  "mqttPassword": "",
  "topicPrefix": "ring",
  "rtspHost": "127.0.0.1:8554",
  "rtspUsername": "",
  "rtspPassword": "",
  "notifyDing": true,
  "notifyMotion": true,
  "notificationDelayMs": 1800,
  "cameraNames": {
    "camera-device-id": "Front Door"
  }
}
```

Restart the bridge after changing it:

```sh
systemctl --user restart omarchy-ring-bridge.service
```

For the bundled streamer, leave the RTSP fields at their defaults. Setup creates a random local reader password in `~/.config/omarchy-ring/rtsp.json` with owner-only access and keeps it across updates. Existing local credentials are reused when the two configurations agree. If setup reports incomplete or conflicting credentials, check the username and password pairs in the bridge and upstream configuration files. External RTSP endpoints keep their own settings.

## Existing ring-mqtt or MQTT installations

The bundled broker uses generated, distinct local credentials; leave the MQTT username/password fields empty for its default loopback endpoint. Setup upgrades the plugin-owned broker configuration and preserves credentials on later updates. A custom topic prefix on the bundled broker requires **Update backend** to regenerate its ACL.

Advanced users can point `~/.config/omarchy-ring/config.json` at an existing MQTT broker on a different host or port after completing the in-panel setup. External broker settings (including authentication) are not rewritten. The default port 1883 on loopback is reserved for the bundled broker. The bridge subscribes to the standard `ring/<location>/camera/<device>/...` topics published by `ring-mqtt`. Set `rtspHost` to the externally reachable ring-mqtt RTSP host and port.

## Update

Use the Omarchy plugin manager to update the plugin repository. When an update includes new local helpers or services, the panel detects the backend version mismatch and shows **Update backend**. Backend versions remain pinned, so an upstream release cannot silently change the authentication or streaming contract. A future backend version is adopted only after its version and checksum are reviewed in `scripts/setup-native.sh`.

Choose **Update backend** to install backend v9. It uses system FFmpeg for recorded events and builds an authenticated version of the streaming helper. The first build can take a few minutes. Setup reports npm advisories for the actual runtime lock in `runtime/node/`. It leaves the upstream package files unchanged.

## Security and privacy

- MQTT listens only on `127.0.0.1`; it is not exposed to the LAN. Anonymous connections are refused. The Ring source, read-only notification/snapshot bridge, and event-selection publisher use separate randomly generated credentials and topic ACLs. Passwords are stored in user-only files, not command arguments; the broker stores hashes. Other processes running as the same desktop user can still access that user’s private files. Existing users must choose **Update backend** to migrate the legacy broker.
- Backend installation requires explicit consent from the panel; enabling the plugin alone does not install packages or execute privileged commands.
- Missing official packages are installed through a graphical Polkit prompt. The plugin never uses an embedded password or requests unrestricted root access.
- Setup limits each toolchain download to five minutes and caps the Node.js archive at 48 MiB and the Go archive at 96 MiB. It verifies both checksums before extraction. The plugin applies `runtime/ringstream/secure.patch` to the pinned source and builds with the reviewed Go dependency versions.
- RTSP is restricted to `127.0.0.1:8554` and requires authentication for live and recorded video. The local control socket also requires authentication. Reader URLs stay in owner-only state files and are passed to media tools through private input streams. Processes running as your desktop user can read these files.
- FFmpeg receives the signed Ring recording URL through standard input. It publishes using a one-time key scoped to that pending recording. The key is visible in FFmpeg’s process arguments and cannot read streams.
- The password and 2FA code reach the local helper over standard input. The helper saves the Ring refresh token so the session can reconnect.
- Refresh tokens, plugin state, and cached snapshots are stored in user-only paths.
- Per-camera viewed-event IDs are stored in `~/.local/state/omarchy-ring/viewed-events.json` (or `$XDG_STATE_HOME/omarchy-ring/`).
- Cached event snapshots live in `~/.cache/omarchy-ring/snapshots/`.
- All Ring video still travels through Ring cloud servers. This is not a local-camera conversion.
- Review the upstream `ring-mqtt`, `ring-client-api`, and `ringstream` sources before installing them.

External projects retain their own licenses and security policies: [ring-mqtt](https://github.com/tsightler/ring-mqtt), [ring-client-api](https://github.com/dgreif/ring), [Node.js](https://nodejs.org/), [Mosquitto](https://mosquitto.org/), [FFmpeg](https://ffmpeg.org/), and [mpv](https://mpv.io/).

## Ring limitations

Ring cameras are designed for event-based and short interactive viewing. Do not use **Embiggen all** as a continuous monitor: live streaming can drain batteries, heat cameras, and suppress motion/ding events while a stream is active.

Camera availability uses Ring's health data as a practical proxy: a reported Wi-Fi network or signal means online, while explicit null Wi-Fi health fields mean offline. Wired health data is handled the same way. This device-health result takes precedence over `ring-mqtt`'s generic online heartbeat, which prevents an unplugged camera from briefly appearing online during metadata refreshes. If Ring omits connectivity health entirely, the panel reports unknown instead of guessing. Live video reports a timeout if playback does not begin within 12 seconds.

The Ring API used by `ring-mqtt` is unofficial and can change without notice. End-to-end encrypted Ring cameras are not supported. Push notifications require an outbound connection to `mtalk.google.com` on TCP port 5228. Stored event playback requires an appropriate Ring Protect plan, although live view does not. Without a compatible recording, the event browser still retains the captured event snapshot and timestamp.

## Validate

```sh
omarchy plugin validate .
qmllint -I "$OMARCHY_PATH/shell" BarWidget.qml Panel.qml
node --test --test-concurrency=1 tests/*.test.mjs
for file in install.sh bin/omarchy-ring scripts/*.sh; do bash -n "$file" || exit 1; done
npm audit --prefix runtime/node --omit=dev
```

The CI runtime check installs the production lock in temporary storage, loads the Ring client and its WebRTC adapter, and builds and tests the patched streamer without a Ring account. The scoped `werift` override replaces the Ring client’s legacy version that pulls in the vulnerable `ip` package. Review the override and the streaming patch whenever the upstream commit changes.

## Publish

The repository follows the Omarchy marketplace contract with the permanent namespaced ID `bitshaker.ring-cam`, a root-level manifest, public documentation, an MIT license, manager-based installation and removal, explicit dependency consent, and a reversible local backend lifecycle.

## License

MIT. `ring-mqtt`, Ring client libraries, Mosquitto, Node.js, FFmpeg, mpv, and Omarchy retain their own licenses.
