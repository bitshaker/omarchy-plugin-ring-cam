#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { chmod, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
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
  parseJson,
  publicCamera,
  resolveCameraOnline
} from './core.mjs';

const home = homedir();
const configHome = process.env.XDG_CONFIG_HOME || join(home, '.config');
const stateHome = process.env.XDG_STATE_HOME || join(home, '.local', 'state');
const cacheHome = process.env.XDG_CACHE_HOME || join(home, '.cache');
const configPath = process.env.OMARCHY_RING_CONFIG || join(configHome, 'omarchy-ring', 'config.json');
const stateDir = join(stateHome, 'omarchy-ring');
const statePath = join(stateDir, 'state.json');
const snapshotDir = join(cacheHome, 'omarchy-ring', 'snapshots');

let config = {};
let connected = false;
let lastError = '';
let lastEvent = null;
let revision = 0;
let stateWriteQueue = Promise.resolve();
const cameras = new Map();
const eventState = new Map();
const pendingNotifications = new Map();
const children = new Set();

async function loadConfig() {
  const raw = await readFile(configPath, 'utf8');
  config = parseJson(raw, null);
  if (!config) throw new Error(`Invalid JSON in ${configPath}`);
  config.mqttHost ||= '127.0.0.1';
  config.mqttPort ||= 1883;
  config.topicPrefix ||= 'ring';
  config.rtspHost ||= '127.0.0.1:8554';
  if (/^(?:rtsp:\/\/)?(?:localhost|127\.0\.0\.1):8554\/?$/i.test(config.rtspHost)) {
    const { username, password } = JSON.parse(await readFile(join(dirname(configPath), 'rtsp.json'), 'utf8'));
    if (!username || !password) throw new Error('Missing local RTSP credentials');
    config.rtspHost = '127.0.0.1:8554';
    config.rtspUsername = username;
    config.rtspPassword = password;
  }
  config.notifyMotion = config.notifyMotion !== false;
  config.notifyDing = config.notifyDing !== false;
}

function cameraFor(id, locationId = '') {
  if (!cameras.has(id)) {
    cameras.set(id, {
      id,
      locationId,
      name: cleanName(config.cameraNames?.[id], id),
      online: null,
      healthOnline: null,
      integrationOnline: null,
      statusUpdatedAt: '',
      battery: null,
      firmware: '',
      signal: null,
      streamUrl: buildStreamUrl(id, '', config),
      eventStreamUrl: buildEventStreamUrl(id, '', config),
      snapshotPath: join(snapshotDir, `${id}.jpg`),
      snapshotUpdatedAt: '',
      lastEvent: null,
      recentEvents: [],
      eventSelection: { selector: '', eventId: '', status: 'idle', revision: 0, updatedAt: '' }
    });
  }
  const camera = cameras.get(id);
  if (locationId) camera.locationId = locationId;
  if (config.cameraNames?.[id]) camera.name = cleanName(config.cameraNames[id], id);
  return camera;
}

async function loadPreviousState() {
  try {
    const previous = parseJson(await readFile(statePath, 'utf8'), null);
    if (!previous) return;
    lastEvent = previous.lastEvent || null;
    for (const saved of previous.cameras || []) {
      if (!saved || !saved.id) continue;
      const camera = cameraFor(String(saved.id), String(saved.locationId || ''));
      camera.name = cleanName(saved.name, camera.id);
      // ring-mqtt availability messages are not retained. Preserve the last
      // API-backed health result until fresh camera health arrives.
      camera.healthOnline = saved.online === true ? true : (saved.online === false ? false : null);
      camera.integrationOnline = null;
      camera.online = resolveCameraOnline(camera.healthOnline, camera.integrationOnline);
      camera.statusUpdatedAt = saved.statusUpdatedAt || '';
      camera.battery = saved.battery ?? null;
      camera.firmware = saved.firmware || '';
      camera.signal = saved.signal ?? null;
      camera.streamUrl = buildStreamUrl(camera.id, saved.streamUrl, config);
      camera.eventStreamUrl = buildEventStreamUrl(camera.id, camera.streamUrl, config);
      camera.snapshotPath = saved.snapshotPath || camera.snapshotPath;
      const savedSnapshotTime = Date.parse(saved.snapshotUpdatedAt || '');
      camera.snapshotUpdatedAt = Number.isFinite(savedSnapshotTime)
        ? new Date(savedSnapshotTime).toISOString() : '';
      if (!camera.snapshotUpdatedAt) {
        try {
          const snapshot = await stat(camera.snapshotPath);
          if (snapshot.size > 0) camera.snapshotUpdatedAt = snapshot.mtime.toISOString();
        } catch {}
      }
      camera.lastEvent = saved.lastEvent || null;
      camera.recentEvents = Array.isArray(saved.recentEvents) ? saved.recentEvents : [];
      camera.eventSelection = saved.eventSelection && typeof saved.eventSelection === 'object'
        ? {
            selector: saved.eventSelection.selector || '',
            eventId: saved.eventSelection.eventId || '',
            status: saved.eventSelection.status || 'idle',
            revision: Number(saved.eventSelection.revision || 0),
            updatedAt: saved.eventSelection.updatedAt || ''
          }
        : camera.eventSelection;
    }
  } catch {}
}

