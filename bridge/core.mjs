import { URL } from 'node:url';

export function parseCameraTopic(topic, prefix = 'ring') {
  const escaped = String(prefix).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = String(topic).match(new RegExp(`^${escaped}/([^/]+)/camera/([^/]+)/(.*)$`));
  if (!match) return null;
  if (!/^[A-Za-z0-9._:-]+$/.test(match[1]) || !/^[A-Za-z0-9._:-]+$/.test(match[2])) return null;
  return { locationId: match[1], cameraId: match[2], suffix: match[3] };
}

export function cleanName(value, fallback) {
  const name = String(value || '').replace(/\s+/g, ' ').trim();
  return name || String(fallback || 'Ring camera');
}

export function parseJson(value, fallback = {}) {
  try {
    const parsed = JSON.parse(String(value || ''));
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function firstValue(object, names) {
  for (const name of names) {
    if (object[name] !== undefined && object[name] !== null && object[name] !== '')
      return object[name];
  }
  return undefined;
}

export function normalizeInfo(payload) {
  const info = typeof payload === 'string' ? parseJson(payload) : (payload || {});
  const hasWirelessHealth = Object.prototype.hasOwnProperty.call(info, 'wirelessNetwork')
    || Object.prototype.hasOwnProperty.call(info, 'wirelessSignal')
    || Object.prototype.hasOwnProperty.call(info, 'wireless_network')
    || Object.prototype.hasOwnProperty.call(info, 'wireless_signal');
  const hasWiredHealth = Object.prototype.hasOwnProperty.call(info, 'wiredNetwork')
    || Object.prototype.hasOwnProperty.call(info, 'wired_network');
  const wirelessNetwork = firstValue(info, ['wirelessNetwork', 'wireless_network']);
  const wirelessSignal = firstValue(info, ['wirelessSignal', 'wireless_signal']);
  const wiredNetwork = firstValue(info, ['wiredNetwork', 'wired_network']);
  const healthOnline = hasWirelessHealth || hasWiredHealth
    ? Boolean(wirelessNetwork !== undefined || wirelessSignal !== undefined || wiredNetwork !== undefined)
    : null;
  return {
    name: firstValue(info, ['name', 'friendlyName', 'friendly_name']),
    battery: firstValue(info, ['batteryLevel', 'battery_level', 'batteryLife']),
    firmware: firstValue(info, ['firmwareStatus', 'firmware_status']),
    signal: wirelessSignal,
    streamUrl: firstValue(info, ['stream_Source', 'streamSource', 'stream_source']),
    healthOnline
  };
}

export function normalizeEventTimestamp(payload, type) {
  const attributes = typeof payload === 'string' ? parseJson(payload, null) : payload;
  if (!attributes || typeof attributes !== 'object') return '';

  const names = type === 'ding'
    ? ['lastDingTime', 'last_ding_time', 'lastDing', 'last_ding']
    : (type === 'motion'
      ? ['lastMotionTime', 'last_motion_time', 'lastMotion', 'last_motion']
      : []);

  for (const name of names) {
    const value = attributes[name];
    if (value === undefined || value === null || value === '' || value === 'none') continue;
    const numeric = typeof value === 'number' || /^\d+(?:\.\d+)?$/.test(String(value))
      ? Number(value) : null;
    const milliseconds = numeric !== null
      ? (Math.abs(numeric) < 1e12 ? numeric * 1000 : numeric)
      : Date.parse(String(value));
    if (Number.isFinite(milliseconds) && milliseconds > 0)
      return new Date(milliseconds).toISOString();
  }
  return '';
}

export function normalizeEventSelection(payload) {
  const attributes = typeof payload === 'string' ? parseJson(payload, null) : payload;
  if (!attributes || typeof attributes !== 'object')
    return { eventId: '', status: 'unavailable' };

  const eventId = String(attributes.eventId || '');
  const recordingUrl = String(attributes.recordingUrl || '');
  const pending = /Transcoding in Progress/i.test(recordingUrl);
  const unavailable = eventId === '' || eventId === '0'
    || recordingUrl === '' || /Recording Not Found/i.test(recordingUrl);
  return {
    eventId,
    status: pending ? 'pending' : (unavailable ? 'unavailable' : 'ready')
  };
}

export function resolveCameraOnline(healthOnline, integrationOnline) {
  if (integrationOnline === false) return false;
  if (healthOnline === true || healthOnline === false) return healthOnline;
  if (integrationOnline === true) return true;
  return null;
}

export function buildStreamUrl(cameraId, suppliedUrl, config = {}) {
  const requestedHost = String(config.rtspHost || '').trim();
  if (requestedHost === '127.0.0.1:8554' && config.rtspPassword)
    suppliedUrl = '';
  let url;

  try {
    url = new URL(String(suppliedUrl || ''));
    if (url.protocol !== 'rtsp:' && url.protocol !== 'rtsps:') throw new Error('Invalid stream protocol');
  } catch {
    const host = requestedHost || '127.0.0.1:8554';
    url = new URL(`${host.includes('://') ? host : `rtsp://${host}`}/${cameraId}_live`);
  }

  if (requestedHost) {
    const replacement = new URL(requestedHost.includes('://') ? requestedHost : `rtsp://${requestedHost}`);
    // Never forward credentials from cached state or MQTT to a different endpoint.
    url.username = '';
    url.password = '';
    url.protocol = replacement.protocol || 'rtsp:';
    url.hostname = replacement.hostname;
    url.port = replacement.port;
  }

  if (config.rtspUsername) url.username = String(config.rtspUsername);
  if (config.rtspPassword) url.password = String(config.rtspPassword);
  return url.toString();
}

export function buildEventStreamUrl(cameraId, liveUrl, config = {}) {
  const url = new URL(buildStreamUrl(cameraId, liveUrl, config));
  url.pathname = url.pathname.replace(/_live$/, '_event');
  if (!url.pathname.endsWith('_event')) url.pathname = `/${cameraId}_event`;
  return url.toString();
}

export function addRecentEvent(events, event, perTypeLimit = 5) {
  const source = Array.isArray(events) ? events : [];
  const prefix = event.type === 'ding' ? 'Ding' : 'Motion';
  const next = [{ ...event, selector: `${prefix} 1` }];

  for (const existing of source) {
    if (!existing || existing.type !== event.type) {
      next.push(existing);
      continue;
    }
    const match = String(existing.selector || '').match(/^(?:Ding|Motion) (\d+)$/);
    const position = match ? Number(match[1]) + 1 : 2;
    if (position <= perTypeLimit)
      next.push({ ...existing, selector: `${prefix} ${position}` });
  }

  return next
    .filter(Boolean)
    .sort((a, b) => Date.parse(b.at || 0) - Date.parse(a.at || 0))
    .slice(0, perTypeLimit * 2);
}

export function addHistoricalEvent(events, event, duplicateWindowMs = 5000) {
  const source = Array.isArray(events) ? events : [];
  const eventTime = Date.parse(event?.at || '');
  if (!event || !event.type || !Number.isFinite(eventTime)) return source;

  const latestSameType = source
    .filter(existing => existing?.type === event.type && Number.isFinite(Date.parse(existing.at || '')))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  if (latestSameType && Date.parse(latestSameType.at) >= eventTime - duplicateWindowMs)
    return source;

  return addRecentEvent(source, event);
}

export function discoveryCamera(payload, prefix = 'ring') {
  const data = typeof payload === 'string' ? parseJson(payload, null) : payload;
  if (!data) return null;

  const topic = data.state_topic || data.stateTopic || data.availability_topic || '';
  const parsed = parseCameraTopic(topic, prefix);
  if (!parsed) return null;

  const device = data.device && typeof data.device === 'object' ? data.device : {};
  return {
    cameraId: parsed.cameraId,
    name: cleanName(device.name || data.name, parsed.cameraId),
    locationId: parsed.locationId
  };
}

export function publicCamera(camera) {
  return {
    id: camera.id,
    locationId: camera.locationId || '',
    name: cleanName(camera.name, camera.id),
    online: camera.online === true ? true : (camera.online === false ? false : null),
    statusUpdatedAt: camera.statusUpdatedAt || '',
    battery: camera.battery ?? null,
    firmware: camera.firmware || '',
    signal: camera.signal ?? null,
    streamUrl: camera.streamUrl || '',
    eventStreamUrl: camera.eventStreamUrl || '',
    snapshotPath: camera.snapshotPath || '',
    snapshotUpdatedAt: camera.snapshotUpdatedAt || '',
    lastEvent: camera.lastEvent || null,
    recentEvents: Array.isArray(camera.recentEvents) ? camera.recentEvents : [],
    eventSelection: camera.eventSelection && typeof camera.eventSelection === 'object'
      ? {
          selector: camera.eventSelection.selector || '',
          eventId: camera.eventSelection.eventId || '',
          status: camera.eventSelection.status || 'idle',
          revision: Number(camera.eventSelection.revision || 0),
          updatedAt: camera.eventSelection.updatedAt || ''
        }
      : { selector: '', eventId: '', status: 'idle', revision: 0, updatedAt: '' }
  };
}
