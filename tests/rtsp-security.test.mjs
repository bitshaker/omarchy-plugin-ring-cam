import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { buildStreamUrl } from '../bridge/core.mjs';

const execute = promisify(execFile);
const script = new URL('../scripts/rtsp-security.mjs', import.meta.url).pathname;

async function fixture(t, bridge = {}, upstream = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ring-rtsp-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ring = join(root, 'ring');
  await mkdir(ring);
  const config = join(root, 'config.json');
  const ringConfig = join(ring, 'config.json');
  await writeFile(config, JSON.stringify(bridge));
  await writeFile(ringConfig, JSON.stringify(upstream));
  const file = join(root, 'rtsp.json');
  const setup = () => execute(process.execPath, [script, root, ring]);
  const read = async () => JSON.parse(await readFile(file, 'utf8'));
  return { config, ringConfig, file, setup, read };
}

test('local RTSP credentials are private, unique, and stable across updates', async t => {
  const a = await fixture(t);
  const b = await fixture(t);
  await a.setup();
  const saved = await a.read();
  assert.match(saved.password, /^[0-9a-f]{64}$/);
  assert.equal((await stat(a.file)).mode & 0o777, 0o600);
  await a.setup();
  assert.deepEqual(await a.read(), saved);
  await b.setup();
  assert.notEqual((await b.read()).password, saved.password);
  assert.equal(await readFile(a.ringConfig, 'utf8'), '{}');
  assert.equal(await readFile(a.config, 'utf8'), '{}');
});

test('external stream settings stay separate and configured local credentials survive', async t => {
  const remote = { rtspHost: 'other.invalid:8554', rtspUsername: 'external', rtspPassword: 'remote' };
  const local = { livestream_user: 'viewer', livestream_pass: 'fixture' };
  const data = await fixture(t, remote, local);
  await data.setup();
  assert.deepEqual(await data.read(), { username: 'viewer', password: 'fixture' });
  assert.equal(await readFile(data.config, 'utf8'), JSON.stringify(remote));
  assert.equal(await readFile(data.ringConfig, 'utf8'), JSON.stringify(local));
});

test('incomplete or conflicting RTSP credentials stop setup without replacing saved values', async t => {
  const data = await fixture(t, { rtspUsername: 'viewer', rtspPassword: 'fixture' });
  await data.setup();
  const saved = await data.read();
  for (const livestream_pass of ['', 'different']) {
    await writeFile(data.ringConfig, JSON.stringify({ livestream_user: 'viewer', livestream_pass }));
    await assert.rejects(data.setup(), { stderr: /Incomplete or conflicting/ });
    assert.deepEqual(await data.read(), saved);
  }
  await writeFile(data.file, '{}');
  await assert.rejects(data.setup(), { stderr: /Invalid saved/ });
  assert.equal(await readFile(data.file, 'utf8'), '{}');
});

test('a cached or advertised URL cannot redirect local reader credentials', () => {
  const cfg = { rtspHost: '127.0.0.1:8554', rtspUsername: 'viewer', rtspPassword: 'fixture' };
  for (const supplied of ['https://other.invalid/file', 'rtsp://other.invalid:1234/unrelated?x=1'])
    assert.equal(buildStreamUrl('cam', supplied, cfg), 'rtsp://viewer:fixture@127.0.0.1:8554/cam_live');
  assert.equal(buildStreamUrl('cam', 'rtsp://user:secret@localhost:8554/cam_live',
    { rtspHost: 'other.invalid:8554' }), 'rtsp://other.invalid:8554/cam_live');
});

test('the runtime lock contains only integrity-checked registry packages and the reviewed WebRTC override', async () => {
  const read = async name => JSON.parse(await readFile(new URL('../runtime/node/' + name, import.meta.url)));
  const manifest = await read('package.json');
  const { packages } = await read('package-lock.json');
  assert.deepEqual(packages[''].dependencies, manifest.dependencies);
  assert.equal(packages['node_modules/werift'].version, manifest.overrides['@tsightler/ring-client-api'].werift);
  for (const [path, pkg] of Object.entries(packages)) {
    if (!path) continue;
    assert.match(pkg.resolved, /^https:\/\/registry\.npmjs\.org\//);
    assert.match(pkg.integrity, /^sha512-/);
    assert.doesNotMatch(path, /\/node_modules\/ip$|^node_modules\/ip$/);
  }
});