function reconcileAvailability(camera, healthObservation = false) {
  const next = resolveCameraOnline(camera.healthOnline, camera.integrationOnline);
  const changed = camera.online !== next;
  camera.online = next;
  if (changed || healthObservation || !camera.statusUpdatedAt)
    camera.statusUpdatedAt = new Date().toISOString();
}

function writeState() {
  stateWriteQueue = stateWriteQueue.catch(() => {}).then(writeStateNow);
  return stateWriteQueue;
}

async function writeStateNow() {
  revision += 1;
  const body = {
    version: 1,
    revision,
    updatedAt: new Date().toISOString(),
    connected,
    error: lastError,
    lastEvent,
    cameras: [...cameras.values()]
      .map(publicCamera)
      .sort((a, b) => a.name.localeCompare(b.name))
  };
  const temporary = `${statePath}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, statePath);
}

function managedBroker() {
  return ['127.0.0.1', 'localhost'].includes(config.mqttHost) && Number(config.mqttPort) === 1883;
}

function mqttEnvironment() {
  return managedBroker()
    ? { ...process.env, XDG_CONFIG_HOME: join(configHome, 'omarchy-ring', 'mqtt-client') }
    : process.env;
}

function mqttArgs(topics, omitRetained = false) {
  const args = [
    '-h', managedBroker() ? '127.0.0.1' : String(config.mqttHost),
    '-p', String(config.mqttPort),
    '-F', '%t\t%p'
  ];
  if (!managedBroker() && config.mqttUsername) args.push('-u', String(config.mqttUsername));
  if (!managedBroker() && config.mqttPassword) args.push('-P', String(config.mqttPassword));
  if (omitRetained) args.push('-R');
  for (const topic of topics) args.push('-t', topic);
  return args;
}

function runSubscriber(name, topics, omitRetained, handler) {
  let retryMs = 1000;
  let stopped = false;

  const start = () => {
    if (stopped) return;
    const child = spawn('mosquitto_sub', mqttArgs(topics, omitRetained), {
      env: mqttEnvironment(), stdio: ['ignore', 'pipe', 'pipe']
    });
    children.add(child);
    let pending = '';

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      pending += chunk;
      let newline;
      while ((newline = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        const separator = line.indexOf('\t');
        if (separator < 0) continue;
        handler(line.slice(0, separator), line.slice(separator + 1));
      }
    });

    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-500); });
    child.on('spawn', () => {
      connected = true;
      lastError = '';
      retryMs = 1000;
      void writeState();
    });
    child.on('error', error => {
      connected = false;
      lastError = `${name}: ${error.message}`;
      void writeState();
    });
    child.on('exit', () => {
      children.delete(child);
      connected = false;
      if (stderr.trim()) lastError = `${name}: ${stderr.trim()}`;
      void writeState();
      if (!stopped) {
        setTimeout(start, retryMs);
        retryMs = Math.min(retryMs * 2, 30000);
      }
    });
  };

  start();
  return () => { stopped = true; };
}

async function metadataMessage(topic, payload) {
  if (topic.startsWith('homeassistant/')) {
    const discovered = discoveryCamera(payload, config.topicPrefix);
    if (!discovered) return;
    const camera = cameraFor(discovered.cameraId, discovered.locationId);
    if (!config.cameraNames?.[camera.id]) camera.name = discovered.name;
    await writeState();
    return;
  }

  const parsed = parseCameraTopic(topic, config.topicPrefix);
  if (!parsed) return;
  const camera = cameraFor(parsed.cameraId, parsed.locationId);

  if (parsed.suffix === 'info/state') {
    const info = normalizeInfo(payload);
    if (info.name && !config.cameraNames?.[camera.id]) camera.name = cleanName(info.name, camera.id);
    camera.battery = info.battery ?? camera.battery;
    camera.firmware = info.firmware ?? camera.firmware;
    camera.signal = info.signal ?? camera.signal;
    camera.streamUrl = buildStreamUrl(camera.id, info.streamUrl, config);
    camera.eventStreamUrl = buildEventStreamUrl(camera.id, camera.streamUrl, config);
    if (info.healthOnline !== null) {
      camera.healthOnline = info.healthOnline;
      reconcileAvailability(camera, true);
    }
  } else if (parsed.suffix === 'status') {
    const status = String(payload).trim().toLowerCase();
    camera.integrationOnline = status === 'online' ? true : (status === 'offline' ? false : null);
    reconcileAvailability(camera);
  } else if (/^(ding|motion)\/attributes$/.test(parsed.suffix)) {
    const type = parsed.suffix.startsWith('ding') ? 'ding' : 'motion';
    const at = normalizeEventTimestamp(payload, type);
    if (at) {
      const eventId = `history-${type}-${Date.parse(at).toString(36)}`;
      const snapshotPath = join(snapshotDir, `${camera.id}-${eventId}.jpg`);
      const event = {
        id: eventId,
        cameraId: camera.id,
        cameraName: camera.name,
        type,
        at,
        snapshotPath
      };
      camera.recentEvents = addHistoricalEvent(camera.recentEvents, event);
      const matchingEvent = camera.recentEvents.find(item => item.id === eventId
        || (item.type === type && Math.abs(Date.parse(item.at || 0) - Date.parse(at)) <= 5000));
      if (matchingEvent && !matchingEvent.snapshotPath) matchingEvent.snapshotPath = snapshotPath;
      if (matchingEvent) {
        try { await stat(matchingEvent.snapshotPath); }
        catch { captureSnapshot(camera, matchingEvent); }
      }
      if (camera.recentEvents.length > 0) {
        camera.lastEvent = camera.recentEvents[0];
        if (!lastEvent || Date.parse(camera.lastEvent.at) > Date.parse(lastEvent.at || 0))
          lastEvent = camera.lastEvent;
      }
    }
  } else if (parsed.suffix === 'event_select/state') {
    camera.eventSelection.selector = String(payload || '').trim();
    camera.eventSelection.status = 'selecting';
  } else if (parsed.suffix === 'event_select/attributes') {
    const selection = normalizeEventSelection(payload);
    camera.eventSelection = {
      selector: camera.eventSelection.selector,
      eventId: selection.eventId,
      status: selection.status,
      revision: camera.eventSelection.revision + 1,
      updatedAt: new Date().toISOString()
    };
  }
  await writeState();
}

function captureSnapshot(camera, event) {
  const topic = `${config.topicPrefix}/${camera.locationId}/camera/${camera.id}/snapshot/image`;
  const args = [
    '-h', managedBroker() ? '127.0.0.1' : String(config.mqttHost), '-p', String(config.mqttPort),
    '-R', '-C', '1', '-W', '8', '-t', topic
  ];
  if (!managedBroker() && config.mqttUsername) args.push('-u', String(config.mqttUsername));
  if (!managedBroker() && config.mqttPassword) args.push('-P', String(config.mqttPassword));

  const child = spawn('mosquitto_sub', args, { env: mqttEnvironment(), stdio: ['ignore', 'pipe', 'ignore'] });
  children.add(child);
  const chunks = [];
  child.stdout.on('data', chunk => chunks.push(chunk));
  child.on('exit', async code => {
    children.delete(child);
    if (code !== 0 || chunks.length === 0) return;
    const image = Buffer.concat(chunks);
    if (image.length < 100 || image[0] !== 0xff || image[1] !== 0xd8) return;
    const targets = [camera.snapshotPath];
    if (event && event.snapshotPath) targets.push(event.snapshotPath);
    for (const target of targets) {
      const temporary = `${target}.${process.pid}.${child.pid}.tmp`;
      await writeFile(temporary, image, { mode: 0o600 });
      await rename(temporary, target);
    }
    camera.snapshotUpdatedAt = new Date().toISOString();
    await writeState();
  });
}

async function sendNotification(camera, event) {
  const type = event.type;
  const enabled = type === 'ding' ? config.notifyDing : config.notifyMotion;
  if (!enabled) return;

  // The desktop notification renderer can interpret markup in a camera name.
  const name = camera.name.replace(/[<>&\p{Cc}\p{Bidi_Control}]/gu, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 120) || 'Ring camera';
  const headline = type === 'ding' ? `Doorbell · ${name}` : `Motion · ${name}`;
  const body = 'Click to view this event';
  const args = [
    '--app-name', 'omarchy-ring',
    '--urgency', type === 'ding' ? 'normal' : 'low',
    '--glyph', '\uf030'
  ];
  try {
    const snapshot = await stat(camera.snapshotPath);
    if (snapshot.size > 0) args.push('--image', camera.snapshotPath);
  } catch {}
  // Omarchy takes every word after --exec as the click action's argv.
  args.push(headline, body, '--exec', 'omarchy-ring', 'open-event', camera.id, event.id);

  const child = spawn('omarchy-notification-send', args, {
    detached: true,
    stdio: 'ignore'
  });
  child.on('error', () => console.error('Could not start the Omarchy notification sender.'));
  child.on('exit', code => {
    if (code !== 0) console.error('Omarchy notification delivery failed.');
  });
  child.unref();
}

async function eventMessage(topic, payload) {
  const parsed = parseCameraTopic(topic, config.topicPrefix);
  if (!parsed || !/^(ding|motion)\/state$/.test(parsed.suffix)) return;

  const active = /^on$/i.test(String(payload).trim());
  const previous = eventState.get(topic) === true;
  eventState.set(topic, active);
  if (!active || previous) return;

  const camera = cameraFor(parsed.cameraId, parsed.locationId);
  const type = parsed.suffix.startsWith('ding') ? 'ding' : 'motion';
  const at = new Date().toISOString();
  const eventId = `${Date.now().toString(36)}-${type}`;
  const event = {
    id: eventId,
    cameraId: camera.id,
    cameraName: camera.name,
    type,
    at,
    snapshotPath: join(snapshotDir, `${camera.id}-${eventId}.jpg`)
  };
  const previousEvents = camera.recentEvents;
  camera.recentEvents = addRecentEvent(previousEvents, event);
  const retainedEventIds = new Set(camera.recentEvents.map(item => item.id));
  await Promise.all(previousEvents
    .filter(item => item && item.id && !retainedEventIds.has(item.id) && item.snapshotPath)
    .map(item => unlink(item.snapshotPath).catch(() => {})));
  const newestEvent = camera.recentEvents[0];
  camera.lastEvent = newestEvent;
  lastEvent = newestEvent;
  await writeState();
  captureSnapshot(camera, newestEvent);

  clearTimeout(pendingNotifications.get(camera.id));
  pendingNotifications.set(camera.id, setTimeout(() => {
    pendingNotifications.delete(camera.id);
    void sendNotification(camera, newestEvent);
  }, Number(config.notificationDelayMs || 1800)));
}

async function main() {
  await mkdir(dirname(configPath), { recursive: true, mode: 0o700 });
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await mkdir(snapshotDir, { recursive: true, mode: 0o700 });
  await loadConfig();
  await loadPreviousState();
  await writeState();

  const prefix = config.topicPrefix;
  runSubscriber('metadata', [
    `${prefix}/+/camera/+/info/state`,
    `${prefix}/+/camera/+/status`,
    `${prefix}/+/camera/+/ding/attributes`,
    `${prefix}/+/camera/+/motion/attributes`,
    `${prefix}/+/camera/+/event_select/state`,
    `${prefix}/+/camera/+/event_select/attributes`,
    'homeassistant/#'
  ], false, (topic, payload) => { void metadataMessage(topic, payload); });

  runSubscriber('events', [
    `${prefix}/+/camera/+/ding/state`,
    `${prefix}/+/camera/+/motion/state`
  ], true, (topic, payload) => { void eventMessage(topic, payload); });
}

function shutdown() {
  for (const timeout of pendingNotifications.values()) clearTimeout(timeout);
  for (const child of children) child.kill('SIGTERM');
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

main().catch(async error => {
  connected = false;
  lastError = error instanceof Error ? error.message : String(error);
  try {
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    await writeState();
  } catch {}
  console.error(lastError);
  process.exit(1);
});
