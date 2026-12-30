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
const pluginId = "bitshaker.ring-cameras";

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
  assert.match(readme, /## Install[\s\S]*Omarchy plugin manager/);
  assert.match(readme, /## Remove[\s\S]*Omarchy plugin manager/);
  assert.doesNotMatch(readme.match(/## Install[\s\S]*?(?=\n## )/)?.[0] || "", /\.\/install\.sh|setup-native/);
  await assertNoSymlinks(new URL("../", import.meta.url).pathname);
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

test("cleanup refuses to remove backend data while the plugin is installed", async () => {
  const home = await mkdtemp(join(tmpdir(), "omarchy-ring-preserve-"));
  const config = join(home, "config");
  const state = join(home, "state");
  const data = join(home, "data");
  const cache = join(home, "cache");
  const pluginDir = join(config, "omarchy", "plugins", pluginId);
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
