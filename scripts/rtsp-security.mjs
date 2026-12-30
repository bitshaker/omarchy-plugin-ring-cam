// Keep the local stream password out of Ring's config, discovery topics and argv.
import { randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [configDir, ringDir] = process.argv.slice(2);
const path = join(configDir, 'rtsp.json');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const bridge = read(join(configDir, 'config.json'));
const ring = read(join(ringDir, 'config.json'));
const local = /^(?:rtsp:\/\/)?(?:localhost|127\.0\.0\.1):8554\/?$/i.test(bridge.rtspHost || '127.0.0.1:8554');
const candidates = [[ring.livestream_user, ring.livestream_pass]];
if (local) candidates.push([bridge.rtspUsername, bridge.rtspPassword]);
let saved;
try {
  saved = read(path);
  if (!saved?.username || !saved?.password) throw new Error('Invalid saved RTSP credentials');
  candidates.push([saved.username, saved.password]);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
let credentials;
for (const [username, password] of candidates) {
  if (!username && !password) continue;
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password ||
      /[:\r\n\0]/.test(username) || /[\r\n\0]/.test(password) ||
      (credentials && (credentials.username !== username || credentials.password !== password))) {
    throw new Error('Incomplete or conflicting local RTSP credentials. Check the private Ring configuration.');
  }
  credentials = { username, password };
}
credentials ??= { username: 'ring-viewer', password: randomBytes(32).toString('hex') };
if (!saved) writeFileSync(path, JSON.stringify(credentials) + '\n', { flag: 'wx', mode: 0o600 });
chmodSync(path, 0o600);
