import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const commandPath = new URL('../bin/omarchy-ring', import.meta.url);

test('panel deep links carry the selected Ring event', async () => {
  const command = await readFile(commandPath, 'utf8');

  assert.match(command, /--arg eventSelector "\$event_selector"/);
  assert.match(command, /\{cameraId:\$cameraId,eventSelector:\$eventSelector\}/);
  assert.match(command, /open_panel "\$\{2:-\}" "\$\{3:-\}"/);
  assert.match(command, /omarchy-shell "\$plugin_id" openEvent "\$camera_id" "\$event_id"/);
  const widget = await readFile(new URL('../BarWidget.qml', import.meta.url), 'utf8');
  assert.match(widget, /ShellIpc \{\s*target: root.moduleName/);
  assert.match(widget, /function openEvent\(cameraId: string, eventId: string\)[\s\S]*?widget.open\(JSON.stringify\(\{ cameraId: cameraId, eventId: eventId \}\)\)/);
  assert.match(command, /open_event_panel "\$\{2:-\}" "\$\{3:-\}"/);
});

test('recorded-event selection publishes to the camera MQTT topic', async () => {
  const command = await readFile(commandPath, 'utf8');

  assert.match(command, /event_select\/command/);
  assert.match(command, /mosquitto_pub "\$\{args\[@\]\}"/);
  assert.match(command, /\^\(Motion\|Ding\|On-demand\)/);
  assert.match(command, /\.eventSelection\.revision \/\/ 0/);
  assert.match(command, /\.selector == \$selector and \.revision > \$baseline/);
});

test('recorded-event thumbnails are constrained to the private snapshot cache', async () => {
  const command = await readFile(commandPath, 'utf8');

  assert.match(command, /capture_event_thumbnail\(\)/);
  assert.match(command, /\.eventStreamUrl \/\/ empty/);
  assert.match(command, /resolved_target != "\$resolved_dir\/"\*/);
  assert.match(command, /-frames:v 1/);
  assert.match(command, /for attempt in 1 2 3/);
  assert.match(command, /capture-event-thumbnail\)/);
});

test('multi-camera streaming omits cameras reported offline', async () => {
  const command = await readFile(commandPath, 'utf8');

  assert.match(command, /\.cameras\[\] \| select\(\.online != false\) \| \.id/);
  assert.match(command, /No responsive camera streams/);
  assert.match(command, /ffprobe -v error -rtsp_transport tcp/);
  assert.match(command, /-show_frames -show_entries frame=media_type/);
  assert.match(command, /sleep "\$probe_handoff_seconds"[\s\S]*?stop_stream_probes/);
  assert.match(command, /function view_all_cameras|view_all_cameras\(\)/);
  assert.match(command, /columns \* \(columns \+ 1\) < count/);
  assert.match(command, /last_row_offset/);
  assert.match(command, /xstack=inputs=\$count:layout=\$layout:fill=black\[vo\]/);
  assert.match(command, /--title="Ring · All cameras"/);
  assert.match(command, /view-all\)\s*view_all_cameras/);
});
