import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const panelPath = new URL("../Panel.qml", import.meta.url);

test("password visibility defaults to hidden and has a Show/Hide control", async () => {
  const panel = await readFile(panelPath, "utf8");

  assert.match(panel, /property bool passwordVisible: false/);
  assert.match(panel, /password: !root\.passwordVisible/);
  assert.match(panel, /label: root\.passwordVisible \? "Hide" : "Show"/);
  assert.match(panel, /onTriggered: root\.passwordVisible = !root\.passwordVisible/);
});

test("authentication transitions reset password visibility", async () => {
  const panel = await readFile(panelPath, "utf8");

  for (const functionName of [
    "beginAuthentication",
    "cancelAuthentication",
    "submitAccount",
    "submitCode",
  ]) {
    assert.match(
      panel,
      new RegExp(`function ${functionName}\\(\\) \\{[\\s\\S]*?passwordVisible = false`),
      `${functionName} must reset password visibility`,
    );
  }
});

test("authentication helper remains stdin-only", async () => {
  const panel = await readFile(panelPath, "utf8");

  assert.match(panel, /stdinEnabled: true/);
  assert.match(panel, /authProcess\.write\(message \+ "\\n"\)/);
  assert.doesNotMatch(panel, /command:\s*\[[^\]]*(?:passwordField|pendingAuthMessage)/);
});
