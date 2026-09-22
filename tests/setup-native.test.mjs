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
  const runtimeIndex = setup.lastIndexOf("\nresolve_runtime\n");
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
  assert.match(setup, /ring_mqtt_version="v5\.9\.3"/);
  assert.match(setup, /ring_mqtt_commit="d28fdbd56a850d57cce2fdf43a438033e78f1e6b"/);
  assert.match(setup, /backend_version=5/);
  assert.match(setup, /node_binary="\$\{OMARCHY_RING_NODE_BINARY:-\}"/);
  assert.match(setup, /system_node="\$\{OMARCHY_RING_SYSTEM_NODE:-\/usr\/bin\/node\}"/);
  assert.match(setup, /20\|22\|24/);
  assert.match(setup, /node_version="v22\.23\.2"/);
  assert.match(setup, /d60acfe00a2932254bb0ad20e01b0d74397a0875595de719654b214f4b03f307/);
  assert.match(setup, /fff4078c5def658577f92c88db7db3bc0072924bfb93fe52c1e744a54e94abb8/);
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
  assert.match(setup, /"\$ring_dir\/scripts\/start-stream\.sh"/);
  assert.match(setup, /"\$ring_dir\/scripts\/monitor-stream\.sh"/);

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
  mkdir -p "$2/scripts"
  printf '{}\\n' >"$2/config.json"
  printf '#!/bin/sh\\n' >"$2/scripts/start-stream.sh"
  printf '#!/bin/sh\\n' >"$2/scripts/monitor-stream.sh"
fi
if [[ $1 == -C && $3 == rev-parse ]]; then
  printf '%s\\n' d28fdbd56a850d57cce2fdf43a438033e78f1e6b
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
  assert.equal(marker.ringMqttCommit, "d28fdbd56a850d57cce2fdf43a438033e78f1e6b");
  assert.equal(marker.managedGo2rtc, false);
  assert.equal(marker.managedNode, false);
  await access(join(home, ".local", "bin", "omarchy-ring-node"));
  await access(join(home, ".local", "lib", "omarchy-ring", "remove-backend.sh"));
  await access(join(config, "systemd", "user", "omarchy-ring-cleanup.path"));
  await access(join(config, "omarchy-ring", "config.json"));
  assert.match(systemctlCalls, /enable --now omarchy-ring-cleanup\.path/);
  assert.match(systemctlCalls, /enable omarchy-ring-mosquitto\.service/);
  assert.match(systemctlCalls, /restart omarchy-ring-mosquitto\.service/);
  assert.match(systemctlCalls, /enable omarchy-ring-bridge\.service/);
  assert.match(systemctlCalls, /restart omarchy-ring-bridge\.service/);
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
        PATH: `${stubs}:/usr/bin`,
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
  printf 'v22.23.2\\n'
elif [[ " $* " == *" audit "* ]]; then
  printf '{"metadata":{"vulnerabilities":{"critical":0,"high":0,"moderate":0,"low":0,"total":0}}}\\n'
fi
exit 0
`;

  await mkdir(stubs, { recursive: true });
  await mkdir(localBin, { recursive: true });
  await mkdir(join(privateNode, "bin"), { recursive: true });
  await mkdir(join(privateNode, "lib", "node_modules", "npm", "bin"), { recursive: true });

  await writeFile(join(localBin, "go2rtc"), "#!/bin/sh\nexit 0\n");
  await chmod(join(localBin, "go2rtc"), 0o755);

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
  mkdir -p "$2/scripts"
  printf '{}\\n' >"$2/config.json"
  printf '#!/bin/sh\\n' >"$2/scripts/start-stream.sh"
  printf '#!/bin/sh\\n' >"$2/scripts/monitor-stream.sh"
fi
if [[ $1 == -C && $3 == rev-parse ]]; then
  printf '%s\\n' d28fdbd56a850d57cce2fdf43a438033e78f1e6b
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
      PATH: `${stubs}:/usr/bin`,
      SYSTEMCTL_LOG: systemctlLog,
      OMARCHY_RING_SYSTEM_NODE: join(stubs, "system-node"),
      OMARCHY_RING_SYSTEM_NPM_CLI: join(stubs, "system-npm-cli.js"),
      OMARCHY_RING_NODE_BINARY: "",
      OMARCHY_RING_NPM_CLI: "",
    },
  });

  const marker = JSON.parse(await readFile(join(data, "omarchy-ring", ".installed"), "utf8"));
  assert.equal(marker.managedNode, true, "a private runtime must be recorded for cleanup");
  assert.equal(marker.backendVersion, 5);

  const shim = await readFile(join(localBin, "omarchy-ring-node"), "utf8");
  assert.match(shim, /exec .*omarchy-ring\/node\/bin\/node "\$@"/, "the shim must point at the private runtime");
});
