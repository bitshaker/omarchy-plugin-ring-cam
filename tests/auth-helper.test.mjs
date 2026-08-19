import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";

import { interactive, status } from "../bridge/auth-helper.mjs";
import { RingRestClient } from "./fixtures/fake-ring-client.mjs";

function messageChannel() {
  const queued = [];
  const waiting = [];
  return {
    emit(message) {
      const resolve = waiting.shift();
      if (resolve) resolve(message);
      else queued.push(message);
    },
    next() {
      return queued.length
        ? Promise.resolve(queued.shift())
        : new Promise(resolve => waiting.push(resolve));
    },
  };
}

test("status reports whether a refresh token exists", async () => {
  const ringDirectory = await mkdtemp(join(tmpdir(), "omarchy-ring-auth-status-"));
  const messages = [];

  await status({
    stateFile: join(ringDirectory, "ring-state.json"),
    emitMessage: message => messages.push(message),
  });

  assert.deepEqual(messages, [{ type: "status", authenticated: false }]);
});

test("interactive 2FA writes only the refresh token and keeps retry errors visible", async () => {
  const ringDirectory = await mkdtemp(join(tmpdir(), "omarchy-ring-auth-flow-"));
  const statePath = join(ringDirectory, "ring-state.json");
  const input = new PassThrough();
  const messages = messageChannel();
  const transcript = [];
  const emitMessage = message => {
    transcript.push(message);
    messages.emit(message);
  };

  const runPromise = interactive({
    stateFile: statePath,
    inputStream: input,
    RingRestClientClass: RingRestClient,
    startService: async () => {},
    emitMessage,
  });

  assert.equal((await messages.next()).type, "ready");
  input.write(`${JSON.stringify({
    action: "account",
    email: "person@example.com",
    password: "not-saved-password",
  })}\n`);
  assert.equal((await messages.next()).type, "checking");
  assert.equal((await messages.next()).type, "needs2fa");

  input.write(`${JSON.stringify({ action: "code", code: "111111" })}\n`);
  assert.equal((await messages.next()).type, "checking");
  const retry = await messages.next();
  assert.equal(retry.type, "error");
  assert.match(retry.message, /not accepted/i);

  input.write(`${JSON.stringify({ action: "code", code: "654321" })}\n`);
  assert.equal((await messages.next()).type, "checking");
  assert.equal((await messages.next()).type, "success");
  await runPromise;

  const rawState = await readFile(statePath, "utf8");
  const state = JSON.parse(rawState);
  assert.equal(state.ring_token, "test-refresh-token");
  assert.equal(rawState.includes("not-saved-password"), false);
  assert.equal(rawState.includes("654321"), false);
  assert.equal(JSON.stringify(transcript).includes("not-saved-password"), false);
  assert.equal(JSON.stringify(transcript).includes("654321"), false);
  assert.equal((await stat(statePath)).mode & 0o777, 0o600);
});
