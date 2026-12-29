const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

describe("Navigation panel scroll position across dock visibility", () => {
  let editor, main, tree;
  beforeEach(async () => {
    const workspace = lumine.workspace.getElement();
    workspace.style.cssText = "width:1100px;height:500px";
    globalThis.attachToDOM(workspace);
    const grammar = await lumine.packages.activatePackage("language-javascript");
    await grammar.resourceLoadPromise;
    main = (await lumine.packages.activatePackage(path.resolve(__dirname, "../.."))).mainModule;
    lumine.config.set("navigation-panel.panel.textWrap", false);
    editor = await lumine.workspace.open();
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.js"));
    editor.setSoftWrapped(false);
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("navigation-panel");
    editor?.destroy();
  });

  async function prepare(count, trace) {
    lumine.config.set("navigation-panel.panel.traceVisible", trace);
    editor.setText(
      Array.from({ length: count }, (_, n) => `//$// Heading ${n} ${"text ".repeat(20)}`).join(
        "\n",
      ),
    );
    editor.setCursorBufferPosition([count - 10, 0]);
    await editor.whenGrammarSettled();
    tree = main.open({ location: "right", focus: false });
    const port = tree.refs.navigationScroller;
    port.style.cssText = "width:190px;height:180px;flex:none;overflow:auto";
    await waitForFrames(
      () =>
        main.headers?.length === count &&
        !tree.initializing &&
        !tree.scrollFrame.pending &&
        port.scrollHeight > 1000,
    );
    for (let i = 0; i < 4; i++) await frame();
    port.scrollTop = 492;
    port.scrollLeft = 35;
    for (let i = 0; i < 3; i++) await frame();
    assert.ok(port.scrollTop > 400);
    assert.ok(port.scrollLeft > 0);
    return port;
  }

  for (const count of [96, 512]) {
    for (const trace of [false, true]) {
      it(`preserves a manual position in ${count} headers with viewport tracing ${trace}`, async () => {
        const port = await prepare(count, trace);
        const dock = lumine.workspace.paneContainerForItem(tree);
        const pane = lumine.workspace.paneForItem(tree);
        const offsets = [port.scrollTop, port.scrollLeft];
        const cursor = editor.getCursorBufferPosition();
        for (const route of ["dock", "tab", "command"]) {
          if (route === "tab")
            pane.activateItem({
              element: document.createElement("div"),
              getTitle: () => "Other panel",
              getAllowedLocations: () => ["left", "right"],
            });
          else dock.hide();
          await frame();
          port.style.height = route === "tab" ? "200px" : "220px";
          await frame();
          if (route === "tab") pane.activateItem(tree);
          else if (route === "command") main.open({ focus: false });
          else dock.show();
          for (let i = 0; i < 5; i++) {
            await frame();
            assert.deepEqual([port.scrollTop, port.scrollLeft], offsets, `${route} frame ${i}`);
          }
          assert.ok(cursor.isEqual(editor.getCursorBufferPosition()));
        }
        dock.hide();
        editor.setCursorBufferPosition([1, 0]);
        await frame();
        dock.show();
        await waitForFrames(
          () =>
            port.scrollTop < offsets[0] &&
            tree.element
              .querySelector(".navigation-block.current")
              ?.textContent.includes("Heading 1 "),
        );
        assert.equal(editor.getCursorBufferPosition().row, 1);
      });
    }
  }

  it("follows the editor viewport if it moved behind the dock without a cursor change", async () => {
    const port = await prepare(96, true);
    const dock = lumine.workspace.paneContainerForItem(tree);
    const cursor = editor.getCursorBufferPosition();
    const view = editor.getElement();
    assert.ok(view.getScrollTop() > 0);
    dock.hide();
    view.setScrollTop(0);
    await frame();
    await frame();
    dock.show();
    await waitForFrames(() => port.scrollTop < 100);
    assert.ok(editor.getCursorBufferPosition().isEqual(cursor));
  });

  it("allows keyboard navigation to take over a manually scrolled list after a return", async () => {
    const port = await prepare(512, false);
    const dock = lumine.workspace.paneContainerForItem(tree);
    dock.hide();
    dock.show();
    await frame();
    const cursor = editor.getCursorBufferPosition();
    await lumine.commands.dispatch(port, "navigation-panel:select-next-header");
    await waitForFrames(() => !tree.scrollFrame.pending && port.scrollTop > 1000);
    assert.ok(
      tree.element
        .querySelector(".navigation-block.selected")
        ?.textContent.includes("Heading 503 "),
    );
    assert.ok(editor.getCursorBufferPosition().isEqual(cursor));
  });
});
