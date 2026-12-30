import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const bridgePath = fileURLToPath(new URL('../bridge/bridge.mjs', import.meta.url));

async function waitFor(check, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolveWait => setTimeout(resolveWait, 40));
  }
  throw lastError || new Error('Timed out waiting for bridge state');
}

async function checkNotification(t, kind) {
  const root = await mkdtemp(join(tmpdir(), 'omarchy-ring-test-'));
  const fakeBin = join(root, 'bin');
  const configDir = join(root, 'config');
  const stateDir = join(root, 'state');
  const cacheDir = join(root, 'cache');
  const notifyLog = join(root, 'notification.log');
  await Promise.all([mkdir(fakeBin), mkdir(configDir), mkdir(stateDir), mkdir(cacheDir)]);

  const fakeSubscriber = `#!/bin/bash
args="$*"
if [[ $args == *snapshot/image* ]]; then
  printf '\\377\\330'
  head -c 128 /dev/zero
  printf '\\377\\331'
elif [[ $args == *info/state* ]]; then
  printf '%s\\t%s\\n' 'homeassistant/camera/front/config' '{"state_topic":"ring/home/camera/cam12345/info/state","device":{"name":"Front Door"}}'
  printf '%s\\t%s\\n' 'ring/home/camera/cam12345/status' 'online'
  printf '%s\\t%s\\n' 'ring/home/camera/cam12345/info/state' '{"batteryLevel":91,"wirelessNetwork":null,"wirelessSignal":null,"stream_Source":"rtsp://ring-mqtt:8554/cam12345_live"}'
  printf '%s\\t%s\\n' 'ring/home/camera/cam12345/status' 'online'
  printf '%s\\t%s\\n' 'ring/home/camera/cam12345/event_select/state' 'Motion 1'
  printf '%s\\t%s\\n' 'ring/home/camera/cam12345/event_select/attributes' '{"eventId":"recording-123","recordingUrl":"https://example.invalid/private-signed-url"}'
  printf '%s\\t%s\\n' 'ring/home/camera/cam12345/motion/attributes' '{"lastMotion":1767225600,"lastMotionTime":"2026-01-01T00:00:00Z","personDetected":true}'
  exec sleep 30
else
  sleep 0.1
  printf '%s\\t%s\\n' 'ring/home/camera/cam12345/${kind}/state' 'ON'
  exec sleep 30
fi
`;
  const fakeNotify = `#!/bin/bash
printf '%s\\0' "$@" >"$NOTIFY_LOG"
`;
  await writeFile(join(fakeBin, 'mosquitto_sub'), fakeSubscriber);
  await writeFile(join(fakeBin, 'omarchy-notification-send'), fakeNotify);
  await chmod(join(fakeBin, 'mosquitto_sub'), 0o755);
  await chmod(join(fakeBin, 'omarchy-notification-send'), 0o755);

  const configPath = join(configDir, 'config.json');
  await writeFile(join(configDir, 'rtsp.json'), JSON.stringify({ username: 'viewer', password: 'fixture' }));
  await writeFile(configPath, JSON.stringify({
    mqttHost: '127.0.0.1',
    mqttPort: 1883,
    topicPrefix: 'ring',
    rtspHost: '127.0.0.1:8554',
    notifyDing: true,
    notifyMotion: true,
    notificationDelayMs: 250,
    cameraNames: { cam12345: 'Front Door <b>&\u202e' }
  }));

  const bridge = spawn(process.execPath, [bridgePath], {
    env: {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH}`,
      XDG_CONFIG_HOME: configDir,
      XDG_STATE_HOME: stateDir,
      XDG_CACHE_HOME: cacheDir,
      OMARCHY_RING_CONFIG: configPath,
      NOTIFY_LOG: notifyLog
    },
    stdio: ['ignore', 'ignore', 'pipe']
  });
  t.after(async () => {
    if (bridge.exitCode === null && bridge.signalCode === null) {
      const closed = new Promise(resolve => bridge.once('close', resolve));
      bridge.kill('SIGTERM');
      await closed;
    }
    await rm(root, { recursive: true, force: true });
  });

  const statePath = join(stateDir, 'omarchy-ring', 'state.json');
  const state = await waitFor(async () => {
    const candidate = JSON.parse(await readFile(statePath, 'utf8'));
    return candidate.cameras?.[0]?.recentEvents?.length === 2 ? candidate : null;
  });
  assert.equal(state.connected, true);
  assert.equal(state.cameras[0].id, 'cam12345');
  assert.equal(state.cameras[0].name, 'Front Door <b>&\u202e');
  assert.equal(state.cameras[0].battery, 91);
  assert.equal(state.cameras[0].online, false);
  assert.ok(state.cameras[0].statusUpdatedAt);
  assert.equal(state.cameras[0].lastEvent.type, kind);
  assert.equal(state.cameras[0].recentEvents[0].selector, kind === 'ding' ? 'Ding 1' : 'Motion 1');
  assert.equal(state.cameras[0].recentEvents[1].selector, kind === 'ding' ? 'Motion 1' : 'Motion 2');
  assert.equal(state.cameras[0].recentEvents[1].at, '2026-01-01T00:00:00.000Z');
  assert.equal(state.cameras[0].eventSelection.selector, 'Motion 1');
  assert.equal(state.cameras[0].eventSelection.eventId, 'recording-123');
  assert.equal(state.cameras[0].eventSelection.status, 'ready');
  assert.equal(state.cameras[0].eventSelection.revision, 1);
  assert.equal(JSON.stringify(state).includes('private-signed-url'), false);
  assert.equal(state.cameras[0].streamUrl, 'rtsp://viewer:fixture@127.0.0.1:8554/cam12345_live');
  assert.equal(state.cameras[0].eventStreamUrl, 'rtsp://viewer:fixture@127.0.0.1:8554/cam12345_event');

  const snapshot = await waitFor(() => readFile(join(cacheDir, 'omarchy-ring', 'snapshots', 'cam12345.jpg')));
  assert.equal(snapshot[0], 0xff);
  assert.equal(snapshot[1], 0xd8);
  const stateWithSnapshot = await waitFor(async () => {
    const current = JSON.parse(await readFile(statePath, 'utf8'));
    return current.cameras[0].snapshotUpdatedAt ? current : null;
  });
  assert.ok(Date.now() - Date.parse(stateWithSnapshot.cameras[0].snapshotUpdatedAt) < 60_000);

  const eventSnapshot = await waitFor(async () => {
    const current = JSON.parse(await readFile(statePath, 'utf8'));
    return readFile(current.cameras[0].recentEvents[0].snapshotPath);
  });
  assert.equal(eventSnapshot[0], 0xff);
  assert.equal(eventSnapshot[1], 0xd8);

  const notification = await waitFor(async () => {
    const text = await readFile(notifyLog, 'utf8');
    return text.endsWith('\0') && text;
  });
  assert.doesNotMatch(notification, /[<>&\u202e]/);
  assert.deepEqual(notification.split('\0').slice(0, -1), [
    '--app-name', 'omarchy-ring', '--urgency', kind === 'ding' ? 'normal' : 'low',
    '--glyph', '\uf030', '--image', state.cameras[0].snapshotPath,
    kind === 'ding' ? 'Doorbell · Front Door b' : 'Motion · Front Door b',
    'Click to view this event', '--exec', 'omarchy-ring', 'open-event',
    'cam12345', state.cameras[0].lastEvent.id
  ]);
}

for (const kind of ['motion', 'ding']) {
  test(`bridge delivers ${kind} with a snapshot and a clickable Omarchy notification`,
    t => checkNotification(t, kind));
}
