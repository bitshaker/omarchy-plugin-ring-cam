import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";

const execFileAsync = promisify(execFile);
const pluginId = "bitshaker.ring-cam";

async function exists(path) {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function assertNoSymlinks(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const path = join(directory, entry.name);
    const stat = await lstat(path);
    assert.equal(stat.isSymbolicLink(), false, `publishing tree contains symlink: ${path}`);
    if (stat.isDirectory()) await assertNoSymlinks(path);
  }
}

test("publishing files and manifest match the Omarchy marketplace contract", async () => {
  const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  const bar = await readFile(new URL("../BarWidget.qml", import.meta.url), "utf8");
  const panel = await readFile(new URL("../Panel.qml", import.meta.url), "utf8");

  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.id, pluginId);
  assert.match(manifest.id, /^bitshaker\./);
  for (const field of ["name", "version", "author", "description", "kinds", "entryPoints"])
    assert.ok(manifest[field], `manifest is missing ${field}`);
  assert.deepEqual(manifest.kinds, ["bar-widget"]);
  assert.equal(manifest.entryPoints.barWidget, "BarWidget.qml");
  await access(new URL(`../${manifest.entryPoints.barWidget}`, import.meta.url));
  await access(new URL("../LICENSE", import.meta.url));

  const escapedId = pluginId.replaceAll(".", "\\.");
  assert.match(bar, new RegExp(`moduleName: "${escapedId}"`));
  assert.match(panel, new RegExp(`moduleName: "${escapedId}"`));
  for (const file of ["install.sh", "bin/omarchy-ring", "scripts/setup-native.sh", "scripts/remove-backend.sh"]) {
    const script = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
    assert.ok(script.includes(`plugin_id="${pluginId}"`), file);
  }
  assert.match(readme, /## Install[\s\S]*Omarchy plugin manager/);
  assert.match(readme, /## Remove[\s\S]*Omarchy plugin manager/);
  assert.doesNotMatch(readme.match(/## Install[\s\S]*?(?=\n## )/)?.[0] || "", /\.\/install\.sh|setup-native/);
  await assertNoSymlinks(new URL("../", import.meta.url).pathname);
});

test("the widget handles both bar orientations and uses the Omarchy palette on Qt 6.12", async () => {
  const bar = await readFile(new URL("../BarWidget.qml", import.meta.url), "utf8");
  const panel = await readFile(new URL("../Panel.qml", import.meta.url), "utf8");
  for (const qml of [bar, panel]) {
    assert.match(qml, /^import qs\.Commons as Commons$/m);
    assert.doesNotMatch(qml, /(?<![.\w])Color\./);
    assert.doesNotMatch(qml, /\bText\s*\{(?!\s*textFormat: Text\.PlainText\b)/);
  }
  assert.match(bar, /implicitWidth: root\.vertical \? root\.barSize : button\.implicitWidth/);
  assert.match(bar, /implicitHeight: root\.vertical \? button\.implicitHeight : root\.barSize/);
  assert.match(panel, /Qt\.resolvedUrl\("scripts\/setup-native\.sh"\)/);
  assert.match(panel, /Array\.isArray\(bridgeState\.cameras\)/);
});

test("the installed CLI targets the new ID even in a checkout updated in place", async () => {
  const home = await mkdtemp(join(tmpdir(), "omarchy-ring-migrate-"));
  const legacy = join(home, ".config", "omarchy", "plugins", "bitshaker.ring-cameras");
  await mkdir(join(legacy, "scripts"), { recursive: true });
  await writeFile(join(legacy, "manifest.json"), JSON.stringify({ id: pluginId }));
  await writeFile(join(legacy, "scripts", "setup-native.sh"), '#!/bin/sh\necho "setup $*"\n', { mode: 0o755 });
  await writeFile(join(home, "omarchy-shell"), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
  const run = (...args) => execFileAsync(new URL("../bin/omarchy-ring", import.meta.url).pathname, args, {
    env: { HOME: home, PATH: `${home}:/usr/bin:/bin` },
  });
  const { stdout } = await run("open-event", "porch", "ding");
  assert.deepEqual(stdout.trim().split("\n"), [pluginId, "openEvent", "porch", "ding"]);
  await writeFile(join(home, "omarchy-notification-send"), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
  const args = (await run("test-notification")).stdout.trim().split("\n");
  assert.deepEqual(args.slice(-5), ["Ring Cameras", "Notification delivery is working", "--exec", "omarchy-ring", "open"]);
  assert.equal((await run("update-backend")).stdout.trim(), "setup --update");
  await writeFile(join(legacy, "manifest.json"), '{"id":"bitshaker.ring-cameras"}');
  await assert.rejects(run("update-backend"), { code: 127 });
});

test("manager removal cleanup deletes only plugin-owned state", async () => {
  const home = await mkdtemp(join(tmpdir(), "omarchy-ring-cleanup-"));
  const config = join(home, "config");
  const state = join(home, "state");
  const data = join(home, "data");
  const cache = join(home, "cache");
  const stubs = join(home, "stubs");
  const pluginData = join(data, "omarchy-ring");

  await mkdir(join(config, "systemd", "user"), { recursive: true });
  await mkdir(join(config, "omarchy-ring"), { recursive: true });
  await mkdir(join(state, "omarchy-ring"), { recursive: true });
  await mkdir(pluginData, { recursive: true });
  await mkdir(join(cache, "omarchy-ring"), { recursive: true });
  await mkdir(join(home, ".local", "lib", "omarchy-ring"), { recursive: true });
  await mkdir(join(home, ".local", "bin"), { recursive: true });
  await mkdir(stubs, { recursive: true });
  await writeFile(join(stubs, "systemctl"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  await writeFile(join(pluginData, ".installed"), '{"managedGo2rtc":false}\n');
  await writeFile(join(home, ".local", "bin", "omarchy-ring"), "owned\n");
  await writeFile(join(home, ".local", "bin", "omarchy-ring-node"), "owned\n");
  await writeFile(join(home, ".local", "bin", "go2rtc"), "pre-existing\n");
  await writeFile(join(home, "keep-me"), "unrelated\n");

  await execFileAsync("bash", [new URL("../scripts/remove-backend.sh", import.meta.url).pathname, "--if-plugin-missing"], {
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: config,
      XDG_STATE_HOME: state,
      XDG_DATA_HOME: data,
      XDG_CACHE_HOME: cache,
      PATH: `${stubs}:${process.env.PATH}`,
    },
  });

  assert.equal(await exists(join(config, "omarchy-ring")), false);
  assert.equal(await exists(join(state, "omarchy-ring")), false);
  assert.equal(await exists(pluginData), false);
  assert.equal(await exists(join(cache, "omarchy-ring")), false);
  assert.equal(await exists(join(home, ".local", "lib", "omarchy-ring")), false);
  assert.equal(await exists(join(home, ".local", "bin", "omarchy-ring")), false);
  assert.equal(await exists(join(home, ".local", "bin", "omarchy-ring-node")), false);
  assert.equal(await exists(join(home, ".local", "bin", "go2rtc")), true);
  assert.equal(await exists(join(home, "keep-me")), true);
});

for (const installedId of [pluginId, "bitshaker.ring-cameras"]) {
  test(`cleanup preserves the shared backend while ${installedId} is installed`, async () => {
    const home = await mkdtemp(join(tmpdir(), "omarchy-ring-preserve-"));
    const config = join(home, "config");
    const state = join(home, "state");
    const data = join(home, "data");
    const cache = join(home, "cache");
    const pluginDir = join(config, "omarchy", "plugins", installedId);
    const pluginData = join(data, "omarchy-ring");

    await mkdir(pluginDir, { recursive: true });
    await mkdir(pluginData, { recursive: true });
    await writeFile(join(pluginDir, "manifest.json"), "{}\n");
    await writeFile(join(pluginData, "ring-state.json"), "sensitive\n");

    await execFileAsync("bash", [new URL("../scripts/remove-backend.sh", import.meta.url).pathname, "--if-plugin-missing"], {
      env: {
        ...process.env,
        HOME: home,
        XDG_CONFIG_HOME: config,
        XDG_STATE_HOME: state,
        XDG_DATA_HOME: data,
        XDG_CACHE_HOME: cache,
      },
    });

    assert.equal(await exists(join(pluginData, "ring-state.json")), true);
  });
}
