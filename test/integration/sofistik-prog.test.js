const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const packageRoot = path.join(__dirname, "../..");

describe("SOFiSTiK program switching in the outline", () => {
  let tree, editor;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    const pkg = await lumine.packages.activatePackage(packageRoot);
    tree = pkg.mainModule.getNavigationTree();
    globalThis.attachToDOM(tree.element);
    editor = lumine.workspace.buildTextEditor();
    editor.setText("  +PrOg aqua urs:1\nEND\n-PROG ase urs:2\nEND");
  });

  afterEach(async () => {
    editor.destroy();
    lumine.config.unset("navigation-panel.sofistik.icons");
    await lumine.packages.deactivatePackage("navigation-panel");
  });

  async function showPrograms(icons = true) {
    lumine.config.set("navigation-panel.sofistik.icons", icons);
    const { ScannerSofistik } = require("../../lib/scanner-sofistik");
    const { presentHeaders } = require("../../lib/editor-snapshot");
    const headers = await new ScannerSofistik(editor.getBuffer()).getHeaders();
    tree.update(presentHeaders(headers, editor), { instant: true });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    tree.focusHeaderList();
  }

  function pressSpace(target = tree.refs.navigationScroller) {
    const event = new KeyboardEvent("keydown", {
      key: " ",
      code: "Space",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, "target", { value: target });
    lumine.keymaps.handleKeyboardEvent(event);
    return event;
  }

  it("toggles the selected program repeatedly without waiting for a rescan", async () => {
    await showPrograms();
    lumine.commands.dispatch(tree.element, "navigation-panel:select-next-header");
    assert.equal(pressSpace().defaultPrevented, true);
    assert.equal(editor.lineTextForBufferRow(0), "  -PrOg aqua urs:1");
    assert.equal(editor.lineTextForBufferRow(2), "-PROG ase urs:2");
    assert.ok(
      tree.element.querySelector(".sofistik-navi-icon").classList.contains("status-removed"),
    );
    pressSpace();
    assert.equal(editor.lineTextForBufferRow(0), "  +PrOg aqua urs:1");
    assert.equal(document.activeElement, tree.refs.navigationScroller);
    lumine.commands.dispatch(tree.element, "navigation-panel:select-next-header");
    pressSpace();
    assert.equal(editor.lineTextForBufferRow(2), "+PROG ase urs:2");
  });

  it("works when program icons are hidden", async () => {
    await showPrograms(false);
    assert.equal(tree.element.querySelector(".sofistik-navi-icon"), null);
    pressSpace();
    assert.equal(editor.lineTextForBufferRow(0), "  -PrOg aqua urs:1");
  });

  it("toggles chapter icons independently and preserves the rest of each line", async () => {
    editor.setText("!+!chapter First\n!-!chapter Last");
    await showPrograms();
    const [first, last] = tree.element.querySelectorAll(".sofistik-navi-icon");
    first.click();
    assert.ok(first.classList.contains("icon-fold"));
    last.click();
    assert.ok(last.classList.contains("icon-unfold"));
    assert.equal(editor.getText(), "!-!chapter First\n!+!chapter Last");
    first.click();
    assert.equal(editor.getText(), "!+!chapter First\n!+!chapter Last");
  });

  it("ignores stale callbacks when another directive replaces the original", async () => {
    editor.setText("!+!chapter First\n  +PROG aqua");
    const { ScannerSofistik } = require("../../lib/scanner-sofistik");
    const { bindSofistikActions } = require("../../lib/sofistik-actions");
    const [raw] = await new ScannerSofistik(editor.getBuffer()).getHeaders();
    const chapter = { ...raw };
    const program = { ...raw.children[0] };
    bindSofistikActions(chapter, editor, true);
    bindSofistikActions(program, editor, false);
    const replacement = "!+!chapter Other\n  +PROG ase";
    editor.setText(replacement);
    const icon = {};
    chapter.display.props.on.click({ currentTarget: icon });
    program.toggleProg();
    assert.equal(editor.getText(), replacement);
    assert.equal(icon.className, undefined);
    assert.equal(raw.display, undefined);
    assert.equal(raw.children[0].toggleProg, undefined);
  });

  it("does not report navigation while editing the selected program", async (t) => {
    await showPrograms();
    lumine.commands.dispatch(tree.element, "navigation-panel:select-next-header");
    const reveal = t.mock.method(lumine.scrollbars, "reveal", () => {});
    pressSpace();
    assert.equal(editor.lineTextForBufferRow(0), "  -PrOg aqua urs:1");
    pressSpace();
    assert.equal(editor.lineTextForBufferRow(0), "  +PrOg aqua urs:1");
    assert.equal(reveal.mock.callCount(), 0);
  });

  it("leaves Space available for text input in the search field", async () => {
    await showPrograms();
    tree.focusSearch();
    assert.equal(pressSpace(tree.refs.searchEditor.element).defaultPrevented, false);
    assert.equal(editor.lineTextForBufferRow(0), "  +PrOg aqua urs:1");
  });
});
