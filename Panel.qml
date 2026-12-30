import QtQuick
import QtMultimedia
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui

Panel {
  id: root
  moduleName: "bitshaker.ring-cam"
  manageIpc: false

  property var anchorItem: null
  property var hostWidget: null
  readonly property var barIdentity: hostWidget || root
  // An in-place update can leave the checkout under its original directory name.
  readonly property string setupScript: decodeURIComponent(
    Qt.resolvedUrl("scripts/setup-native.sh").toString().replace(/^file:\/\//, ""))
  readonly property string installMarkerPath: Quickshell.env("HOME") + "/.local/share/omarchy-ring/.installed"
  readonly property string stateHome: Quickshell.env("XDG_STATE_HOME") !== ""
    ? Quickshell.env("XDG_STATE_HOME") : Quickshell.env("HOME") + "/.local/state"
  readonly property string statePath: stateHome + "/omarchy-ring/state.json"
  readonly property string viewedEventsPath: stateHome + "/omarchy-ring/viewed-events.json"
  readonly property string authHelperPath: Quickshell.env("HOME") + "/.local/lib/omarchy-ring/auth-helper.mjs"
  readonly property string nodeBinary: Quickshell.env("HOME") + "/.local/bin/omarchy-ring-node"
  readonly property int requiredBackendVersion: 8
  property var bridgeState: ({ connected: false, cameras: [], lastEvent: null })
  property bool backendInstalled: false
  property int installedBackendVersion: 0
  readonly property bool backendUpdateAvailable: backendInstalled
    && installedBackendVersion < requiredBackendVersion
  property bool setupBusy: false
  property string setupMessage: "Install the private local backend to connect this plugin to Ring."
  property string selectedCameraId: ""
  property string parseError: ""
  property int revision: 0
  property bool authKnown: false
  property bool authenticated: false
  property bool authBusy: false
  property string authStage: "idle"
  property string authMessage: ""
  property string authRequestPhase: "account"
  property string pendingAuthMessage: ""
  property string authDiagnostic: ""
  property bool passwordVisible: false
  property bool liveActive: false
  property bool liveLoading: false
  property string liveError: ""
  property bool soundEnabled: false
  property bool offlineBlocked: false
  property bool eventActive: false
  property bool eventLoading: false
  property string eventError: ""
  property bool eventsOpen: false
  property string selectedEventSelector: ""
  property string queuedEventSelector: ""
  property string eventProcessSelector: ""
  property int eventSelectionBaseline: 0
  property bool eventStreamStarting: false
  property string eventPlaybackSelector: ""
  property int eventPlaybackAttempt: 0
  readonly property int eventPlaybackMaxAttempts: 3
  property string thumbnailProcessSelector: ""
  property string pendingEventSelector: ""
  property string pendingEventId: ""
  property var viewedEventIdsByCamera: ({})
  property bool viewedEventsLoaded: false
  property bool embiggenPending: false
  readonly property color contentForeground: bar ? bar.foreground : Commons.Color.foreground
  readonly property color contentUrgent: bar ? bar.urgent : Commons.Color.urgent
  readonly property color contentSurface: Util.alpha(contentForeground, 0.08)

  readonly property var cameras: bridgeState && Array.isArray(bridgeState.cameras)
    ? bridgeState.cameras : []
  readonly property var selectedCamera: cameraById(selectedCameraId)
    || (cameras.length > 0 ? cameras[0] : null)
  readonly property var selectedEvents: selectedCamera && selectedCamera.recentEvents
    ? selectedCamera.recentEvents : []
  readonly property int selectedNewEventCount: newEventCount(selectedCamera)
  readonly property int streamableCameraCount: {
    var count = 0
    for (var i = 0; i < cameras.length; i++)
      if (cameras[i].online !== false) count += 1
    return count
  }
  readonly property bool selectedCameraOffline: selectedCamera
    && selectedCamera.online === false
  readonly property bool bridgeConnected: bridgeState && bridgeState.connected === true
  readonly property bool showAuthForm: authStage !== "idle"
    || (authKnown && !authenticated && cameras.length === 0)
  readonly property bool hasRecentEvent: eventBadgeTimer.running
  readonly property string barTooltip: {
    if (parseError !== "") return "Ring Cameras — state error"
    if (!bridgeConnected) return "Ring Cameras — bridge offline"
    if (backendUpdateAvailable) return "Ring Cameras — backend update available"
    if (cameras.length === 1) return "Ring Cameras — 1 camera"
    return "Ring Cameras — " + cameras.length + " cameras"
  }

  onOpenedChanged: {
    if (!opened) {
      soundEnabled = false
      if (!embiggenPending) stopPlayback()
      resetEventNavigation()
    }
  }

  onEventsOpenChanged: {
    if (eventsOpen) markSelectedEventsViewed()
  }

  onSelectedEventsChanged: {
    if (eventsOpen) markSelectedEventsViewed()
  }

  function cameraById(id) {
    for (var i = 0; i < cameras.length; i++)
      if (String(cameras[i].id) === String(id)) return cameras[i]
    return null
  }

  function eventIdentity(event) {
    if (!event) return ""
    if (event.id) return String(event.id)
    return String(event.type || "") + "|" + String(event.at || "")
  }

  function newEventCount(camera) {
    if (!camera || !camera.recentEvents) return 0
    var viewed = viewedEventIdsByCamera[String(camera.id)] || ({})
    var count = 0
    for (var i = 0; i < camera.recentEvents.length; i++) {
      var identity = eventIdentity(camera.recentEvents[i])
      if (identity !== "" && viewed[identity] !== true) count += 1
    }
    return count
  }

  function markSelectedEventsViewed() {
    if (!selectedCamera || !viewedEventsLoaded) return
    var viewed = ({})
    for (var i = 0; i < selectedEvents.length; i++) {
      var identity = eventIdentity(selectedEvents[i])
      if (identity !== "") viewed[identity] = true
    }

    var cameraId = String(selectedCamera.id)
    var current = viewedEventIdsByCamera[cameraId] || ({})
    var changed = false
    for (var currentId in current)
      if (viewed[currentId] !== true) changed = true
    for (var viewedId in viewed)
      if (current[viewedId] !== true) changed = true
    if (!changed) return

    var next = ({})
    for (var knownCameraId in viewedEventIdsByCamera)
      next[knownCameraId] = viewedEventIdsByCamera[knownCameraId]
    if (Object.keys(viewed).length > 0) next[cameraId] = viewed
    else delete next[cameraId]
    viewedEventIdsByCamera = next
    persistViewedEvents()
  }

  function applyViewedEvents(raw) {
    var parsed = ({})
    try { parsed = JSON.parse(String(raw || "{}")) } catch (error) {}
    var storedCameras = parsed && parsed.version === 1
      && parsed.cameras && typeof parsed.cameras === "object"
      ? parsed.cameras : ({})
    var next = ({})
    for (var cameraId in storedCameras) {
      var storedIds = storedCameras[cameraId]
      if (!Array.isArray(storedIds)) continue
      var viewed = ({})
      for (var i = 0; i < storedIds.length; i++) {
        var identity = String(storedIds[i] || "")
        if (identity !== "") viewed[identity] = true
      }
      if (Object.keys(viewed).length > 0) next[String(cameraId)] = viewed
    }
    viewedEventIdsByCamera = next
    viewedEventsLoaded = true
    if (eventsOpen) Qt.callLater(function() { root.markSelectedEventsViewed() })
  }

  function persistViewedEvents() {
    var storedCameras = ({})
    for (var cameraId in viewedEventIdsByCamera) {
      var identities = []
      var viewed = viewedEventIdsByCamera[cameraId] || ({})
      for (var identity in viewed)
        if (viewed[identity] === true) identities.push(identity)
      if (identities.length > 0) storedCameras[cameraId] = identities.sort()
    }
    viewedEventsFile.setText(JSON.stringify({ version: 1, cameras: storedCameras }, null, 2) + "\n")
  }

  function selectCamera(id) {
    var nextId = String(id || "")
    if (nextId === selectedCameraId) {
      eventsOpen = false
      if (!liveActive || liveError !== "") openSelectedLive()
      return
    }
    stopPlayback()
    selectedCameraId = nextId
    eventsOpen = false
    selectedEventSelector = ""
    Qt.callLater(function() {
      if (root.selectedCameraId === nextId) root.openSelectedLive()
    })
  }

  // Expire the bar dot at the event's deadline, even between fallback reads.
  function updateEventBadge(event) {
    var age = event && event.at ? Date.now() - Date.parse(event.at) : NaN
    if (age >= 0 && age < 60000) {
      eventBadgeTimer.interval = 60000 - age
      eventBadgeTimer.restart()
    } else {
      eventBadgeTimer.stop()
    }
  }

  function applyState(raw) {
    try {
      var parsed = JSON.parse(String(raw || "{}"))
      bridgeState = parsed && typeof parsed === "object"
        ? parsed : ({ connected: false, cameras: [], lastEvent: null })
      updateEventBadge(bridgeState.lastEvent)
      parseError = ""
      revision += 1
      if (!cameraById(selectedCameraId) && cameras.length > 0) {
        var initialCamera = cameras[0]
        for (var cameraIndex = 0; cameraIndex < cameras.length; cameraIndex++) {
          if (cameras[cameraIndex].recentEvents && cameras[cameraIndex].recentEvents.length > 0) {
            initialCamera = cameras[cameraIndex]
            break
          }
        }
        selectedCameraId = String(initialCamera.id)
      }
      if (opened && selectedCamera) Qt.callLater(function() {
        if (root.pendingEventId !== "") {
          var eventId = root.pendingEventId
          root.pendingEventId = ""
          root.eventsOpen = true
          root.openEventById(eventId)
        } else if (root.pendingEventSelector !== "") {
          var selector = root.pendingEventSelector
          root.pendingEventSelector = ""
          root.eventsOpen = true
          root.openSelectedEvent(selector)
        } else if (root.finishConfirmedEventSelection()) {
          return
        } else if (root.selectedCameraOffline && !root.eventActive) {
          root.stopPlayback()
          root.offlineBlocked = true
          root.liveError = String(root.selectedCamera.name) + " is offline."
        } else if (root.offlineBlocked && root.selectedCamera.online === true) {
          root.offlineBlocked = false
          root.liveError = ""
          root.openSelectedLive()
        } else if (!root.liveActive && !root.eventActive && root.liveError === "") {
          root.openSelectedLive()
        }
      })
    } catch (error) {
      parseError = String(error)
    }
  }

  function applyInstallMarker(raw) {
    var marker = ({})
    try { marker = JSON.parse(String(raw || "{}")) } catch (error) {}
    var markerVersion = Number(marker.backendVersion || 0)
    installedBackendVersion = isNaN(markerVersion) ? 0 : Math.max(0, markerVersion)
    backendInstalled = true
    setupMessage = backendUpdateAvailable
      ? "The Ring plugin was updated and its local backend needs to be refreshed."
      : "Backend installed. Sign in to Ring to finish setup."
    reloadState()
    checkAuthentication()
  }

  function reloadState() {
    stateFile.reload()
  }

  function checkAuthentication() {
    // Older installs do not have the runtime launcher yet.
    if (root.backendUpdateAvailable || root.setupBusy) return
    if (!authStatusProcess.running) authStatusProcess.running = true
  }

  function beginAuthentication() {
    stopPlayback()
    if (root.backendUpdateAvailable || root.setupBusy) return
    if (authProcess.running) authProcess.running = false
    authTimeout.stop()
    authBusy = false
    passwordVisible = false
    authStage = "account"
    authMessage = authenticated
      ? "Sign in again to replace the saved Ring connection."
      : "Sign in with the account that owns these cameras."
    authDiagnostic = ""
    codeField.text = ""
    Qt.callLater(function() { emailField.forceActiveFocus() })
  }

  function cancelAuthentication() {
    authTimeout.stop()
    authBusy = false
    passwordVisible = false
    authStage = "idle"
    authMessage = ""
    pendingAuthMessage = ""
    passwordField.text = ""
    codeField.text = ""
    if (authProcess.running) authProcess.running = false
  }

  function sendAuthRequest(request, phase) {
    authRequestPhase = phase
    authBusy = true
    authDiagnostic = ""
    authTimeout.restart()
    var message = JSON.stringify(request)
    if (authProcess.running) {
      authProcess.write(message + "\n")
    } else {
      pendingAuthMessage = message
      authProcess.running = true
    }
  }

  function submitAccount() {
    var email = String(emailField.text || "").trim()
    var password = String(passwordField.text || "")
    passwordVisible = false
    if (email === "" || password === "") {
      authMessage = "Enter both your Ring email address and password."
      return
    }
    authStage = "account"
    authMessage = "Checking your Ring account…"
    sendAuthRequest({ action: "account", email: email, password: password }, "account")
    passwordField.text = ""
  }

  function submitCode() {
    var code = String(codeField.text || "").trim()
    passwordVisible = false
    if (code === "") {
      authMessage = "Enter the verification code from Ring."
      return
    }
    authMessage = "Verifying the code…"
    sendAuthRequest({ action: "code", code: code }, "code")
    codeField.text = ""
  }

  function handleAuthMessage(line) {
    var message
    try { message = JSON.parse(String(line || "{}")) }
    catch (error) {
      authDiagnostic = "The authentication helper returned an unreadable response."
      return
    }

    if (message.type === "status") {
      authKnown = true
      authenticated = message.authenticated === true
      if (message.error) authDiagnostic = String(message.error)
      return
    }
    if (message.type === "ready") return
    if (message.type === "checking") {
      authBusy = true
      authMessage = String(message.message || "Contacting Ring…")
      return
    }

    authTimeout.stop()
    authBusy = false
    if (message.type === "needs2fa") {
      authStage = "code"
      authMessage = String(message.message || "Enter the verification code sent by Ring.")
      Qt.callLater(function() { codeField.forceActiveFocus() })
    } else if (message.type === "error") {
      authStage = message.phase === "code" ? "code" : "account"
      authMessage = String(message.message || "Ring sign-in failed. Please try again.")
      Qt.callLater(function() {
        if (root.authStage === "code") codeField.forceActiveFocus()
        else passwordField.forceActiveFocus()
      })
    } else if (message.type === "fatal") {
      authStage = "account"
      authMessage = String(message.message || "The Ring authentication helper could not start.")
    } else if (message.type === "success") {
      authenticated = true
      authKnown = true
      authStage = "success"
      authMessage = String(message.message || "Ring is connected.")
      successTimer.restart()
      reloadState()
    }
  }

  function beginBackendSetup() {
    if (setupProcess.running) return
    var updating = backendInstalled
    var command = [setupScript, "--plugin-manager"]
    if (updating) command.push("--update")
    setupBusy = true
    setupMessage = updating
      ? "Updating the local Ring backend…"
      : "Preparing the local Ring backend…"
    setupProcess.command = command
    setupProcess.running = true
  }

  function handleSetupOutput(line) {
    var cleaned = String(line || "").replace(/[\r\n\t]+/g, " ").trim()
    if (cleaned !== "") setupMessage = cleaned.slice(0, 600)
  }

  function open(payloadJson) {
    var payload = ({})
    try { payload = JSON.parse(String(payloadJson || "{}")) } catch (error) {}
    // A notification should go straight to its recording without opening a
    // live session first, even when that camera is already selected.
    if (payload.cameraId && (payload.eventId || payload.eventSelector)) {
      if (!cameraById(payload.cameraId)) return
      stopPlayback()
      selectedCameraId = String(payload.cameraId)
    } else if (payload.cameraId) selectCamera(payload.cameraId)
    pendingEventSelector = String(payload.eventSelector || "")
    pendingEventId = String(payload.eventId || "")
    eventsOpen = pendingEventSelector !== "" || pendingEventId !== ""
    root.controller.show()
    if (!backendInstalled) {
      installMarkerFile.reload()
      return
    }
    reloadState()
    checkAuthentication()
    if (payload.authenticate) beginAuthentication()
    else Qt.callLater(function() {
      if (!root.selectedCamera) return
      if (root.pendingEventId !== "") {
        var eventId = root.pendingEventId
        root.pendingEventId = ""
        root.openEventById(eventId)
      } else if (root.pendingEventSelector !== "") {
        var selector = root.pendingEventSelector
        root.pendingEventSelector = ""
        root.openSelectedEvent(selector)
      } else if (!root.liveActive && !root.eventActive) {
        root.openSelectedLive()
      }
    })
  }

  function close() {
    stopPlayback()
    resetEventNavigation()
    root.controller.hide()
  }

  function toggle() {
    if (root.opened) root.close()
    else root.open("{}")
  }

  function switchPanel(direction) {
    if (root.bar && typeof root.bar.switchPanelFrom === "function")
      return root.bar.switchPanelFrom(root.barIdentity, direction)
    return false
  }

  function openSelectedLive() {
    if (!selectedCamera) return
    stopPlayback()
    if (selectedCamera.online === false) {
      offlineBlocked = true
      liveError = String(selectedCamera.name) + " is offline."
      return
    }
    liveActive = true
    liveLoading = true
    liveVideo.source = String(selectedCamera.streamUrl || "")
    if (liveVideo.source === "") {
      liveLoading = false
      liveError = "No live stream URL is available for this camera."
      return
    }
    playbackStartTimeout.restart()
    liveVideo.play()
  }

  function stopLive() {
    if (!liveActive) return
    playbackStartTimeout.stop()
    liveActive = false
    liveLoading = false
    liveError = ""
    liveVideo.stop()
    liveVideo.source = ""
  }

  function stopEvent() {
    if (!eventActive) return
    playbackStartTimeout.stop()
    eventSelectionTimeout.stop()
    eventPlaybackDelay.stop()
    eventPlaybackRetry.stop()
    queuedEventSelector = ""
    eventActive = false
    eventLoading = false
    eventStreamStarting = false
    eventPlaybackSelector = ""
    eventPlaybackAttempt = 0
    eventError = ""
    liveVideo.stop()
    liveVideo.source = ""
  }

  function stopPlayback() {
    playbackStartTimeout.stop()
    eventSelectionTimeout.stop()
    eventPlaybackDelay.stop()
    eventPlaybackRetry.stop()
    queuedEventSelector = ""
    liveActive = false
    liveLoading = false
    liveError = ""
    offlineBlocked = false
    eventActive = false
    eventLoading = false
    eventStreamStarting = false
    eventPlaybackSelector = ""
    eventPlaybackAttempt = 0
    eventError = ""
    liveVideo.stop()
    liveVideo.source = ""
  }

  function openSelectedEvent(selector) {
    if (!selectedCamera || String(selector || "") === "") return
    playbackStartTimeout.stop()
    eventSelectionTimeout.stop()
    eventPlaybackDelay.stop()
    eventPlaybackRetry.stop()
    if (eventThumbnailProcess.running) eventThumbnailProcess.running = false
    eventPlaybackSelector = ""
    eventPlaybackAttempt = 0
    eventStreamStarting = false
    liveActive = false
    liveLoading = false
    liveError = ""
    offlineBlocked = false
    liveVideo.stop()
    liveVideo.source = ""
    selectedEventSelector = String(selector)
    eventActive = true
    eventLoading = true
    eventError = ""
    eventsOpen = true
    if (eventSelectProcess.running) {
      queuedEventSelector = selectedEventSelector
      return
    }
    beginEventSelection(selectedEventSelector)
  }

  function beginEventSelection(selector) {
    if (!eventActive || !selectedCamera || String(selector) !== selectedEventSelector) return
    var selection = selectedCamera.eventSelection || ({})
    eventSelectionBaseline = Number(selection.revision || 0)
    eventProcessSelector = String(selector)
    eventSelectionTimeout.restart()
    eventSelectProcess.command = ["omarchy-ring", "select-event",
      String(selectedCamera.id), eventProcessSelector]
    eventSelectProcess.running = true
  }

  function finishConfirmedEventSelection() {
    if (!eventActive || !eventLoading || eventStreamStarting || !selectedCamera) return false
    var selection = selectedCamera.eventSelection || ({})
    if (String(selection.selector || "") !== selectedEventSelector
        || Number(selection.revision || 0) <= eventSelectionBaseline) return false
    if (selection.status === "ready") {
      eventSelectionTimeout.stop()
      eventStreamStarting = true
      eventPlaybackDelay.restart()
    } else if (selection.status === "unavailable") {
      eventSelectionTimeout.stop()
      eventLoading = false
      eventError = "This recorded event is no longer available from Ring."
    }
    return true
  }

  function openEventById(eventId) {
    for (var i = 0; i < selectedEvents.length; i++) {
      if (String(selectedEvents[i].id) === String(eventId)) {
        openSelectedEvent(selectedEvents[i].selector)
        return
      }
    }
    eventActive = true
    eventLoading = false
    eventError = "This event is no longer in Ring's recent-event history."
  }

  function startSelectedEventStream() {
    if (!eventActive || !selectedCamera) return
    var streamUrl = String(selectedCamera.eventStreamUrl || "")
    if (streamUrl === "") {
      eventLoading = false
      eventStreamStarting = false
      eventError = "No recorded-event stream is available for this camera."
      return
    }
    eventPlaybackAttempt += 1
    eventPlaybackSelector = selectedEventSelector
    eventStreamStarting = true
    liveVideo.source = streamUrl
    playbackStartTimeout.restart()
    liveVideo.play()
  }

  function retryOrFailSelectedEvent(message) {
    if (!eventActive || eventPlaybackSelector !== selectedEventSelector) return
    playbackStartTimeout.stop()
    eventPlaybackRetry.stop()
    eventPlaybackSelector = ""
    liveVideo.stop()
    liveVideo.source = ""
    if (eventPlaybackAttempt < eventPlaybackMaxAttempts) {
      eventLoading = true
      eventStreamStarting = true
      eventError = ""
      eventPlaybackRetry.restart()
      return
    }
    eventLoading = false
    eventStreamStarting = false
    eventError = String(message || "Recorded event is unavailable.")
  }

  function resetEventNavigation() {
    eventsOpen = false
    selectedEventSelector = ""
    pendingEventSelector = ""
    pendingEventId = ""
    queuedEventSelector = ""
    eventPlaybackSelector = ""
    eventPlaybackAttempt = 0
  }

  function captureSelectedEventThumbnail() {
    var event = eventBySelector(selectedEventSelector)
    if (!event || !event.snapshotPath || eventThumbnailProcess.running) return
    thumbnailProcessSelector = selectedEventSelector
    eventThumbnailProcess.command = ["omarchy-ring", "capture-event-thumbnail",
      String(selectedCamera.id), String(event.snapshotPath)]
    eventThumbnailProcess.running = true
  }

  function toggleEvents() {
    eventsOpen = !eventsOpen
  }

  function toggleSound() {
    soundEnabled = !soundEnabled
  }

  function embiggenSelectedLive() {
    if (!selectedCamera || embiggenPending) return
    var cameraId = String(selectedCamera.id)
    embiggenPending = liveActive
    viewProcess.command = ["omarchy-ring", "view", cameraId]
    viewProcess.running = true
    if (embiggenPending) embiggenHandoff.restart()
    else root.controller.hide()
  }

  function openAllLive() {
    if (streamableCameraCount === 0) return
    stopLive()
    root.controller.hide()
    viewProcess.command = ["omarchy-ring", "view-all"]
    viewProcess.running = true
  }

  function liveStatusText() {
    if (liveError !== "") return liveError
    if (liveLoading) return "Starting live video…"
    return "Live video stopped."
  }

  function playbackStatusText() {
    if (eventActive) {
      if (eventError !== "") return eventError
      if (eventLoading) return "Loading recorded event…"
      return "Recorded event finished. Choose another event or return to live."
    }
    return liveStatusText()
  }

  function openSettings() {
    settingsProcess.command = ["omarchy-ring", "configure"]
    settingsProcess.running = true
  }

  function snapshotUrl(camera) {
    if (!camera || !camera.snapshotPath || camera.online === false) return ""
    var updatedAt = Date.parse(String(camera.snapshotUpdatedAt || ""))
    if (!isFinite(updatedAt)) return ""
    var age = Date.now() - updatedAt
    if (age < 0 || age >= 3600000) return ""
    return "file://" + encodeURI(String(camera.snapshotPath)) + "?v=" + revision
  }

  function eventSnapshotUrl(event) {
    if (!event || !event.snapshotPath) return ""
    return "file://" + encodeURI(String(event.snapshotPath)) + "?v=" + revision
  }

  function eventBySelector(selector) {
    for (var i = 0; i < selectedEvents.length; i++)
      if (String(selectedEvents[i].selector) === String(selector)) return selectedEvents[i]
    return null
  }

  function eventTitle(event) {
    if (!event) return "Recorded event"
    return event.type === "ding" ? "Doorbell" : "Motion"
  }

  function eventTime(event) {
    if (!event || !event.at) return ""
    var when = new Date(event.at)
    if (isNaN(when.getTime())) return ""
    return Qt.formatDateTime(when, "MMM d · h:mm AP")
  }

  function eventLabel(camera) {
    if (!camera || !camera.lastEvent) return "No recent event"
    var label = camera.lastEvent.type === "ding" ? "Doorbell" : "Motion"
    var when = camera.lastEvent.at ? new Date(camera.lastEvent.at) : null
    if (when && !isNaN(when.getTime())) label += " · " + Qt.formatTime(when, "h:mm AP")
    return label
  }

  FileView {
    id: installMarkerFile
    path: root.installMarkerPath
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: root.applyInstallMarker(text())
    onLoadFailed: {
      root.backendInstalled = false
      root.installedBackendVersion = 0
    }
  }

  FileView {
    id: stateFile
    path: root.statePath
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: root.applyState(text())
    onLoadFailed: root.parseError = "Waiting for the Ring bridge"
  }

  FileView {
    id: viewedEventsFile
    path: root.viewedEventsPath
    watchChanges: true
    atomicWrites: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: root.applyViewedEvents(text())
    onLoadFailed: root.applyViewedEvents("")
  }

  Timer {
    interval: 1500
    repeat: true
    running: !root.backendInstalled
    triggeredOnStart: true
    onTriggered: installMarkerFile.reload()
  }

  // stateFile watches for changes even while closed. Keep a missed-change fallback.
  Timer {
    id: stateRefreshTimer
    interval: root.opened ? 2500 : 10000
    repeat: true
    running: true
    triggeredOnStart: true
    onTriggered: root.reloadState()
  }

  Timer {
    id: eventBadgeTimer
    repeat: false
  }

  Timer {
    id: playbackStartTimeout
    interval: 12000
    repeat: false
    onTriggered: {
      if (root.eventLoading) {
        root.retryOrFailSelectedEvent("Recorded event playback timed out.")
        return
      } else if (root.liveLoading) {
        root.liveLoading = false
        root.liveError = "Live video did not start within 12 seconds. The camera may be offline."
      } else {
        return
      }
      liveVideo.stop()
      liveVideo.source = ""
    }
  }

  Timer {
    id: eventSelectionTimeout
    interval: 20000
    repeat: false
    onTriggered: {
      if (!root.eventActive || !root.eventLoading || root.eventStreamStarting) return
      root.eventLoading = false
      root.eventError = "Ring did not confirm the selected recording in time."
    }
  }

  Timer {
    id: eventPlaybackDelay
    interval: 1200
    repeat: false
    onTriggered: root.startSelectedEventStream()
  }

  Timer {
    id: eventPlaybackRetry
    interval: 1400
    repeat: false
    onTriggered: root.startSelectedEventStream()
  }

  Timer {
    id: embiggenHandoff
    interval: 1500
    repeat: false
    onTriggered: {
      root.stopLive()
      root.embiggenPending = false
      root.controller.hide()
    }
  }

  Timer {
    id: authStatusTimer
    // Reconnecting can leave a saved account in place during sign-in or 2FA.
    interval: !root.opened && root.authKnown && root.authenticated
      && root.authStage === "idle" && !root.authBusy ? 60000 : 10000
    repeat: true
    running: root.backendInstalled
    triggeredOnStart: true
    onTriggered: root.checkAuthentication()
  }

  Timer {
    id: authTimeout
    interval: 45000
    repeat: false
    onTriggered: {
      if (authProcess.running) authProcess.running = false
      root.authBusy = false
      root.authStage = "account"
      root.authMessage = "Ring did not respond in time. Check your connection and try signing in again."
    }
  }

  Timer {
    id: successTimer
    interval: 2500
    repeat: false
    onTriggered: root.authStage = "idle"
  }

  Process { id: viewProcess; running: false }
  Process { id: settingsProcess; running: false }

  Process {
    id: setupProcess
    running: false
    stdout: SplitParser { onRead: function(line) { root.handleSetupOutput(line) } }
    stderr: SplitParser { onRead: function(line) { root.handleSetupOutput(line) } }
    onExited: function(exitCode) {
      root.setupBusy = false
      installMarkerFile.reload()
      if (exitCode !== 0)
        root.setupMessage = root.setupMessage + " Setup did not complete; correct the problem and try again."
    }
  }

  Process {
    id: eventSelectProcess
    running: false
    onExited: function(exitCode) {
      var completedSelector = root.eventProcessSelector
      root.eventProcessSelector = ""
      if (root.queuedEventSelector !== "") {
        var nextSelector = root.queuedEventSelector
        root.queuedEventSelector = ""
        Qt.callLater(function() { root.beginEventSelection(nextSelector) })
        return
      }
      if (!root.eventActive || completedSelector !== root.selectedEventSelector) return
      if (exitCode !== 0) {
        eventSelectionTimeout.stop()
        root.eventLoading = false
        root.eventError = "This recorded event could not be selected."
      }
    }
  }

  Process {
    id: eventThumbnailProcess
    running: false
    onExited: function(exitCode) {
      if (exitCode === 0) root.revision += 1
      root.thumbnailProcessSelector = ""
    }
  }

  Process {
    id: authStatusProcess
    command: [root.nodeBinary, root.authHelperPath, "status"]
    running: false
    stdout: SplitParser { onRead: function(line) { root.handleAuthMessage(line) } }
    onExited: function(exitCode) {
      if (exitCode !== 0 && !root.authKnown) {
        root.authKnown = true
        root.authenticated = false
      }
    }
  }

  Process {
    id: authProcess
    command: [root.nodeBinary, root.authHelperPath]
    running: false
    stdinEnabled: true
    stdout: SplitParser { onRead: function(line) { root.handleAuthMessage(line) } }
    stderr: SplitParser {
      onRead: function(line) {
        var cleaned = String(line || "").replace(/[\r\n\t]+/g, " ").trim()
        if (cleaned !== "") root.authDiagnostic = cleaned.slice(0, 600)
      }
    }
    onStarted: {
      if (root.pendingAuthMessage !== "") {
        write(root.pendingAuthMessage + "\n")
        root.pendingAuthMessage = ""
      }
    }
    onExited: function(exitCode) {
      if (root.authStage === "idle" || root.authStage === "success") return
      if (root.authBusy) {
        root.authTimeout.stop()
        root.authBusy = false
        root.authStage = "account"
        root.authMessage = root.authDiagnostic !== ""
          ? root.authDiagnostic
          : "The authentication helper stopped unexpectedly. Please try again."
      }
    }
  }

  KeyboardPanel {
    id: panel
    anchorItem: root.anchorItem
    owner: root.hostWidget || root
    bar: root.bar
    open: root.opened
    focusTarget: keyCatcher
    contentWidth: panel.fittedContentWidth(Style.space(720))
    contentHeight: panel.fittedContentHeight(content.implicitHeight, Style.space(600))

    PanelKeyCatcher {
      id: keyCatcher
      anchors.fill: parent
      onCloseRequested: root.close()
      onTabRequested: function(direction) { root.switchPanel(direction) }

      Column {
        id: content
        width: parent.width
        spacing: Style.space(10)

        Row {
          width: parent.width
          spacing: Style.space(8)

          Text {
            textFormat: Text.PlainText
            width: parent.width - headerActions.width - parent.spacing
            text: "RING CAMERAS"
            color: root.bar ? root.bar.foreground : Commons.Color.foreground
            font.family: root.bar ? root.bar.fontFamily : Style.font.family
            font.pixelSize: Style.font.subtitle
            font.bold: true
          }

          Row {
            id: headerActions
            visible: root.backendInstalled
            width: visible ? implicitWidth : 0
            spacing: Style.space(6)

            ActionButton {
              label: "Refresh"
              onTriggered: root.reloadState()
            }

            ActionButton {
              visible: root.backendUpdateAvailable || root.setupBusy
              label: root.setupBusy ? "Updating…" : "Update backend"
              outlined: true
              enabled: !root.setupBusy
              onTriggered: root.beginBackendSetup()
            }

            ActionButton {
              label: root.authenticated ? "Reconnect" : "Sign in"
              enabled: !root.backendUpdateAvailable && !root.setupBusy
              onTriggered: root.beginAuthentication()
            }

            ActionButton {
              label: "Settings"
              onTriggered: root.openSettings()
            }

            ActionButton {
              label: "Embiggen all"
              outlined: true
              enabled: root.streamableCameraCount > 0
              onTriggered: root.openAllLive()
            }
          }
        }

        Rectangle {
          id: setupCard
          visible: !root.backendInstalled
          width: parent.width
          height: visible ? setupContent.implicitHeight + Style.space(24) : 0
          radius: 0
          color: root.contentSurface

          Column {
            id: setupContent
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.margins: Style.space(12)
            spacing: Style.space(10)

            Text {
              textFormat: Text.PlainText
              width: parent.width
              text: "FINISH SETTING UP RING CAMERAS"
              color: root.contentForeground
              font.family: root.bar ? root.bar.fontFamily : Style.font.family
              font.pixelSize: Style.font.subtitle
              font.bold: true
            }

            Text {
              textFormat: Text.PlainText
              width: parent.width
              text: "This one-time step installs the local, user-owned Ring bridge and its media dependencies. A graphical system authentication prompt may appear. Ring credentials are entered here later and are never passed on the command line."
              color: root.contentForeground
              opacity: 0.78
              wrapMode: Text.Wrap
              font.family: root.bar ? root.bar.fontFamily : Style.font.family
              font.pixelSize: Style.font.body
            }

            Text {
              textFormat: Text.PlainText
              width: parent.width
              text: root.setupMessage
              color: root.setupBusy ? Commons.Color.accent : root.contentForeground
              wrapMode: Text.Wrap
              font.family: root.bar ? root.bar.fontFamily : Style.font.family
              font.pixelSize: Style.font.body
            }

            ActionButton {
              label: root.setupBusy ? "Installing…" : "Install backend"
              enabled: !root.setupBusy
              onTriggered: root.beginBackendSetup()
            }
          }
        }

        Rectangle {
          id: authCard
          visible: root.backendInstalled && root.showAuthForm
          width: parent.width
          height: visible ? authContent.implicitHeight + Style.space(24) : 0
          radius: 0
          color: root.contentSurface

          Column {
            id: authContent
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.margins: Style.space(12)
            spacing: Style.space(8)

            Text {
              textFormat: Text.PlainText
              width: parent.width
              text: root.authStage === "code"
                ? "VERIFY YOUR RING ACCOUNT"
                : (root.authStage === "success" ? "RING CONNECTED" : "CONNECT RING")
              color: root.contentForeground
              font.family: root.bar ? root.bar.fontFamily : Style.font.family
              font.pixelSize: Style.font.subtitle
              font.bold: true
            }

            Text {
              textFormat: Text.PlainText
              width: parent.width
              visible: root.authStage !== "success"
              text: root.authStage === "code"
                ? "Enter the one-time code requested by Ring."
                : "Your password and verification code are sent directly to Ring and are never saved by this plugin."
              color: root.contentForeground
              opacity: 0.72
              wrapMode: Text.Wrap
              font.family: root.bar ? root.bar.fontFamily : Style.font.family
              font.pixelSize: Style.font.body
            }

            TextField {
              id: emailField
              visible: root.authStage !== "code" && root.authStage !== "success"
              width: parent.width
              enabled: !root.authBusy
              placeholderText: "Ring email address"
              foreground: root.contentForeground
              onAccepted: passwordField.forceActiveFocus()
            }

            Row {
              visible: root.authStage !== "code" && root.authStage !== "success"
              width: parent.width
              spacing: Style.space(6)

              TextField {
                id: passwordField
                width: parent.width - passwordVisibilityButton.width - parent.spacing
                enabled: !root.authBusy
                password: !root.passwordVisible
                placeholderText: "Ring password"
                foreground: root.contentForeground
                onAccepted: root.submitAccount()
              }

              ActionButton {
                id: passwordVisibilityButton
                label: root.passwordVisible ? "Hide" : "Show"
                enabled: !root.authBusy
                onTriggered: root.passwordVisible = !root.passwordVisible
              }
            }

            TextField {
              id: codeField
              visible: root.authStage === "code"
              width: parent.width
              enabled: !root.authBusy
              placeholderText: "Verification code"
              foreground: root.contentForeground
              onAccepted: root.submitCode()
            }

            Text {
              textFormat: Text.PlainText
              width: parent.width
              visible: root.authMessage !== ""
              text: root.authMessage
              color: root.authStage === "success" ? Commons.Color.accent : root.contentForeground
              wrapMode: Text.Wrap
              font.family: root.bar ? root.bar.fontFamily : Style.font.family
              font.pixelSize: Style.font.body
            }

            Row {
              spacing: Style.space(6)
              visible: root.authStage !== "success"

              ActionButton {
                label: root.authBusy
                  ? "Please wait…"
                  : (root.authStage === "code" ? "Verify" : "Sign in")
                enabled: !root.authBusy
                onTriggered: {
                  if (root.authStage === "code") root.submitCode()
                  else root.submitAccount()
                }
              }

              ActionButton {
                label: "Cancel"
                enabled: !root.authBusy
                onTriggered: root.cancelAuthentication()
              }
            }
          }
        }

        Rectangle {
          id: cameraRail
          visible: root.backendInstalled && !root.showAuthForm
          width: parent.width
          height: visible ? Style.space(42) : 0
          radius: 0
          color: root.contentSurface

          Row {
            id: cameraTabs
            anchors.left: parent.left
            anchors.leftMargin: Style.space(8)
            anchors.verticalCenter: parent.verticalCenter
            spacing: Style.space(6)

            Text {
              textFormat: Text.PlainText
              anchors.verticalCenter: parent.verticalCenter
              text: "CAMERAS"
              color: root.contentForeground
              font.family: root.bar ? root.bar.fontFamily : Style.font.family
              font.pixelSize: Style.font.body
              font.bold: true
            }

            Repeater {
              model: root.cameras

              Rectangle {
                required property var modelData
                readonly property bool selected: String(modelData.id) === root.selectedCameraId
                width: Math.max(Style.space(82), cameraName.implicitWidth + Style.space(18))
                height: Style.space(30)
                radius: 0
                color: selected ? Commons.Color.accent : "transparent"
                border.width: selected ? 0 : 1
                border.color: Commons.Color.accent

                Text {
                  textFormat: Text.PlainText
                  id: cameraName
                  anchors.centerIn: parent
                  text: String(parent.modelData.name)
                    + (parent.modelData.online === false ? " · OFFLINE" : "")
                  color: parent.selected ? Commons.Color.background : root.contentForeground
                  opacity: parent.modelData.online === false ? 0.62 : 1
                  font.family: root.bar ? root.bar.fontFamily : Style.font.family
                  font.pixelSize: Style.font.body
                  font.bold: true
                }

                MouseArea {
                  anchors.fill: parent
                  cursorShape: Qt.PointingHandCursor
                  onClicked: root.selectCamera(parent.modelData.id)
                }
              }
            }
          }

          Row {
            id: liveStatusControls
            anchors.left: cameraTabs.right
            anchors.leftMargin: Style.space(10)
            anchors.right: cameraActions.left
            anchors.rightMargin: Style.space(8)
            anchors.verticalCenter: parent.verticalCenter
            spacing: Style.space(6)

            PanelActionButton {
              id: soundToggleButton
              visible: root.liveActive || root.eventActive
              iconText: root.soundEnabled ? "\uf028" : "\ueee8"
              tooltipText: root.soundEnabled ? "Mute camera audio" : "Play camera audio"
              foreground: root.soundEnabled ? Commons.Color.accent : root.contentForeground
              hoverColor: Commons.Color.accent
              bordered: true
              size: Style.space(30)
              enabled: root.liveError === "" && root.eventError === ""
              onClicked: root.toggleSound()
            }

            Text {
              textFormat: Text.PlainText
              width: parent.width - (soundToggleButton.visible
                ? soundToggleButton.width + parent.spacing : 0)
              anchors.verticalCenter: parent.verticalCenter
              text: root.eventActive
                ? ("EVENT · " + root.selectedEventSelector)
                : (root.selectedCameraOffline
                  ? "OFFLINE"
                  : (root.liveError !== ""
                    ? "LIVE UNAVAILABLE"
                    : (root.liveLoading ? "STARTING LIVE…" : (root.liveActive ? "● LIVE" : "STATUS UNKNOWN"))))
              color: root.selectedCameraOffline || root.liveError !== ""
                ? root.contentUrgent
                : (root.eventActive ? root.contentForeground : Commons.Color.accent)
              opacity: root.eventActive ? 0.72 : 1
              font.family: root.bar ? root.bar.fontFamily : Style.font.family
              font.pixelSize: Style.font.body
              font.bold: true
              elide: Text.ElideRight
            }
          }

          Row {
            id: cameraActions
            anchors.right: parent.right
            anchors.rightMargin: Style.space(8)
            anchors.verticalCenter: parent.verticalCenter
            spacing: Style.space(6)

            ActionButton {
              visible: root.eventActive
              label: "Back to live"
              onTriggered: root.openSelectedLive()
            }

            ActionButton {
              label: "Events" + (root.selectedNewEventCount > 0
                ? " " + root.selectedNewEventCount : "")
              outlined: root.eventsOpen
              enabled: !!root.selectedCamera
              onTriggered: root.toggleEvents()
            }

            ActionButton {
              label: root.embiggenPending ? "Opening…" : "Embiggen"
              enabled: !!root.selectedCamera && root.liveActive && !root.liveLoading
                && root.liveError === "" && !root.embiggenPending
              onTriggered: root.embiggenSelectedLive()
            }
          }
        }

        Row {
          id: viewerArea
          visible: root.backendInstalled && !root.showAuthForm
          width: parent.width
          height: visible ? Style.space(330) : 0
          spacing: root.eventsOpen ? Style.space(8) : 0

          Rectangle {
            id: videoFrame
            width: parent.width - eventsPanel.width - parent.spacing
            height: parent.height
            radius: 0
            color: root.contentSurface
            clip: true

            Image {
              id: previewImage
              anchors.fill: parent
              source: root.eventActive
                ? root.eventSnapshotUrl(root.eventBySelector(root.selectedEventSelector))
                : root.snapshotUrl(root.selectedCamera)
              fillMode: Image.PreserveAspectCrop
              asynchronous: true
              cache: false
              visible: status === Image.Ready && !liveVideo.hasVideo
            }

            Video {
              id: liveVideo
              anchors.fill: parent
              visible: root.liveActive || root.eventActive
              autoPlay: false
              muted: !root.soundEnabled
              fillMode: VideoOutput.PreserveAspectCrop
              onPlaying: {
                if (root.eventActive) {
                  if (root.eventPlaybackSelector !== root.selectedEventSelector) return
                  playbackStartTimeout.stop()
                  eventPlaybackRetry.stop()
                  root.eventLoading = false
                  root.eventStreamStarting = false
                  root.eventError = ""
                  root.captureSelectedEventThumbnail()
                } else {
                  playbackStartTimeout.stop()
                  root.liveLoading = false
                  root.liveError = ""
                }
              }
              onErrorOccurred: function(error, errorString) {
                if (root.eventActive) {
                  if (root.eventPlaybackSelector !== root.selectedEventSelector) return
                  root.retryOrFailSelectedEvent(errorString)
                } else {
                  playbackStartTimeout.stop()
                  root.liveLoading = false
                  root.liveError = String(errorString || "Live video is unavailable.")
                }
              }
            }

            Text {
              textFormat: Text.PlainText
              anchors.centerIn: parent
              visible: root.liveActive || root.eventActive
                ? (root.liveLoading || root.eventLoading || root.liveError !== ""
                  || root.eventError !== "" || !liveVideo.hasVideo)
                : (root.selectedCameraOffline || root.liveError !== ""
                  || !root.selectedCamera || previewImage.status !== Image.Ready)
              text: root.liveActive || root.eventActive
                ? root.playbackStatusText()
                : (root.selectedCameraOffline
                  ? String(root.selectedCamera.name) + " is offline."
                  : (root.liveError !== ""
                    ? root.liveError
                    : (root.selectedCamera ? "Starting live video…" : "No cameras discovered")))
              color: root.contentForeground
              opacity: 0.72
              font.family: root.bar ? root.bar.fontFamily : Style.font.family
              font.pixelSize: Style.font.body
              wrapMode: Text.Wrap
              horizontalAlignment: Text.AlignHCenter
              width: parent.width - Style.space(32)
            }

          }

          Rectangle {
            id: eventsPanel
            visible: root.eventsOpen
            width: visible ? Math.min(Style.space(238), viewerArea.width * 0.38) : 0
            height: parent.height
            radius: 0
            color: root.contentSurface
            border.width: 1
            border.color: Commons.Color.accent

            Row {
              id: eventsHeader
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.top: parent.top
              anchors.margins: Style.space(8)
              spacing: Style.space(6)

              Text {
                textFormat: Text.PlainText
                width: parent.width - closeEvents.width - parent.spacing
                anchors.verticalCenter: parent.verticalCenter
                text: "RECENT EVENTS"
                color: root.contentForeground
                font.family: root.bar ? root.bar.fontFamily : Style.font.family
                font.pixelSize: Style.font.body
                font.bold: true
              }

              ActionButton {
                id: closeEvents
                label: "Close"
                outlined: true
                onTriggered: root.eventsOpen = false
              }
            }

            Text {
              textFormat: Text.PlainText
              anchors.centerIn: parent
              visible: root.selectedEvents.length === 0
              width: parent.width - Style.space(24)
              text: "No recent events yet"
              color: root.contentForeground
              opacity: 0.65
              horizontalAlignment: Text.AlignHCenter
              font.family: root.bar ? root.bar.fontFamily : Style.font.family
              font.pixelSize: Style.font.body
            }

            Flickable {
              visible: root.selectedEvents.length > 0
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.top: eventsHeader.bottom
              anchors.bottom: parent.bottom
              anchors.margins: Style.space(8)
              clip: true
              contentHeight: eventList.implicitHeight

              Column {
                id: eventList
                width: parent.width
                spacing: Style.space(6)

                Repeater {
                  model: root.selectedEvents

                  Rectangle {
                    required property var modelData
                    readonly property bool selected: String(modelData.selector) === root.selectedEventSelector
                    width: eventList.width
                    height: Style.space(76)
                    radius: 0
                    color: selected ? Util.alpha(Commons.Color.accent, 0.12) : "transparent"
                    border.width: 1
                    border.color: selected ? Commons.Color.accent : Util.alpha(root.contentForeground, 0.22)

                    Image {
                      id: eventThumbnail
                      anchors.left: parent.left
                      anchors.top: parent.top
                      anchors.bottom: parent.bottom
                      anchors.margins: Style.space(5)
                      width: Style.space(70)
                      source: root.eventSnapshotUrl(parent.modelData)
                      fillMode: Image.PreserveAspectCrop
                      asynchronous: true
                      cache: false
                    }

                    Column {
                      anchors.left: eventThumbnail.right
                      anchors.leftMargin: Style.space(7)
                      anchors.right: parent.right
                      anchors.rightMargin: Style.space(5)
                      anchors.top: parent.top
                      anchors.topMargin: Style.space(7)
                      spacing: Style.space(3)

                      Text {
                        textFormat: Text.PlainText
                        width: parent.width
                        text: root.eventTitle(modelData)
                        color: root.contentForeground
                        font.family: root.bar ? root.bar.fontFamily : Style.font.family
                        font.pixelSize: Style.font.body
                        font.bold: true
                      }

                      Text {
                        textFormat: Text.PlainText
                        width: parent.width
                        text: root.eventTime(modelData)
                        color: Commons.Color.accent
                        font.family: root.bar ? root.bar.fontFamily : Style.font.family
                        font.pixelSize: Style.font.body
                        opacity: 0.78
                        elide: Text.ElideRight
                      }

                      ActionButton {
                        label: selected ? "Playing" : "View event"
                        outlined: selected
                        enabled: !selected
                        onTriggered: root.openSelectedEvent(modelData.selector)
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  component ActionButton: Rectangle {
    id: action
    property string label: ""
    property bool enabled: true
    property bool outlined: false
    signal triggered()

    width: actionText.implicitWidth + Style.space(18)
    height: Style.space(30)
    radius: 0
    color: enabled
      ? (outlined ? "transparent" : Commons.Color.accent)
      : root.contentSurface
    border.width: outlined ? 1 : 0
    border.color: Commons.Color.accent
    opacity: enabled ? 1 : 0.45

    Text {
      textFormat: Text.PlainText
      id: actionText
      anchors.centerIn: parent
      text: action.label
      color: action.enabled
        ? (action.outlined ? root.contentForeground : Commons.Color.background)
        : Commons.Color.foreground
      font.family: root.bar ? root.bar.fontFamily : Style.font.family
      font.pixelSize: Style.font.body
      font.bold: true
    }

    MouseArea {
      anchors.fill: parent
      enabled: action.enabled
      cursorShape: Qt.PointingHandCursor
      onClicked: action.triggered()
    }
  }
}
