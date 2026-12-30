import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, chmod, mkdir, mkdtemp, readFile, readdir, readlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";

const setupPath = new URL("../scripts/setup-native.sh", import.meta.url);
const execFileAsync = promisify(execFile);

// npm ci --ignore-scripts unpacks the module but skips its FFmpeg downloader.
// Model the pinned module's lookup on every install, including updates.
const installFixture = `elif [[ $2 == --prefix && $4 == ci ]]; then
  package="$3/node_modules/ffmpeg-for-homebridge"
  mkdir -p "$package"
  rm -f "$package/ffmpeg"
  printf '%s\\n' 'const path = __dirname + "/ffmpeg"; module.exports = require("node:fs").existsSync(path) ? path : undefined;' >"$package/index.js"`;

async function assertPlaybackHelper(checkout) {
  const { stdout } = await execFileAsync(process.execPath, ["-e",
    'process.stdout.write(require("ffmpeg-for-homebridge"))'], { cwd: checkout });
  assert.equal(stdout, join(checkout, "node_modules", "ffmpeg-for-homebridge", "ffmpeg"));
  assert.equal(await readlink(stdout), "/usr/bin/ffmpeg");
  const version = await execFileAsync(stdout, ["-version"]);
  assert.match(version.stdout, /^ffmpeg version /);
}

