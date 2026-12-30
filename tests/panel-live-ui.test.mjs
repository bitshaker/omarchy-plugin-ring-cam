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
  assert.match(panel, /function cameraById\(id\) \{[\s\S]*?return null/);
  assert.match(panel, /if \(!cameraById\(selectedCameraId\) && cameras\.length > 0\)[\s\S]*?recentEvents\.length > 0/);
  assert.match(panel, /root\.liveActive \? "● LIVE" : "STATUS UNKNOWN"/);
  assert.doesNotMatch(panel, /"Open live"|"Stop live"/);
});

test("inline playback has a muted-by-default sound toggle", async () => {
  const panel = await readFile(panelPath, "utf8");
  const statusControls = panel.slice(
    panel.indexOf("id: liveStatusControls"),
    panel.indexOf("id: cameraActions")
  );

  assert.match(panel, /property bool soundEnabled: false/);
  assert.match(panel, /muted: !root\.soundEnabled/);
  assert.match(statusControls, /PanelActionButton \{[\s\S]*?id: soundToggleButton/);
  assert.match(statusControls, /iconText: root\.soundEnabled \? "\\uf028" : "\\ueee8"/);
  assert.match(statusControls, /tooltipText: root\.soundEnabled \? "Mute camera audio" : "Play camera audio"/);
  assert.ok(statusControls.indexOf("id: soundToggleButton") < statusControls.indexOf('root.liveActive ? "● LIVE"'));
  assert.match(statusControls, /onClicked: root\.toggleSound\(\)/);
  assert.match(panel, /onOpenedChanged: \{[\s\S]*?if \(!opened\) \{[\s\S]*?soundEnabled = false/);
});

test("closing the panel stops hidden live or event playback", async () => {
  const panel = await readFile(panelPath, "utf8");

  assert.match(panel, /function close\(\) \{\s*stopPlayback\(\)/);
  assert.match(panel, /function close\(\) \{[\s\S]*?resetEventNavigation\(\)/);
  assert.match(panel, /onOpenedChanged: \{[\s\S]*?if \(!opened\) \{[\s\S]*?if \(!embiggenPending\) stopPlayback\(\)/);
  assert.match(panel, /onOpenedChanged: \{[\s\S]*?if \(!opened\) \{[\s\S]*?resetEventNavigation\(\)/);
  assert.match(panel, /function resetEventNavigation\(\) \{[\s\S]*?eventsOpen = false[\s\S]*?selectedEventSelector = ""/);
  assert.match(panel, /function stopPlayback\(\) \{[\s\S]*?liveVideo\.stop\(\)[\s\S]*?liveVideo\.source = ""/);
  assert.match(panel, /function beginAuthentication\(\) \{\s*stopPlayback\(\)/);
});

test("events open beside the live view and play through Ring's event stream", async () => {
  const panel = await readFile(panelPath, "utf8");

  assert.match(panel, /label: "Events" \+ \(root\.selectedNewEventCount > 0/);
  assert.match(panel, /id: eventsPanel[\s\S]*?width: visible \? Math\.min/);
  assert.match(panel, /eventSelectProcess\.command = \["omarchy-ring", "select-event"/);
  assert.match(panel, /function beginEventSelection\(selector\)[\s\S]*?eventSelectionTimeout\.restart\(\)/);
  assert.match(panel, /var streamUrl = String\(selectedCamera\.eventStreamUrl \|\| ""\)/);
  assert.match(panel, /liveVideo\.source = streamUrl/);
  assert.match(panel, /function openEventById\(eventId\)/);
  assert.match(panel, /function finishConfirmedEventSelection\(\)/);
  assert.match(panel, /Number\(selection\.revision \|\| 0\) <= eventSelectionBaseline/);
  assert.match(panel, /queuedEventSelector = selectedEventSelector/);
  assert.match(panel, /eventPlaybackDelay\.restart\(\)/);
  assert.match(panel, /id: eventPlaybackDelay\s*\n\s*interval: 1200/);
  assert.match(panel, /property string eventPlaybackSelector: ""/);
  assert.match(panel, /eventPlaybackSelector !== root\.selectedEventSelector\) return/);
  assert.match(panel, /function retryOrFailSelectedEvent\(message\)/);
  assert.match(panel, /id: eventPlaybackRetry\s*\n\s*interval: 1400/);
  assert.match(panel, /eventPlaybackAttempt < eventPlaybackMaxAttempts/);
  assert.match(panel, /capture-event-thumbnail/);
  assert.match(panel, /label: "Back to live"/);
});

test("event counts clear per camera once its events are viewed", async () => {
  const panel = await readFile(panelPath, "utf8");

  assert.match(panel, /property var viewedEventIdsByCamera: \(\{\}\)/);
  assert.match(panel, /readonly property int selectedNewEventCount: newEventCount\(selectedCamera\)/);
  assert.match(panel, /function newEventCount\(camera\) \{[\s\S]*?viewed\[identity\] !== true[\s\S]*?return count/);
  assert.match(panel, /function markSelectedEventsViewed\(\) \{[\s\S]*?next\[cameraId\] = viewed[\s\S]*?viewedEventIdsByCamera = next/);
  assert.match(panel, /onEventsOpenChanged: \{\s*if \(eventsOpen\) markSelectedEventsViewed\(\)/);
  assert.match(panel, /onSelectedEventsChanged: \{\s*if \(eventsOpen\) markSelectedEventsViewed\(\)/);
  assert.doesNotMatch(panel, /label: "Events " \+ root\.selectedEvents\.length/);
});

test("viewed event IDs persist atomically under XDG_STATE_HOME", async () => {
  const panel = await readFile(panelPath, "utf8");

  assert.match(panel, /readonly property string stateHome: Quickshell\.env\("XDG_STATE_HOME"\)/);
  assert.match(panel, /readonly property string viewedEventsPath: stateHome \+ "\/omarchy-ring\/viewed-events\.json"/);
  assert.match(panel, /function applyViewedEvents\(raw\)[\s\S]*?parsed\.version === 1[\s\S]*?viewedEventsLoaded = true/);
  assert.match(panel, /function persistViewedEvents\(\)[\s\S]*?viewedEventsFile\.setText\(JSON\.stringify\(\{ version: 1, cameras: storedCameras \}/);
  assert.match(panel, /id: viewedEventsFile[\s\S]*?atomicWrites: true[\s\S]*?onLoaded: root\.applyViewedEvents\(text\(\)\)/);
  assert.match(panel, /if \(!changed\) return[\s\S]*?persistViewedEvents\(\)/);
});

test("the panel offers to refresh an outdated local backend", async () => {
  const panel = await readFile(panelPath, "utf8");

  assert.match(panel, /readonly property int requiredBackendVersion: 9/);
  assert.ok(panel.includes('command: [root.nodeBinary, root.authHelperPath, "status"]'));
  assert.ok(panel.includes('command: [root.nodeBinary, root.authHelperPath]'));
  assert.match(panel, /function checkAuthentication\(\) \{[^}]*if \(root\.backendUpdateAvailable \|\| root\.setupBusy\) return/);
  assert.match(panel, /readonly property string nodeBinary: Quickshell\.env\("HOME"\) \+ "\/\.local\/bin\/omarchy-ring-node"/);
  assert.doesNotMatch(panel, /"\/usr\/bin\/node"/, "the panel must use the runtime shim, not a hardcoded system Node.js");
  assert.match(panel, /readonly property bool backendUpdateAvailable: backendInstalled[\s\S]*?installedBackendVersion < requiredBackendVersion/);
  assert.match(panel, /function applyInstallMarker\(raw\)[\s\S]*?marker\.backendVersion/);
  assert.match(panel, /label: root\.setupBusy \? "Updating…" : "Update backend"/);
  assert.match(panel, /if \(updating\) command\.push\("--update"\)/);
});

test("offline cameras are identified and stalled live streams time out", async () => {
  const panel = await readFile(panelPath, "utf8");

  assert.match(panel, /selectedCamera\.online === false/);
  assert.match(panel, /modelData\.online === false \? " · OFFLINE"/);
  assert.match(panel, /id: playbackStartTimeout\s*\n\s*interval: 12000/);
  assert.match(panel, /Live video did not start within 12 seconds/);
  assert.match(panel, /root\.liveError !== ""[\s\S]*?"LIVE UNAVAILABLE"/);
});

test("camera previews require a recent timestamp and are hidden while offline", async () => {
  const panel = await readFile(panelPath, "utf8");
  const snapshotFunction = panel.slice(
    panel.indexOf("function snapshotUrl(camera)"),
    panel.indexOf("function eventSnapshotUrl(event)")
  );

  assert.match(snapshotFunction, /camera\.online === false/);
  assert.match(snapshotFunction, /Date\.parse\(String\(camera\.snapshotUpdatedAt \|\| ""\)\)/);
  assert.match(snapshotFunction, /if \(!isFinite\(updatedAt\)\) return ""/);
  assert.match(snapshotFunction, /age < 0 \|\| age >= 3600000/);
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
  assert.match(panel, /property int streamableCameraCount:[\s\S]*?cameras\[i\]\.online !== false/);
  assert.match(panel, /label: "Embiggen all"[\s\S]*?enabled: root\.streamableCameraCount > 0/);
});
