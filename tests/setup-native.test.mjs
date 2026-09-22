import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";

const setupPath = new URL("../scripts/setup-native.sh", import.meta.url);
const execFileAsync = promisify(execFile);

test("manager setup is explicit, pinned, and prepares services in a safe order", async () => {
  const setup = await readFile(setupPath, "utf8");
  const supportIndex = setup.lastIndexOf("\ninstall_support_files\n");
  const packageIndex = setup.lastIndexOf("\ninstall_official_packages\n");
  const runtimeIndex = setup.lastIndexOf("\nverify_runtime\n");
  const go2rtcIndex = setup.lastIndexOf("\ninstall_go2rtc\n");
  const fetchIndex = setup.indexOf('git -C "$clone_stage" fetch --depth 1 origin "$ring_mqtt_commit"');
  const npmIndex = setup.indexOf('npm_command --prefix "$ring_dir" ci --omit=dev --no-audit --ignore-scripts');
  const serviceIndex = setup.lastIndexOf("\nstart_services\n");
  const startFunction = setup.slice(setup.indexOf("start_services()"), serviceIndex);
  const enabledServicesIndex = startFunction.indexOf("systemctl --user enable --now omarchy-ring-bridge.service");
  const markerIndex = startFunction.indexOf('>"$marker_file"');

  assert.match(setup, /--plugin-manager\) plugin_manager=true/);
  assert.match(setup, /pkexec \/usr\/bin\/pacman -S --noconfirm --needed/);
  assert.match(setup, /go2rtc_version="v1\.9\.14"/);
  assert.match(setup, /32d616af226bd731678ffde328b94cfb94e30339bfefc469cfb76323144615a6/);
  assert.match(setup, /sha256sum --check --status/);
  assert.match(setup, /ring_mqtt_version="v5\.10\.0-dev"/);
  assert.match(setup, /ring_mqtt_commit="6bd8ed692ccb8c2dd67bd8053ebacc17c7b399d1"/);
  assert.match(setup, /backend_version=5/);
  assert.match(setup, /node_binary="\$\{OMARCHY_RING_NODE_BINARY:-\/usr\/bin\/node\}"/);
  assert.match(setup, /20\|22\|24/);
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
  assert.ok(runtimeIndex < go2rtcIndex);
  assert.ok(fetchIndex >= 0 && fetchIndex < npmIndex);
  assert.ok(go2rtcIndex < serviceIndex);
  assert.ok(markerIndex > enabledServicesIndex, "success marker must be written only after services start");
});

test("manager setup completes in an isolated home without terminal input", async () => {
  const home = await mkdtemp(join(tmpdir(), "omarchy-ring-setup-"));
  const config = join(home, "config");
  const state = join(home, "state");
  const data = join(home, "data");
  const cache = join(home, "cache");
  const stubs = join(home, "stubs");
  const localBin = join(home, ".local", "bin");
  const systemctlLog = join(home, "systemctl.log");

  await mkdir(stubs, { recursive: true });
  await mkdir(localBin, { recursive: true });
  await writeFile(join(localBin, "go2rtc"), "#!/bin/sh\nexit 0\n");
  await chmod(join(localBin, "go2rtc"), 0o755);

  await writeFile(join(stubs, "pacman"), "#!/bin/sh\n[ \"$1\" = \"-Q\" ] && exit 0\nexit 0\n");
  await writeFile(join(stubs, "npm-cli.js"), "// npm test stub\n");
  await writeFile(join(stubs, "node"), `#!/bin/bash
if [[ $1 == --version ]]; then
  printf 'v22.23.2\\n'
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

  await execFileAsync("bash", [setupPath.pathname, "--plugin-manager"], {
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: config,
      XDG_STATE_HOME: state,
      XDG_DATA_HOME: data,
      XDG_CACHE_HOME: cache,
      PATH: `${stubs}:/usr/bin`,
      SYSTEMCTL_LOG: systemctlLog,
      OMARCHY_RING_NODE_BINARY: join(stubs, "node"),
      OMARCHY_RING_NPM_CLI: join(stubs, "npm-cli.js"),
    },
  });

  const marker = JSON.parse(await readFile(join(data, "omarchy-ring", ".installed"), "utf8"));
  const systemctlCalls = await readFile(systemctlLog, "utf8");
  assert.equal(marker.pluginId, "bitshaker.ring-cameras");
  assert.equal(marker.backendVersion, 5);
  assert.equal(marker.ringMqttCommit, "6bd8ed692ccb8c2dd67bd8053ebacc17c7b399d1");
  assert.equal(marker.managedGo2rtc, false);
  await access(join(home, ".local", "lib", "omarchy-ring", "remove-backend.sh"));
  await access(join(config, "systemd", "user", "omarchy-ring-cleanup.path"));
  await access(join(config, "omarchy-ring", "config.json"));
  assert.match(systemctlCalls, /enable --now omarchy-ring-cleanup\.path/);
  assert.match(systemctlCalls, /enable omarchy-ring-mosquitto\.service/);
  assert.match(systemctlCalls, /restart omarchy-ring-mosquitto\.service/);
  assert.match(systemctlCalls, /enable omarchy-ring-bridge\.service/);
  assert.match(systemctlCalls, /restart omarchy-ring-bridge\.service/);
});

test("manager setup rejects an unsupported system Node.js runtime", async () => {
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
        PATH: `${stubs}:/usr/bin`,
        OMARCHY_RING_NODE_BINARY: join(stubs, "node"),
        OMARCHY_RING_NPM_CLI: join(stubs, "npm-cli.js"),
      },
    }),
    error => {
      assert.match(error.stderr, /Unsupported system Node\.js version: v26\.2\.0/);
      assert.match(error.stderr, /supports Node\.js 20, 22, or 24/);
      return true;
    }
  );
});