test("manager setup is explicit, pinned, and prepares services in a safe order", async () => {
  const setup = await readFile(setupPath, "utf8");
  const supportIndex = setup.lastIndexOf("\ninstall_support_files\n");
  const packageIndex = setup.lastIndexOf("\ninstall_official_packages\n");
  const runtimeIndex = setup.lastIndexOf("\nresolve_runtime\n");
  const helperIndex = setup.lastIndexOf("\n  install_streaming_helper\n");
  const fetchIndex = setup.indexOf('git -C "$clone_stage" fetch --depth 1 origin "$ring_mqtt_commit"');
  const npmIndex = setup.indexOf('npm_command --prefix "$ring_dir" ci --omit=dev --no-audit --ignore-scripts');
  const serviceIndex = setup.lastIndexOf("\nstart_services\n");
  const startFunction = setup.slice(setup.indexOf("start_services()"), serviceIndex);
  const enabledServicesIndex = startFunction.indexOf("systemctl --user restart omarchy-ring-bridge.service");
  const markerIndex = startFunction.indexOf('>"$marker_file"');

  assert.match(setup, /--plugin-manager\) plugin_manager=true/);
  assert.match(setup, /pkexec \/usr\/bin\/pacman -S --noconfirm --needed/);
  assert.doesNotMatch(setup, /install_go2rtc/);
  assert.match(setup, /sha256sum --check --status/);
  assert.match(setup, /ring_mqtt_version="v5\.10\.0-dev"/);
  assert.match(setup, /ring_mqtt_commit="6bd8ed692ccb8c2dd67bd8053ebacc17c7b399d1"/);
  assert.match(setup, /backend_version=8/);
  assert.match(setup, /node_binary="\$\{OMARCHY_RING_NODE_BINARY:-\}"/);
  assert.match(setup, /system_node="\$\{OMARCHY_RING_SYSTEM_NODE:-\/usr\/bin\/node\}"/);
  assert.match(setup, /20\|22\|24/);
  assert.match(setup, /node_version="v22\.24\.0"/);
  assert.match(setup, /d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2/);
  assert.match(setup, /2c80687029b236cb3db838be270e061391b6cee0bf32ac9aa303a3f15c405152/);
  assert.match(setup, /https:\/\/nodejs\.org\/dist\/\$node_version\//);
  assert.match(setup, /chmod 755 "\$node_shim"/);
  assert.match(setup, /managed_node == false && -d \$node_dir/, "a superseded private runtime must not linger");
  assert.doesNotMatch(setup, /nodejs-lts-jod/, "setup must not fight pacman over a conflicting Node.js package");
  assert.match(setup, /packages=\(git curl mosquitto jq mpv ffmpeg qt6-multimedia\)/);
  assert.match(setup, /npm_command --prefix "\$ring_dir" ci --omit=dev --no-audit --ignore-scripts/);
  assert.match(setup, /audit --omit=dev --json/);
  assert.match(setup, /clone_stage=\$\(mktemp -d/);
  assert.match(setup, /git -C "\$clone_stage" fetch --depth 1 origin "\$ring_mqtt_commit"/);
  assert.match(setup, /git -C "\$clone_stage" checkout --detach "\$ring_mqtt_commit"/);
  assert.match(setup, /git -C "\$ring_dir" fetch --depth 1 origin "\$ring_mqtt_commit"/);
  assert.match(setup, /git -C "\$ring_dir" checkout --detach "\$ring_mqtt_commit"/);
  assert.doesNotMatch(setup, /git clone --branch "\$ring_mqtt_version"/);
  assert.doesNotMatch(setup, /refs\/tags\/\$ring_mqtt_version/);
  assert.match(setup, /mv -- "\$clone_stage" "\$ring_dir"/);
  assert.match(setup, /resolved_commit=\$\(git -C "\$ring_dir" rev-parse HEAD\)/);
  assert.match(setup, /resolved_commit != "\$ring_mqtt_commit"/);
  assert.match(setup, /systemctl --user enable --now omarchy-ring-cleanup\.path/);
  assert.match(setup, /chmod 700 "\$ring_dir\/config"/);
  assert.match(setup, /install -m 755 "\$ring_dir\/ringstream\/bin\/\$asset" "\$ring_dir\/ringstream\/ringstream"/);
  assert.doesNotMatch(setup, /start-stream\.sh|monitor-stream\.sh/,
    "ring-mqtt 5.10.0 removed the go2rtc exec source and its shell scripts");

  assert.ok(supportIndex >= 0 && supportIndex < packageIndex);
  assert.ok(packageIndex < runtimeIndex);
  const installIndex = setup.lastIndexOf("\ninstall_ring_mqtt\n");
  assert.ok(runtimeIndex < installIndex && installIndex < serviceIndex);
  assert.ok(fetchIndex >= 0 && fetchIndex < npmIndex);
  assert.ok(npmIndex < helperIndex && helperIndex < setup.indexOf("start_services()"));
  assert.ok(enabledServicesIndex >= 0 && markerIndex > enabledServicesIndex, "success marker must be written only after services start");
});

test("manager setup completes in an isolated home without terminal input", async () => {
  const home = await mkdtemp(join(tmpdir(), "omarchy-ring-setup-"));
  const config = join(home, "config");
  const state = join(home, "state");
  const data = join(home, "data");
  const cache = join(home, "cache");
  const stubs = join(home, "stubs");
  const systemctlLog = join(home, "systemctl.log");

  await mkdir(stubs, { recursive: true });

  await writeFile(join(stubs, "pacman"), "#!/bin/sh\n[ \"$1\" = \"-Q\" ] && exit 0\nexit 0\n");
  await writeFile(join(stubs, "npm-cli.js"), "// npm test stub\n");
  await writeFile(join(stubs, "node"), `#!/bin/bash
if [[ $1 == --version ]]; then
  printf 'v22.24.0\\n'
elif [[ $2 == status || $1 == */mqtt-security.mjs ]]; then
  exec "$TEST_NODE" "$@"
${installFixture}
elif [[ " $* " == *" audit "* ]]; then
  printf '{"metadata":{"vulnerabilities":{"critical":0,"high":0,"moderate":0,"low":0,"total":0}}}\\n'
fi
exit 0
`);
  await writeFile(join(stubs, "systemctl"), "#!/bin/sh\nprintf '%s\\n' \"$*\" >>\"$SYSTEMCTL_LOG\"\nexit 0\n");
  await writeFile(join(stubs, "git"), `#!/bin/bash
set -e
if [[ $1 == -C && $3 == init ]]; then
  mkdir -p "$2/.git"
fi
if [[ $1 == -C && $3 == checkout ]]; then
  mkdir -p "$2/ringstream/bin"
  printf '{}\\n' >"$2/config.json"
  printf 'helper\\n' >"$2/ringstream/bin/ringstream_linux_amd64"
  printf 'helper\\n' >"$2/ringstream/bin/ringstream_linux_arm64"
fi
if [[ $1 == -C && $3 == rev-parse ]]; then
  printf '%s\\n' 6bd8ed692ccb8c2dd67bd8053ebacc17c7b399d1
fi
exit 0
`);
  for (const command of ["pacman", "node", "systemctl", "git"])
    await chmod(join(stubs, command), 0o755);

  const env = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: config,
    XDG_STATE_HOME: state,
    XDG_DATA_HOME: data,
    XDG_CACHE_HOME: cache,
    PATH: `${stubs}:${process.env.PATH}`,
    SYSTEMCTL_LOG: systemctlLog,
    TEST_NODE: process.execPath,
    OMARCHY_RING_SYSTEM_NODE: join(stubs, "node"),
    OMARCHY_RING_SYSTEM_NPM_CLI: join(stubs, "npm-cli.js"),
    OMARCHY_RING_NODE_BINARY: "",
    OMARCHY_RING_NPM_CLI: "",
    OMARCHY_RING_MQTT_DIR: "",
  };
  const setup = (...args) => execFileAsync("bash", [setupPath.pathname, "--plugin-manager", ...args], { env });
  await setup();

  const marker = JSON.parse(await readFile(join(data, "omarchy-ring", ".installed"), "utf8"));
  const systemctlCalls = await readFile(systemctlLog, "utf8");
  assert.equal(marker.pluginId, "bitshaker.ring-cam");
  assert.equal(marker.backendVersion, 8);
  assert.equal(marker.ringMqttCommit, "6bd8ed692ccb8c2dd67bd8053ebacc17c7b399d1");
  assert.equal(marker.managedGo2rtc, false);
  assert.equal(marker.managedNode, false);
  const helper = join(data, "omarchy-ring", "ring-mqtt", "ringstream", "ringstream");
  assert.equal(await readFile(helper, "utf8"), "helper\n");
  await access(join(home, ".local", "bin", "omarchy-ring-node"));
  await access(join(home, ".local", "lib", "omarchy-ring", "remove-backend.sh"));
  await access(join(config, "systemd", "user", "omarchy-ring-cleanup.path"));
  await access(join(config, "omarchy-ring", "config.json"));
  assert.match(systemctlCalls, /enable --now omarchy-ring-cleanup\.path/);
  assert.match(systemctlCalls, /enable omarchy-ring-mosquitto\.service/);
  assert.match(systemctlCalls, /restart omarchy-ring-mosquitto\.service/);
  assert.match(systemctlCalls, /enable omarchy-ring-bridge\.service/);
  assert.match(systemctlCalls, /restart omarchy-ring-bridge\.service/);
  assert.match(systemctlCalls, /disable --now omarchy-ring-mqtt\.service/);

  // Re-run setup against the same home, including a stale wrapped sign-in.
  const checkout = join(data, "omarchy-ring", "ring-mqtt");
  await assertPlaybackHelper(checkout);
  const stateFile = join(checkout, "ring-state.json");
  const configFile = join(checkout, "config.json");
  const configText = JSON.stringify({ mqtt_url: "mqtt://localhost:1884" });
  await writeFile(configFile, configText);
  for (const [payload, usable] of [[{ hid: "only" }, false], [{ hid: "ok", rt: "fixture" }, true]]) {
    const token = Buffer.from(JSON.stringify(payload)).toString("base64");
    const saved = JSON.stringify({ ring_token: token });
    await writeFile(stateFile, saved);
    await writeFile(systemctlLog, "");
    await setup("--update");
    await assertPlaybackHelper(checkout);
    assert.equal(await readFile(stateFile, "utf8"), saved);
    assert.equal(await readFile(configFile, "utf8"), configText);
    const actions = await readFile(systemctlLog, "utf8");
    assert.equal(actions.includes("restart omarchy-ring-mqtt.service"), usable);
    assert.equal(actions.includes("disable --now omarchy-ring-mqtt.service"), !usable);
  }
});

