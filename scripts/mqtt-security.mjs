// Prepare only the plugin-owned broker, keeping secrets out of process arguments.
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [configDir, stateDir, ringConfigPath, brokerTemplate] = process.argv.slice(2);
if (!brokerTemplate) throw new Error('Missing MQTT setup paths');
const privateDir = join(configDir, 'mqtt-client');
const brokerDir = join(stateDir, 'mosquitto');
for (const dir of [privateDir, brokerDir]) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function privateWrite(path, content) {
  const temporary = path + '.' + randomBytes(8).toString('hex') + '.tmp';
  try {
    writeFileSync(temporary, content, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function topic(value, fallback) {
  const result = value ?? fallback;
  // No wildcards, whitespace or line breaks may enter the generated ACL.
  if (typeof result !== 'string' || !/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(result))
    throw new Error('Invalid local MQTT topic prefix or status topic');
  return result;
}

const bridge = readJson(join(configDir, 'config.json'));
const ring = readJson(ringConfigPath);
const ringUrl = new URL(ring.mqtt_url);
const localRing = ringUrl.protocol === 'mqtt:' &&
  ['127.0.0.1', 'localhost'].includes(ringUrl.hostname) && (ringUrl.port || '1883') === '1883';
const localBridge = ['127.0.0.1', 'localhost'].includes(bridge.mqttHost || '127.0.0.1') &&
  Number(bridge.mqttPort || 1883) === 1883;
const bridgeTopic = topic(localBridge ? bridge.topicPrefix : undefined, 'ring');
const ringTopic = topic(localRing ? ring.ring_topic : undefined, 'ring');
const hassTopic = topic(localRing ? ring.hass_topic : undefined, 'homeassistant/status');

// Keep distinct credentials stable across updates; never silently accept a malformed file.
if (localRing && /(?:^|,)\s*--?(?:username|password)(?:=|,|$)/i.test(ring.mqtt_options || ''))
  throw new Error('Remove MQTT username/password overrides before using the managed broker');

const credentialsPath = join(privateDir, 'credentials.json');
const users = ['ring-source', 'ring-observer', 'ring-selection'];
let credentials;
try {
  credentials = readJson(credentialsPath);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  credentials = Object.fromEntries(users.map(user => [user, randomBytes(32).toString('hex')]));
  privateWrite(credentialsPath, JSON.stringify(credentials) + '\n');
}
if (!users.every(user => typeof credentials[user] === 'string' && /^[0-9a-f]{64}$/.test(credentials[user])) ||
    new Set(users.map(user => credentials[user])).size !== users.length)
  throw new Error('Invalid managed MQTT credentials');
chmodSync(credentialsPath, 0o600);

const passwordPath = join(brokerDir, 'passwords');
const stage = passwordPath + '.' + randomBytes(8).toString('hex') + '.tmp';
try {
  writeFileSync(stage, users.map(user => user + ':' + credentials[user]).join('\n') + '\n',
    { mode: 0o600, flag: 'wx' });
  // -U converts the private file in place to Mosquitto's supported password hashes.
  const hash = spawnSync('mosquitto_passwd', ['-U', stage], { stdio: 'ignore' });
  if (hash.status !== 0) throw new Error('Unable to hash managed MQTT passwords');
  chmodSync(stage, 0o600);
  renameSync(stage, passwordPath);
} finally {
  rmSync(stage, { force: true });
}

const camera = bridgeTopic + '/+/camera/+';
const observerTopics = ['info/state', 'status', 'ding/attributes', 'motion/attributes',
  'event_select/state', 'event_select/attributes', 'ding/state', 'motion/state', 'snapshot/image'];
const acl = [
  'user ring-source',
  'topic readwrite ' + ringTopic + '/#',
  'topic write homeassistant/+/+/+/config',
  ...new Set([hassTopic, 'hass/status', 'hassio/status'].map(t => 'topic read ' + t)),
  '',
  'user ring-observer',
  ...observerTopics.map(suffix => 'topic read ' + camera + '/' + suffix),
  'topic read homeassistant/+/+/+/config',
  '',
  'user ring-selection',
  'topic write ' + camera + '/event_select/command',
  ''
].join('\n');
privateWrite(join(brokerDir, 'acl'), acl);
for (const [client, user] of [['mosquitto_sub', 'ring-observer'], ['mosquitto_pub', 'ring-selection']]) {
  privateWrite(join(privateDir, client), '-u ' + user + '\n-P ' + credentials[user] + '\n');
}

// The pinned upstream client masks the password when logging its MQTT URL.
// Other broker URLs are intentionally left untouched.
if (localRing) {
  ringUrl.hostname = '127.0.0.1';
  ringUrl.username = 'ring-source';
  ringUrl.password = credentials['ring-source'];
  ring.mqtt_url = ringUrl.href;
  privateWrite(ringConfigPath, JSON.stringify(ring, null, 2) + '\n');
}

// Replace the legacy anonymous broker configuration on upgrade.
privateWrite(join(configDir, 'mosquitto.conf'), readFileSync(brokerTemplate));
