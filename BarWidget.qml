import QtQuick
import Quickshell
import qs.Commons
import qs.Commons as Commons
import qs.Ui

BarWidget {
  id: root
  moduleName: "bitshaker.ring-cam"

  readonly property bool opened: panelLoader.item
    ? panelLoader.item.opened === true
    : false
  readonly property bool popoutSwitchClosing: panelLoader.item
    ? panelLoader.item.popoutSwitchClosing === true
    : false

  function open(payloadJson) {
    if (panelLoader.item) panelLoader.item.open(payloadJson || "{}")
  }

  // Generic shell summon calls a bar widget's open() without its payload.
  Commons.ShellIpc {
    target: root.moduleName

    function openEvent(cameraId: string, eventId: string): void {
      if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(cameraId) || !/^[a-zA-Z0-9_-]{1,128}$/.test(eventId)) return
      var bar = root.bar
      var widget = bar && typeof bar.findPanelWidget === "function"
        ? bar.findPanelWidget(root.moduleName) : root
      if (widget) widget.open(JSON.stringify({ cameraId: cameraId, eventId: eventId }))
    }
  }

  function close() {
    if (panelLoader.item) panelLoader.item.close()
  }

  function toggle() {
    if (panelLoader.item) panelLoader.item.toggle()
  }

  function closeForPopoutSwitch() {
    if (panelLoader.item) panelLoader.item.closeForPopoutSwitch()
  }

  function injectPanel() {
    if (!panelLoader.item) return
    panelLoader.item.bar = root.bar
    panelLoader.item.anchorItem = button
    panelLoader.item.hostWidget = root
  }

  implicitWidth: root.vertical ? root.barSize : button.implicitWidth
  implicitHeight: root.vertical ? button.implicitHeight : root.barSize

  onBarChanged: injectPanel()

  Loader {
    id: panelLoader
    active: true
    source: Qt.resolvedUrl("Panel.qml")
    visible: false
    onLoaded: {
      root.injectPanel()
      Qt.callLater(root.injectPanel)
    }
  }

  BarIconButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: "\uf030"
    slotSize: Style.bar.statusSlot
    tooltipText: panelLoader.item
      ? panelLoader.item.barTooltip
      : "Ring Cameras"

    onPressed: function(buttonCode) {
      if (buttonCode === Qt.LeftButton) root.toggle()
      else if (buttonCode === Qt.MiddleButton && panelLoader.item)
        panelLoader.item.openAllLive()
      else if (buttonCode === Qt.RightButton && panelLoader.item)
        panelLoader.item.reloadState()
    }

    Rectangle {
      visible: panelLoader.item && panelLoader.item.hasRecentEvent
      width: Style.space(6)
      height: width
      radius: width / 2
      color: Commons.Color.accent
      anchors.right: parent.right
      anchors.top: parent.top
      anchors.rightMargin: Style.space(3)
      anchors.topMargin: Style.space(3)
    }
  }
}
