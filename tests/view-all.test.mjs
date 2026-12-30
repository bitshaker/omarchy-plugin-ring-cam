import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const executeFile = promisify(execFile);
const commandPath = fileURLToPath(new URL('../bin/omarchy-ring', import.meta.url));

async function waitForFile(path, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { return await readFile(path, 'utf8'); }
    catch { await new Promise(resolve => setTimeout(resolve, 20)); }
  }
  throw new Error(`Timed out waiting for ${path}`);
}

async function runViewAll(cameras) {
  const root = await mkdtemp(join(tmpdir(), 'omarchy-ring-view-all-'));
  const fakeBin = join(root, 'bin');
  const stateDir = join(root, 'state', 'omarchy-ring');
  const viewLog = join(root, 'view.log');
  await Promise.all([mkdir(fakeBin), mkdir(stateDir, { recursive: true })]);

  await writeFile(join(stateDir, 'state.json'), JSON.stringify({ cameras }));
  const fakeMpv = join(fakeBin, 'mpv');
  await writeFile(fakeMpv, `#!/bin/bash
{
  printf '%s\\n' "$@"
  echo '--private-input--'
  cat <&3
  cat <&4
} >"$VIEW_LOG.tmp"
mv "$VIEW_LOG.tmp" "$VIEW_LOG"
`);
  await chmod(fakeMpv, 0o755);
  const fakeFfprobe = join(fakeBin, 'ffprobe');
  await writeFile(fakeFfprobe, `#!/bin/bash
[[ "$*" == *"rtsp://"* ]] && exit 2
url=$(cat)
if [[ "|$RESPONSIVE_URLS|" == *"|$url|"* ]]; then
  printf 'video\n'
  exit 0
fi
exit 1
`);
  await chmod(fakeFfprobe, 0o755);

  await executeFile(commandPath, ['view-all'], {
    env: {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH}`,
      XDG_STATE_HOME: join(root, 'state'),
      VIEW_LOG: viewLog,
      OMARCHY_RING_PROBE_TIMEOUT_SECONDS: '2',
      OMARCHY_RING_PROBE_HANDOFF_SECONDS: '0',
      RESPONSIVE_URLS: cameras
        .filter(camera => camera.probeResponsive !== false)
        .map(camera => camera.streamUrl)
        .join('|')
    }
  });

  return waitForFile(viewLog);
}

test('view-all opens one vertical grid without offline cameras', async () => {
  const args = await runViewAll([
      { id: 'front', name: 'Front', online: true, streamUrl: 'rtsp://camera/front' },
      { id: 'garage', name: 'Garage', online: false, streamUrl: 'rtsp://camera/garage' },
      { id: 'back', name: 'Back', online: true, streamUrl: 'rtsp://camera/back' }
  ]);

  const argv = args.split('--private-input--')[0];
  assert.doesNotMatch(argv, /rtsp:\/\//);
  assert.match(argv, /--playlist=\/dev\/fd\/3/);
  assert.match(args, /--force-window=immediate/);
  assert.match(args, /--osd-align-x=center/);
  assert.match(args, /--osd-align-y=center/);
  assert.match(args, /--osd-msg1=\$\{!time-pos:Loading camera streams…\}/);
  assert.match(args, /--title=Ring · All cameras/);
  assert.match(args, /--lavfi-complex=.*xstack=inputs=2:layout=0_0\|0_360.*\[vo\]/);
  assert.match(args, /rtsp:\/\/camera\/front/);
  assert.match(args, /rtsp:\/\/camera\/back/);
  assert.doesNotMatch(args, /rtsp:\/\/camera\/garage/);
});

test('view-all centers the incomplete row in a five-camera 2x3 grid', async () => {
  const args = await runViewAll(Array.from({ length: 5 }, (_, index) => ({
    id: `camera-${index + 1}`,
    name: `Camera ${index + 1}`,
    online: true,
    streamUrl: `rtsp://camera/${index + 1}`
  })));

  assert.match(args,
    /xstack=inputs=5:layout=0_0\|640_0\|0_360\|640_360\|320_720:fill=black\[vo\]/);
});

test('view-all skips a camera that reports online but has no responsive stream', async () => {
  const args = await runViewAll([
    {
      id: 'bird',
      name: 'Bird!!!',
      online: true,
      streamUrl: 'rtsp://camera/bird',
      probeResponsive: false
    },
    {
      id: 'front',
      name: 'Front Door',
      online: true,
      streamUrl: 'rtsp://camera/front'
    }
  ]);

  assert.match(args, /--title=Ring · Front Door/);
  assert.match(args, /rtsp:\/\/camera\/front/);
  assert.doesNotMatch(args, /rtsp:\/\/camera\/bird/);
  assert.doesNotMatch(args, /--lavfi-complex/);
});
