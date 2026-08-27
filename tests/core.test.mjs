import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addHistoricalEvent,
  addRecentEvent,
  buildEventStreamUrl,
  buildStreamUrl,
  cleanName,
  discoveryCamera,
  normalizeEventSelection,
  normalizeEventTimestamp,
  normalizeInfo,
  parseCameraTopic,
  publicCamera,
  resolveCameraOnline
} from '../bridge/core.mjs';

test('parses Ring camera topics', () => {
  assert.deepEqual(
    parseCameraTopic('ring/home-1/camera/abc123/ding/state'),
    { locationId: 'home-1', cameraId: 'abc123', suffix: 'ding/state' }
  );
  assert.equal(parseCameraTopic('ring/home-1/alarm/abc123/status'), null);
  assert.equal(parseCameraTopic('ring/home-1/camera/bad;command/info/state'), null);
});

test('handles custom topic prefixes literally', () => {
  assert.deepEqual(
    parseCameraTopic('ring.prod/home/camera/cam/info/state', 'ring.prod'),
    { locationId: 'home', cameraId: 'cam', suffix: 'info/state' }
  );
});

test('normalizes ring-mqtt info payloads', () => {
  assert.deepEqual(normalizeInfo(JSON.stringify({
    batteryLevel: 87,
    firmwareStatus: 'Up to Date',
    wirelessSignal: -51,
    stream_Source: 'rtsp://ring-mqtt:8554/abc_live'
  })), {
    name: undefined,
    battery: 87,
    firmware: 'Up to Date',
    signal: -51,
    streamUrl: 'rtsp://ring-mqtt:8554/abc_live',
    healthOnline: true
  });
});

test('uses explicit null connectivity health as an offline proxy', () => {
  assert.equal(normalizeInfo(JSON.stringify({
    wirelessNetwork: null,
    wirelessSignal: null
  })).healthOnline, false);
  assert.equal(normalizeInfo(JSON.stringify({
    stream_Source: 'rtsp://ring-mqtt:8554/abc_live'
  })).healthOnline, null);
  assert.equal(normalizeInfo(JSON.stringify({
    wiredNetwork: 'connected'
  })).healthOnline, true);
});

test('normalizes existing Ring motion and doorbell timestamps', () => {
  assert.equal(
    normalizeEventTimestamp('{"lastMotionTime":"2026-08-18T23:51:26Z"}', 'motion'),
    '2026-08-18T23:51:26.000Z'
  );
  assert.equal(
    normalizeEventTimestamp({ lastDing: 1786840198 }, 'ding'),
    '2026-08-16T00:29:58.000Z'
  );
  assert.equal(normalizeEventTimestamp({ lastMotionTime: 'none', lastMotion: 0 }, 'motion'), '');
});

test('normalizes event selection without exposing its recording URL', () => {
  assert.deepEqual(normalizeEventSelection({
    eventId: 'ring-event-1',
    recordingUrl: 'https://example.invalid/signed-recording'
  }), { eventId: 'ring-event-1', status: 'ready' });
  assert.deepEqual(normalizeEventSelection({
    eventId: '0',
    recordingUrl: '<Recording Not Found>'
  }), { eventId: '0', status: 'unavailable' });
  assert.deepEqual(normalizeEventSelection({
    eventId: '0',
    recordingUrl: '<Transcoding in Progress>'
  }), { eventId: '0', status: 'pending' });
});

test('camera health takes precedence over a generic online heartbeat', () => {
  assert.equal(resolveCameraOnline(false, true), false);
  assert.equal(resolveCameraOnline(true, true), true);
  assert.equal(resolveCameraOnline(null, true), true);
  assert.equal(resolveCameraOnline(true, false), false);
  assert.equal(resolveCameraOnline(null, null), null);
});

test('rewrites RTSP host and adds credentials', () => {
  assert.equal(
    buildStreamUrl('abc', 'rtsp://container:8554/abc_live', {
      rtspHost: '127.0.0.1:8554',
      rtspUsername: 'viewer',
      rtspPassword: 'secret'
    }),
    'rtsp://viewer:secret@127.0.0.1:8554/abc_live'
  );
});

test('builds a fallback RTSP URL', () => {
  assert.equal(
    buildStreamUrl('abc', '', { rtspHost: 'localhost:9554' }),
    'rtsp://localhost:9554/abc_live'
  );
});

test('derives the recorded-event RTSP URL from the live stream', () => {
  assert.equal(
    buildEventStreamUrl('abc', 'rtsp://viewer:secret@localhost:8554/abc_live'),
    'rtsp://viewer:secret@localhost:8554/abc_event'
  );
});

test('keeps the five latest selectors for each Ring event type', () => {
  let events = [];
  for (let index = 0; index < 6; index += 1) {
    events = addRecentEvent(events, {
      id: `motion-${index}`,
      type: 'motion',
      at: new Date(2026, 0, 1, 0, 0, index).toISOString()
    });
  }
  events = addRecentEvent(events, {
    id: 'ding-1',
    type: 'ding',
    at: new Date(2026, 0, 1, 0, 1, 0).toISOString()
  });

  assert.equal(events.filter(event => event.type === 'motion').length, 5);
  assert.deepEqual(
    events.filter(event => event.type === 'motion').map(event => event.selector),
    ['Motion 1', 'Motion 2', 'Motion 3', 'Motion 4', 'Motion 5']
  );
  assert.equal(events.find(event => event.type === 'ding').selector, 'Ding 1');
});

test('adds missed history without duplicating a freshly observed event', () => {
  const historical = {
    id: 'history-motion',
    type: 'motion',
    at: '2026-08-18T23:51:26.000Z'
  };
  const seeded = addHistoricalEvent([], historical);
  assert.equal(seeded[0].selector, 'Motion 1');

  const duplicate = addHistoricalEvent(seeded, {
    id: 'history-motion-duplicate',
    type: 'motion',
    at: '2026-08-18T23:51:29.000Z'
  });
  assert.equal(duplicate, seeded);

  const missed = addHistoricalEvent(seeded, {
    id: 'history-motion-new',
    type: 'motion',
    at: '2026-08-18T23:52:26.000Z'
  });
  assert.deepEqual(missed.map(event => event.selector), ['Motion 1', 'Motion 2']);
});

test('extracts camera identity from Home Assistant discovery', () => {
  assert.deepEqual(discoveryCamera({
    state_topic: 'ring/location/camera/a1b2c3d4/info/state',
    device: { name: 'Front Door' }
  }), {
    cameraId: 'a1b2c3d4',
    name: 'Front Door',
    locationId: 'location'
  });
});

test('public state excludes internal fields', () => {
  assert.deepEqual(publicCamera({ id: 'cam', name: '  Front   Door  ', online: true, private: 'no' }), {
    id: 'cam',
    locationId: '',
    name: 'Front Door',
    online: true,
    statusUpdatedAt: '',
    battery: null,
    firmware: '',
    signal: null,
    streamUrl: '',
    eventStreamUrl: '',
    snapshotPath: '',
    snapshotUpdatedAt: '',
    lastEvent: null,
    recentEvents: [],
    eventSelection: { selector: '', eventId: '', status: 'idle', revision: 0, updatedAt: '' }
  });
  assert.equal(cleanName('', 'cam'), 'cam');
});

test('public state preserves unknown camera availability', () => {
  assert.equal(publicCamera({ id: 'unknown', online: null }).online, null);
  assert.equal(publicCamera({ id: 'offline', online: false }).online, false);
  assert.equal(publicCamera({ id: 'online', online: true }).online, true);
});
