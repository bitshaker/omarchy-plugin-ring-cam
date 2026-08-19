import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const panelPath = new URL("../Panel.qml", import.meta.url);

test("selecting a camera starts its live video inside the panel", async () => {
  const panel = await readFile(panelPath, "utf8");

  assert.match(panel, /import QtMultimedia/);
  assert.match(panel, /Video \{\s*id: liveVideo/);
  assert.match(panel, /liveVideo\.source = String\(selectedCamera\.streamUrl \|\| ""\)/);
  assert.match(panel, /liveVideo\.play\(\)/);
  assert.match(panel, /function selectCamera\(id\) \{[\s\S]*?root\.openSelectedLive\(\)/);
  assert.match(panel, /root\.liveActive \? "● LIVE" : "STATUS UNKNOWN"/);
  assert.doesNotMatch(panel, /"Open live"|"Stop live"/);
});

test("closing the panel stops hidden live or event playback", async () => {
  const panel = await readFile(panelPath, "utf8");

  assert.match(panel, /function close\(\) \{\s*stopPlayback\(\)/);
  assert.match(panel, /onOpenedChanged: \{\s*if \(!opened && !embiggenPending\) stopPlayback\(\)/);
  assert.match(panel, /function stopPlayback\(\) \{[\s\S]*?liveVideo\.stop\(\)[\s\S]*?liveVideo\.source = ""/);
  assert.match(panel, /function beginAuthentication\(\) \{\s*stopPlayback\(\)/);
});

test("events open beside the live view and play through Ring's event stream", async () => {
  const panel = await readFile(panelPath, "utf8");

  assert.match(panel, /label: "Events " \+ root\.selectedEvents\.length/);
  assert.match(panel, /id: eventsPanel[\s\S]*?width: visible \? Math\.min/);
  assert.match(panel, /eventSelectProcess\.command = \["omarchy-ring", "select-event"/);
  assert.match(panel, /liveVideo\.source = String\(selectedCamera\.eventStreamUrl \|\| ""\)/);
  assert.match(panel, /function openEventById\(eventId\)/);
  assert.match(panel, /label: "Back to live"/);
});

test("offline cameras are identified and stalled live streams time out", async () => {
  const panel = await readFile(panelPath, "utf8");

  assert.match(panel, /selectedCamera\.online === false/);
  assert.match(panel, /modelData\.online === false \? " · OFFLINE"/);
  assert.match(panel, /id: playbackStartTimeout\s*\n\s*interval: 12000/);
  assert.match(panel, /Live video did not start within 12 seconds/);
  assert.match(panel, /root\.liveError !== ""[\s\S]*?"LIVE UNAVAILABLE"/);
});

test("Embiggen starts mpv before releasing inline playback", async () => {
  const panel = await readFile(panelPath, "utf8");
  const embiggenFunction = panel.slice(
    panel.indexOf("function embiggenSelectedLive()"),
    panel.indexOf("function openAllLive()")
  );
  const launchIndex = embiggenFunction.indexOf('viewProcess.command = ["omarchy-ring", "view", cameraId]');
  const handoffIndex = embiggenFunction.indexOf("embiggenHandoff.restart()");

  assert.ok(launchIndex >= 0, "mpv launch command should be present");
  assert.ok(handoffIndex > launchIndex, "the delayed handoff should begin after mpv launches");
  assert.doesNotMatch(embiggenFunction.slice(0, launchIndex), /stopLive\(\)|controller\.hide\(\)/);
  assert.match(panel, /id: embiggenHandoff[\s\S]*?root\.stopLive\(\)[\s\S]*?root\.controller\.hide\(\)/);
  assert.match(panel, /label: root\.embiggenPending \? "Opening…" : "Embiggen"/);
  assert.match(panel, /label: "Embiggen all"/);
});
