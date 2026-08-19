import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const setupPath = new URL("../scripts/setup-native.sh", import.meta.url);

test("native setup prepares go2rtc files after cloning", async () => {
  const setup = await readFile(setupPath, "utf8");
  assert.match(setup, /omarchy pkg add .*qt6-multimedia/);
  const cloneIndex = setup.indexOf('git clone --branch "$ring_mqtt_version"');
  const fileModeIndexes = [...setup.matchAll(/git -C "\$ring_dir" config core\.fileMode false/g)]
    .map(match => match.index);
  const mkdirIndex = setup.indexOf('mkdir -p "$ring_dir/config"');
  const chmodIndex = setup.indexOf('chmod 700 "$ring_dir/config"');
  const scriptsIndex = setup.indexOf("chmod 755 \\");
  const startScriptIndex = setup.indexOf('"$ring_dir/scripts/start-stream.sh"');
  const monitorScriptIndex = setup.indexOf('"$ring_dir/scripts/monitor-stream.sh"');
  const serviceIndex = setup.indexOf("systemctl --user daemon-reload");

  assert.notEqual(cloneIndex, -1, "setup must retain the ring-mqtt clone step");
  assert.equal(fileModeIndexes.length, 2, "setup must handle existing and fresh checkouts");
  assert.ok(fileModeIndexes[0] < cloneIndex, "existing mode changes must not block updates");
  assert.ok(fileModeIndexes[1] > cloneIndex, "fresh clones must ignore executable-bit changes");
  assert.notEqual(mkdirIndex, -1, "setup must create ring-mqtt/config");
  assert.notEqual(chmodIndex, -1, "the go2rtc config directory must be private");
  assert.notEqual(scriptsIndex, -1, "go2rtc streaming helpers must be executable");
  assert.ok(startScriptIndex > scriptsIndex, "start-stream.sh must be executable");
  assert.ok(monitorScriptIndex > startScriptIndex, "monitor-stream.sh must be executable");
  assert.ok(mkdirIndex > cloneIndex, "the config directory must not block a fresh clone");
  assert.ok(chmodIndex > mkdirIndex, "permissions must be applied after creation");
  assert.ok(scriptsIndex > chmodIndex, "streaming helpers must be prepared after cloning");
  assert.ok(serviceIndex > scriptsIndex, "go2rtc files must be ready before services start");
});
