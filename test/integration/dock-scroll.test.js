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

  it("cancels preparation and ranking when a dock closes, then resumes only the last search", async (t) => {
    const port = await prepare(512, false);
    const dock = lumine.workspace.paneContainerForItem(tree);
    const search = tree.refs.searchEditor;
    const prepareCandidates = t.mock.method(lumine.tools.fuzzyMatcher, "setCandidates");
    const pending = t.mock.method(window, "requestIdleCallback", () => 10);
    const cancel = t.mock.method(window, "cancelIdleCallback", () => {});
    try {
      tree.focusSearch();
      assert.ok(tree.preparation, "Search focus schedules idle work");
      const callback = pending.mock.calls.at(-1).arguments[0];
      dock.hide();
      assert.ok(cancel.mock.callCount() > 0);
      callback({ timeRemaining: () => 20 });
      assert.equal(prepareCandidates.mock.callCount(), 0);
    } finally {
      pending.mock.restore();
      cancel.mock.restore();
    }

    dock.show();
    await frame();
    prepareCandidates.mock.resetCalls();
    search.setText("Heading");
    assert.ok(tree.ranking);
    dock.hide();
    search.setText("501");
    await frame();
    assert.equal(prepareCandidates.mock.callCount(), 0);
    assert.equal(tree.ranking, null);
    dock.show();
    await waitForFrames(() => tree.searches?.length === 1 && !tree.rowsSuspended, {
      description: "last search after showing the panel",
    });
    assert.equal(port.querySelector(".character-match")?.textContent, "501");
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

  it("keeps the previous paint if the dock closes between ranking and the queued write", async (t) => {
    const port = await prepare(512, false);
    const dock = lumine.workspace.paneContainerForItem(tree);
    const search = tree.refs.searchEditor;
    const scheduled = tree.queueView.bind(tree);
    const row = port.querySelector(".navigation-block");
    const render = t.mock.method(tree, "render");
    const filter = t.mock.method(tree, "filter");
    const project = t.mock.method(tree.headerWindow, "project");
    const hide = t.mock.method(tree, "queueView", (source) => {
      const done = scheduled(source);
      if (source?.query === "501") dock.hide();
      return done;
    });
    search.setText("501");
    await waitForFrames(() => !tree.dockVisible, { description: "hide after ranking" });
    hide.mock.restore();
    await frame();
    assert.ok(port.contains(row), "Retain the previous window");
    assert.equal(render.mock.callCount(), 0);
    assert.equal(filter.mock.callCount(), 0);
    assert.equal(project.mock.callCount(), 0);
    search.setText("502");
    dock.show();
    await waitForFrames(() => port.querySelector(".character-match")?.textContent === "502", {
      description: "latest result after a cancelled write",
    });
    assert.equal(render.mock.callCount(), 1);
    assert.equal(filter.mock.callCount(), 1);
    assert.equal(tree.rowsSuspended, false);
  });

  it("coalesces a cleared search and filters across a same-frame dock return", async (t) => {
    const port = await prepare(512, false);
    const dock = lumine.workspace.paneContainerForItem(tree);
    const search = tree.refs.searchEditor;
    search.setText("501");
    await waitForFrames(() => tree.searches?.length === 1);
    const row = port.querySelector(".navigation-block");
    const render = t.mock.method(tree, "render");
    const filter = t.mock.method(tree, "filter");
    search.setText("");
    tree.categoriesChange(["warning"], false);
    dock.hide();
    await frame();
    assert.ok(port.contains(row), "Retain the old search while hidden");
    assert.equal(render.mock.callCount(), 0);
    assert.equal(filter.mock.callCount(), 0);
    dock.show();
    dock.hide();
    dock.show();
    await waitForFrames(() => tree.headerWindow?.viewport.items.length === 512, {
      description: "unfiltered rows after a same-frame return",
    });
    assert.equal(render.mock.callCount(), 1);
    assert.equal(filter.mock.callCount(), 1);
    assert.equal(tree.rowsSuspended, false);
  });

  it("retires the queued projection before a synchronous snapshot and reports view failures", async (t) => {
    await prepare(96, false);
    const original = main.headers;
    const render = t.mock.method(tree, "render");
    const queued = tree.update(original.slice(0, 3));
    tree.categoriesChange(["info"], false);
    tree.update(original, { instant: true, synchronous: true });
    assert.ok(tree.headers === original, "Commit a synchronous snapshot immediately");
    await queued;
    assert.equal(render.mock.callCount(), 1);
    render.mock.restore();
    for (const phase of ["render", "scrollToCurrent"]) {
      const failure = t.mock.method(tree, phase, () => {
        throw new Error("failed " + phase);
      });
      await assert.rejects(tree.update(original), new RegExp("failed " + phase));
      failure.mock.restore();
    }
    await tree.update(original);
    assert.equal(tree.rowsSuspended, false);
  });
});