test("manager setup rejects an explicitly selected unsupported Node.js runtime", async () => {
  const home = await mkdtemp(join(tmpdir(), "omarchy-ring-node-check-"));
  const config = join(home, "config");
  const state = join(home, "state");
  const data = join(home, "data");
  const cache = join(home, "cache");
  const stubs = join(home, "stubs");

  await mkdir(stubs, { recursive: true });
  await writeFile(join(stubs, "pacman"), "#!/bin/sh\nexit 0\n");
  await writeFile(join(stubs, "systemctl"), "#!/bin/sh\nexit 0\n");
  await writeFile(join(stubs, "node"), "#!/bin/sh\nprintf 'v26.2.0\\n'\n");
  await writeFile(join(stubs, "npm-cli.js"), "// npm test stub\n");
  for (const command of ["pacman", "systemctl", "node"])
    await chmod(join(stubs, command), 0o755);

  await assert.rejects(
    execFileAsync("bash", [setupPath.pathname, "--plugin-manager"], {
      env: {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: config,
        XDG_STATE_HOME: state,
        XDG_DATA_HOME: data,
        XDG_CACHE_HOME: cache,
        PATH: `${stubs}:${process.env.PATH}`,
        OMARCHY_RING_NODE_BINARY: join(stubs, "node"),
        OMARCHY_RING_NPM_CLI: join(stubs, "npm-cli.js"),
      },
    }),
    error => {
      assert.match(error.stderr, /OMARCHY_RING_NODE_BINARY\/OMARCHY_RING_NPM_CLI is missing or unsupported/);
      assert.match(error.stderr, /supports Node\.js 20, 22, or 24/);
      return true;
    }
  );
});

