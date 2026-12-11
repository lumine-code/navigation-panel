const etch = require("@lumine-code/etch");
const { boundedLine } = require("./scanner-abstract");

function iconClass(kind, sign) {
  const base = "navigation-icon sofistik-navi-icon";
  if (kind === "chapter") {
    if (sign === "+") return base + " icon-unfold";
    if (sign === "-") return base + " icon-fold";
    return base + " icon-info";
  }
  if (sign === "+") return base + " status-added icon-diff-added";
  if (sign === "-") return base + " status-removed icon-diff-removed";
  return base + " status-modified icon-diff-modified";
}

// Only the active presentation owns callbacks and mutable Etch nodes. Keep a
// shared immutable snapshot so even a long directive needn't be copied into
// the cache. Read its bounded row only when the user requests a change.
function bindSofistikActions(
  header,
  editor,
  showIcons = lumine.config.get("navigation-panel.sofistik.icons"),
  source = editor.getBuffer().getTextSnapshot(),
) {
  const { kind, sign, column } = header.sofistik;
  const { row } = header.startPoint;
  const toggle = (icon) => {
    if (editor.isDestroyed() || (sign !== "+" && sign !== "-")) return;
    const before = boundedLine(source, row);
    const current = boundedLine(editor.getBuffer().getTextSnapshot(), row);
    // Allow repeated toggles before the next scan, but never edit a directive
    // that replaced the one bound to this action.
    if (
      !before ||
      !current ||
      before[column] !== sign ||
      (current[column] !== "+" && current[column] !== "-") ||
      before.slice(0, column) !== current.slice(0, column) ||
      before.slice(column + 1) !== current.slice(column + 1)
    )
      return;
    const next = current[column] === "+" ? "-" : "+";
    editor.setTextInBufferRange(
      [
        [row, column],
        [row, column + 1],
      ],
      next,
    );
    if (icon) icon.className = iconClass(kind, next);
  };
  if (kind === "program") header.toggleProg = toggle;
  if (showIcons) {
    header.iconClass = iconClass(kind, sign);
    header.display = etch.dom("div", {
      class: header.iconClass,
      on: { click: (event) => toggle(event.currentTarget) },
    });
  }
}

module.exports = { bindSofistikActions };
