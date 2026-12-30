import assert from "node:assert/strict";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";

import { hasUsableRefreshToken, interactive, status } from "../bridge/auth-helper.mjs";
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

function wrapToken(payload) {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
}

test("a wrapped token is only usable when it carries the credential", () => {
  // What Ring hands back when a sign-in did not actually produce a token:
  // ring-client-api still wraps a value, but `rt` is dropped by JSON.stringify.
  assert.equal(hasUsableRefreshToken(wrapToken({ hid: "1906d565-8c10-5723-8429-4422d001bbe0" })), false);
  assert.equal(hasUsableRefreshToken(wrapToken({ hid: "abc", rt: "" })), false);
  assert.equal(hasUsableRefreshToken(wrapToken({ hid: "abc", rt: "a-real-token" })), true);
  assert.equal(hasUsableRefreshToken(""), false);
  assert.equal(hasUsableRefreshToken("  "), false);
  assert.equal(hasUsableRefreshToken(wrapToken({ rt: "  " })), false);
  assert.equal(hasUsableRefreshToken(undefined), false);
  // An unwrapped token stays usable, matching ring-client-api's own fallback.
  assert.equal(hasUsableRefreshToken("test-refresh-token"), true);
});

test("status does not report a token without a credential as authenticated", async () => {
  const ringDirectory = await mkdtemp(join(tmpdir(), "omarchy-ring-auth-empty-"));
  const statePath = join(ringDirectory, "ring-state.json");
  const messages = [];

  await writeFile(statePath, JSON.stringify({
    systemId: "test-system-id",
    ring_token: wrapToken({ hid: "1906d565-8c10-5723-8429-4422d001bbe0" }),
  }));

  await status({ stateFile: statePath, emitMessage: message => messages.push(message) });

  assert.deepEqual(messages, [{ type: "status", authenticated: false }],
    "a panel that trusts this would show a signed-in state that can never connect");
});

test("interactive refuses to save a token that carries no credential", async () => {
  class EmptyTokenRingRestClient extends RingRestClient {
    async getAuth(code) {
      if (code !== "654321") throw new Error("The verification code was not accepted.");
      // ring-client-api always returns a wrapped value, even when the
      // upstream response contained no refresh token at all.
      return { refresh_token: wrapToken({ hid: "1906d565-8c10-5723-8429-4422d001bbe0" }) };
    }
  }

  const ringDirectory = await mkdtemp(join(tmpdir(), "omarchy-ring-auth-reject-"));
  const statePath = join(ringDirectory, "ring-state.json");
  const input = new PassThrough();
  const messages = messageChannel();

  const runPromise = interactive({
    stateFile: statePath,
    inputStream: input,
    RingRestClientClass: EmptyTokenRingRestClient,
    startService: async () => { throw new Error("the service must not be started for a dead token"); },
    emitMessage: message => messages.emit(message),
  });

  assert.equal((await messages.next()).type, "ready");
  input.write(`${JSON.stringify({ action: "account", email: "person@example.com", password: "pw" })}\n`);
  assert.equal((await messages.next()).type, "checking");
  assert.equal((await messages.next()).type, "needs2fa");

  input.write(`${JSON.stringify({ action: "code", code: "654321" })}\n`);
  assert.equal((await messages.next()).type, "checking");
  const result = await messages.next();
  assert.equal(result.type, "error", "an unusable token must not be reported as success");
  assert.match(result.message, /usable authentication token/i);

  input.end();
  await runPromise;

  await assert.rejects(readFile(statePath, "utf8"), /ENOENT/,
    "a token with no credential must not be persisted");
});
