import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const panel = await readFile(new URL("../Panel.qml", import.meta.url), "utf8");

// Exercise the panel's own JS bindings, including multi-line intervals, without
// requiring Quickshell or starting a real auth helper on the CI runner.
function block(type, marker) {
  const blocks = panel.matchAll(new RegExp(`^  ${type} \\{[\\s\\S]*?^  \\}`, "gm"));
  const matches = Array.from(blocks, match => match[0]).filter(body => body.includes(marker));
  assert.equal(matches.length, 1, marker);
  return matches[0];
}

function binding(body, name, context) {
  const match = body.match(new RegExp(`^    ${name}: (.+(?:\\n      .+)*)`, "m"));
  assert.ok(match, name);
  return runInNewContext(`(${match[1]})`, context);
}

function method(name) {
  const match = panel.match(new RegExp(`^  function ${name}\\([^)]*\\) \\{[\\s\\S]*?^  \\}`, "m"));
  assert.ok(match, name);
  return match[0];
}

const state = block("Timer", "onTriggered: root.reloadState()");
const auth = block("Timer", "id: authStatusTimer");
const idle = {
  opened: false, backendInstalled: true, authKnown: true,
  authenticated: true, authStage: "idle", authBusy: false,
};

test("state fallback slows only while closed and still runs at startup", () => {
  assert.equal(binding(state, "repeat"), true);
  assert.equal(binding(state, "triggeredOnStart"), true);
  for (const opened of [false, true]) {
    const root = { ...idle, opened };
    assert.equal(binding(state, "running", { root }), true);
    assert.equal(binding(state, "interval", { root }), opened ? 2500 : 10000);
  }
});

test("auth stays responsive until closed, signed in and idle", () => {
  assert.equal(binding(auth, "repeat"), true);
  assert.equal(binding(auth, "triggeredOnStart"), true);
  assert.match(auth, /onTriggered: root\.checkAuthentication\(\)/);
  for (const [changes, ms] of [
    [{}, 60000], [{ opened: true }, 10000], [{ authenticated: false }, 10000],
    [{ authKnown: false }, 10000], [{ authBusy: true }, 10000],
    [{ authStage: "account" }, 10000], [{ authStage: "code" }, 10000],
  ]) {
    const root = { ...idle, ...changes };
    assert.equal(binding(auth, "running", { root }), true);
    assert.equal(binding(auth, "interval", { root }), ms, JSON.stringify(changes));
    root.backendInstalled = false;
    assert.equal(binding(auth, "running", { root }), false);
  }
});

test("notification and sign-in opens refresh immediately without overlapping status processes", () => {
  const calls = [];
  let starts = 0;
  const context = {
    ...idle,
    controller: { show() {} },
    Qt: { callLater: callback => callback() },
    selectedCamera: { id: "porch" },
    cameraById: id => id === "porch" ? { id } : null,
    stopPlayback: () => calls.push("stop"),
    selectCamera: () => assert.fail("opening a recording should not start live video"),
    openEventById: id => calls.push(id),
    beginAuthentication: () => calls.push("sign-in"),
    stateFile: { reload: () => calls.push("refresh") },
    authStatusProcess: {
      get running() { return starts > 0; },
      set running(value) { if (value) starts++; },
    },
  };
  context.root = context;
  const source = ["reloadState", "checkAuthentication", "open"].map(method).join("\n");
  const open = runInNewContext(`${source}\nopen`, context);
  open(JSON.stringify({ cameraId: "porch", eventId: "ding-1" }));
  assert.equal(starts, 1);
  assert.equal(context.selectedCameraId, "porch");
  assert.deepEqual(calls, ["stop", "refresh", "ding-1"]);
  open(JSON.stringify({ cameraId: "unknown", eventId: "ding-1" }));
  assert.deepEqual(calls, ["stop", "refresh", "ding-1"]);
  open(JSON.stringify({ authenticate: true }));
  assert.deepEqual(calls.slice(-2), ["refresh", "sign-in"]);
  assert.equal(starts, 1);
  assert.match(method("applyInstallMarker"), /reloadState\(\)\s+checkAuthentication\(\)/);
  assert.match(method("handleAuthMessage"), /message.type === "success"[\s\S]*?reloadState\(\)/);
});

test("closed panel still watches state changes independently of the fallback", () => {
  const file = block("FileView", "id: stateFile");
  assert.equal(binding(file, "watchChanges"), true);
  assert.match(file, /path: root\.statePath\s/);
  assert.match(file, /onFileChanged: reload\(\)\s/);
  assert.match(file, /onLoaded: root\.applyState\(text\(\)\)\s/);
});

test("the bar dot expires relative to the event timestamp, even after a reload", () => {
  assert.match(panel, /readonly property bool hasRecentEvent: eventBadgeTimer\.running/);
  assert.equal(binding(block("Timer", "id: eventBadgeTimer"), "repeat"), false);

  const eventBadgeTimer = {
    restart() { this.running = true; },
    stop() { this.running = false; },
  };
  let now = Date.parse("2026-12-20T20:00:00Z");
  const context = {
    opened: false, cameras: [], selectedCameraId: "", revision: 0,
    cameraById: () => null, eventBadgeTimer, Date: { now: () => now, parse: Date.parse },
  };
  const apply = runInNewContext(`${method("updateEventBadge")}\n${method("applyState")}\napplyState`, context);
  const event = { at: new Date(now).toISOString() };
  const load = lastEvent => apply(JSON.stringify({ lastEvent, cameras: [] }));
  load(event);
  assert.equal(eventBadgeTimer.running, true);
  assert.equal(eventBadgeTimer.interval, 60000);
  now += 57400;
  load(event);
  assert.equal(eventBadgeTimer.interval, 2600, "a reread must not renew the badge");
  load({ at: new Date(now).toISOString() });
  assert.equal(eventBadgeTimer.interval, 60000);
  now += 2600;
  for (const invalid of [null, { at: "bad" }, { at: new Date(now + 1).toISOString() }, event]) {
    load({ at: new Date(now).toISOString() });
    load(invalid);
    assert.equal(eventBadgeTimer.running, false);
  }
  assert.equal(context.parseError, "");
});