test("manager setup falls back to a private runtime when the system Node.js is unsupported", async () => {
  const home = await mkdtemp(join(tmpdir(), "omarchy-ring-private-node-"));
  const config = join(home, "config");
  const state = join(home, "state");
  const data = join(home, "data");
  const cache = join(home, "cache");
  const stubs = join(home, "stubs");
  const localBin = join(home, ".local", "bin");
  const privateNode = join(data, "omarchy-ring", "node");
  const systemctlLog = join(home, "systemctl.log");

  const supportedNode = `#!/bin/bash
if [[ $1 == --version ]]; then
  printf 'v22.24.0\\n'
elif [[ $1 == */mqtt-security.mjs ]]; then
  exec "$TEST_NODE" "$@"
${installFixture}
elif [[ " $* " == *" audit "* ]]; then
  printf '{"metadata":{"vulnerabilities":{"critical":0,"high":0,"moderate":0,"low":0,"total":0}}}\\n'
fi
exit 0
`;

  await mkdir(stubs, { recursive: true });
  await mkdir(localBin, { recursive: true });
  await mkdir(join(privateNode, "bin"), { recursive: true });
  await mkdir(join(privateNode, "lib", "node_modules", "npm", "bin"), { recursive: true });


  // A pre-staged private runtime must be reused, so any download is a failure.
  await writeFile(join(stubs, "curl"), "#!/bin/sh\necho 'unexpected download' >&2\nexit 1\n");
  await writeFile(join(stubs, "pacman"), "#!/bin/sh\n[ \"$1\" = \"-Q\" ] && exit 0\nexit 0\n");
  await writeFile(join(stubs, "systemctl"), "#!/bin/sh\nprintf '%s\\n' \"$*\" >>\"$SYSTEMCTL_LOG\"\nexit 0\n");
  await writeFile(join(stubs, "git"), `#!/bin/bash
set -e
if [[ $1 == -C && $3 == init ]]; then
  mkdir -p "$2/.git"
fi
if [[ $1 == -C && $3 == checkout ]]; then
  mkdir -p "$2/ringstream/bin"
  printf '{}\\n' >"$2/config.json"
  printf 'helper\\n' >"$2/ringstream/bin/ringstream_linux_amd64"
  printf 'helper\\n' >"$2/ringstream/bin/ringstream_linux_arm64"
fi
if [[ $1 == -C && $3 == rev-parse ]]; then
  printf '%s\\n' 6bd8ed692ccb8c2dd67bd8053ebacc17c7b399d1
fi
exit 0
`);
  // The system runtime is a version the pinned Ring client does not support.
  await writeFile(join(stubs, "system-node"), "#!/bin/sh\nprintf 'v26.8.1\\n'\n");
  await writeFile(join(stubs, "system-npm-cli.js"), "// npm test stub\n");
  await writeFile(join(privateNode, "bin", "node"), supportedNode);
  await writeFile(join(privateNode, "lib", "node_modules", "npm", "bin", "npm-cli.js"), "// npm test stub\n");
  for (const command of ["curl", "pacman", "systemctl", "git", "system-node"])
    await chmod(join(stubs, command), 0o755);
  await chmod(join(privateNode, "bin", "node"), 0o755);

  await execFileAsync("bash", [setupPath.pathname, "--plugin-manager"], {
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: config,
      XDG_STATE_HOME: state,
      XDG_DATA_HOME: data,
      XDG_CACHE_HOME: cache,
      PATH: `${stubs}:${process.env.PATH}`,
      SYSTEMCTL_LOG: systemctlLog,
      TEST_NODE: process.execPath,
      OMARCHY_RING_SYSTEM_NODE: join(stubs, "system-node"),
      OMARCHY_RING_SYSTEM_NPM_CLI: join(stubs, "system-npm-cli.js"),
      OMARCHY_RING_NODE_BINARY: "",
      OMARCHY_RING_NPM_CLI: "",
    },
  });

  const marker = JSON.parse(await readFile(join(data, "omarchy-ring", ".installed"), "utf8"));
  assert.equal(marker.managedNode, true, "a private runtime must be recorded for cleanup");
  assert.equal(marker.backendVersion, 8);
  await assertPlaybackHelper(join(data, "omarchy-ring", "ring-mqtt"));

  for (const name of ["bridge", "mqtt"]) {
    const unit = await readFile(join(config, "systemd", "user", `omarchy-ring-${name}.service`), "utf8");
    assert.ok(unit.includes("ExecStart=%h/.local/bin/omarchy-ring-node "));
  }
  const shim = await readFile(join(localBin, "omarchy-ring-node"), "utf8");
  assert.match(shim, /exec .*omarchy-ring\/node\/bin\/node "\$@"/, "the shim must point at the private runtime");
});

test("a bad private Node archive is rejected and staging files are removed", async () => {
  const home = await mkdtemp(join(tmpdir(), "omarchy-ring-download-"));
  const stubs = join(home, "stubs");
  await mkdir(stubs);
  for (const name of ["systemctl", "pacman", "curl"])
    await writeFile(join(stubs, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const env = {
    HOME: home, PATH: `${stubs}:${process.env.PATH}`,
    OMARCHY_RING_SYSTEM_NODE: join(home, "missing"),
  };
  await assert.rejects(execFileAsync("bash", [setupPath.pathname, "--plugin-manager"], { env }),
    error => /Node.js checksum did not match/.test(error.stderr));
  const files = await readdir(join(home, ".local", "share", "omarchy-ring"));
  assert.deepEqual(files.filter(name => name.startsWith(".node") || name === "node" || name === ".installed"), []);
});
