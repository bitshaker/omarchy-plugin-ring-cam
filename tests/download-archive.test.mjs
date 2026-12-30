import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const execute = promisify(execFile);
const script = name => new URL("../scripts/" + name, import.meta.url).pathname;

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "ring-download-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { HOME: root, PATH: root + ":" + process.env.PATH };
  await writeFile(join(root, "curl"), `#!/bin/bash
printf '%s\\n' "$@" > "$HOME/args"
head -c "$BYTES" /dev/zero
exit "$STATUS"
`, { mode: 0o755 });
  const output = join(root, "archive");
  const args = async () => (await readFile(join(root, "args"), "utf8")).trim().split("\n");
  const download = (bytes, status = 0) => execute("bash", [
    script("download-archive.sh"), "https://example.invalid/archive", output, "32",
  ], { env: { ...env, BYTES: String(bytes), STATUS: String(status) } });
  return { root, env, output, args, download };
}

test("archive downloads enforce HTTPS and a whole-transfer deadline and accept the exact limit", async t => {
  const { output, args, download } = await fixture(t);
  await download(32);
  assert.equal((await stat(output)).size, 32);
  const flags = await args();
  assert.equal(flags[0], "-q");
  for (const [flag, value] of [["--proto", "=https"], ["--proto-redir", "=https"],
    ["--max-time", "300"], ["--connect-timeout", "20"], ["--max-filesize", "32"]])
    assert.equal(flags[flags.indexOf(flag) + 1], value);
});

test("archive staging stays bounded even when the sender ignores the size limit", async t => {
  const { output, download } = await fixture(t);
  await assert.rejects(download(33), { stderr: /exceeds the download limit/ });
  await assert.rejects(download(1024 * 1024));
  assert.equal((await stat(output)).size, 33);
  await assert.rejects(download(10, 28), { code: 28 });
});

test("a timed out Go download leaves no partial cache entry or build directory", async t => {
  const { root, env, args } = await fixture(t);
  const cache = join(root, "cache");
  await assert.rejects(execute("bash", [
    script("build-streamer.sh"), join(root, "ring"), "unused", cache,
  ], { env: { ...env, BYTES: "32", STATUS: "28" } }), { code: 28 });
  const flags = await args();
  assert.equal(flags[flags.indexOf("--max-filesize") + 1], String(96 * 1024 * 1024));
  assert.deepEqual(await readdir(cache), []);
  assert.deepEqual((await readdir(root)).filter(file => file.startsWith(".streamer.")), []);
});
