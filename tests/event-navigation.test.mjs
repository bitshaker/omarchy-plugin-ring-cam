import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const commandPath = new URL('../bin/omarchy-ring', import.meta.url);

test('panel deep links carry the selected Ring event', async () => {
  const command = await readFile(commandPath, 'utf8');

  assert.match(command, /--arg eventSelector "\$event_selector"/);
  assert.match(command, /\{cameraId:\$cameraId,eventSelector:\$eventSelector\}/);
  assert.match(command, /open_panel "\$\{2:-\}" "\$\{3:-\}"/);
  assert.match(command, /--arg eventId "\$event_id"/);
  assert.match(command, /\{cameraId:\$cameraId,eventId:\$eventId\}/);
  assert.match(command, /open_event_panel "\$\{2:-\}" "\$\{3:-\}"/);
});

test('recorded-event selection publishes to the camera MQTT topic', async () => {
  const command = await readFile(commandPath, 'utf8');

  assert.match(command, /event_select\/command/);
  assert.match(command, /mosquitto_pub "\$\{args\[@\]\}"/);
  assert.match(command, /\^\(Motion\|Ding\|On-demand\)/);
});
