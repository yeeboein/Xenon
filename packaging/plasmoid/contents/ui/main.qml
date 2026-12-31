// Shows whether Claude is working, from the status file Xenon writes.
import QtQuick
import QtQuick.Layouts
import org.kde.plasma.plasmoid
import org.kde.plasma.components as PlasmaComponents
import org.kde.plasma.plasma5support as P5Support

PlasmoidItem {
    id: root
    property var status: ({ text: "Xenon", tooltip: "Not running", "class": "idle" })
    preferredRepresentation: compactRepresentation
    toolTipMainText: "Xenon"
    toolTipSubText: status.tooltip

    P5Support.DataSource {
        engine: "executable"
        interval: 3000
        connectedSources: ["cat \"$XDG_RUNTIME_DIR/xenon/status.json\" 2>/dev/null"]
        onNewData: (source, data) => {
            try { root.status = JSON.parse(data.stdout) }
            catch (e) { root.status = { text: "Xenon", tooltip: "Not running", "class": "idle" } }
        }
    }

    P5Support.DataSource {
        id: launcher
        engine: "executable"
        onNewData: (source) => disconnectSource(source)
    }

    compactRepresentation: PlasmaComponents.ToolButton {
        Layout.minimumWidth: implicitWidth
        icon.name: "xenon"
        text: root.status.text
        display: PlasmaComponents.AbstractButton.TextBesideIcon
        highlighted: root.status["class"] === "waiting"
        onClicked: launcher.connectSource("xenon")
    }
}
