const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("cached text editor navigation across tabs", () => {
  let main, tree, first, second, grammar;

  async function setSource(editor, text, row) {
    const stopped = new Promise((resolve) => {
      const observation = editor.onDidStopChanging(() => {
        observation.dispose();
        resolve();
      });
    });
    editor.setText(text);
    editor.setCursorBufferPosition([row, 0], { autoscroll: false });
    await editor.getBuffer().getLanguageMode().ready;
    await stopped;
  }

  function source(prefix) {
    return [
      `//$// ${prefix} first`,
      `//$$// ${prefix} first child`,
      ...Array(38).fill("// body"),
      `//$// ${prefix} second`,
      `//$$// ${prefix} second child`,
      ...Array(10).fill("// body"),
    ].join("\n");
  }

  async function waitForItem(editor) {
    await conditionPromise(
      () =>
        main.editor === editor &&
        main.headers?.length === 2 &&
        !main.builtinEditorAdapter.activeObserver?.isUpdating &&
        !tree.initializing &&
        tree.element.querySelectorAll(".navigation-block").length === 4,
      "settled tab outline",
    );
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await flushMicrotasks();
  }

  async function activate(editor) {
    const pane = lumine.workspace.paneForItem(editor);
    pane.activateItem(editor);
    pane.activate();
    await waitForItem(editor);
  }

  function work(t) {
    const { ScannerAbstract } = require("../../lib/scanner-abstract");
    return {
      scan: t.mock.method(ScannerAbstract.prototype, "getHeaders"),
      build: t.mock.method(main.adapterManager, "buildHeaders"),
      render: t.mock.method(tree, "update"),
      filter: t.mock.method(tree, "filter"),
    };
  }

  beforeEach(async (t) => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    lumine.config.set("navigation-panel.panel.visibility", 1);
    main = (await lumine.packages.activatePackage(path.resolve(__dirname, "../.."))).mainModule;
    const grammarPackage = await lumine.packages.activatePackage("language-javascript");
    await grammarPackage.resourceLoadPromise;
    grammar = lumine.grammars.grammarForScopeName("source.js");
    first = await lumine.workspace.open();
    first.setGrammar(grammar);
    t.mock.method(first, "getVisibleRowRange", globalThis.mockResult.value([0, 10]));
    await setSource(first, source("A"), 1);
    main.open();
    tree = main.navigationTree;
    await waitForItem(first);
    second = await lumine.workspace.open();
    second.setGrammar(grammar);
    t.mock.method(second, "getVisibleRowRange", globalThis.mockResult.value([40, 50]));
    await setSource(second, source("B"), 41);
    await waitForItem(second);
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("navigation-panel");
    first?.destroy();
    second?.destroy();
  });

  it("follows the latest outline on direct tab and dock reveals", async (t) => {
    const pane = lumine.workspace.paneForItem(tree);
    const dock = lumine.workspace.paneContainerForItem(tree);
    const other = {
      element: document.createElement("section"),
      getTitle: () => "Other panel",
      getAllowedLocations: () => ["left", "right"],
      canCopy: () => false,
    };
    const follow = t.mock.method(tree, "scrollToElement");
    const refresh = t.mock.method(main.builtinEditorAdapter, "refreshVisible");
    const trace = () => main.builtinEditorAdapter.traceVisible();
    assert.ok(trace());
    tree.scrollFrame.schedule(window, t.mock.fn());
    pane.activateItem(other);
    assert.equal(tree.scrollFrame.pending, false);
    assert.equal(trace(), false);
    await activate(first);
    assert.equal(main.headers[0].text, "A first");
    assert.equal(follow.mock.callCount(), 0);

    // Hide the dock before its queued reveal can read the previous source.
    pane.activateItem(tree);
    assert.ok(trace());
    dock.hide();
    assert.equal(trace(), false);
    await activate(second);
    assert.equal(main.headers[0].text, "B first");
    assert.equal(follow.mock.callCount(), 0);
    assert.equal(refresh.mock.callCount(), 0);

    dock.show();
    await conditionPromise(() => follow.mock.callCount() > 0, "follow after dock reveal");
    assert.equal(refresh.mock.callCount(), 1);
    assert.ok(follow.mock.calls.at(-1).arguments[0].textContent.includes("B second"));
    pane.activateItem(other);
    follow.mock.resetCalls();
    await activate(first);
    assert.equal(follow.mock.callCount(), 0);
    pane.activateItem(tree);
    await conditionPromise(() => follow.mock.callCount() > 0, "follow after tab reveal");
    assert.equal(refresh.mock.callCount(), 2);
    assert.ok(follow.mock.calls.at(-1).arguments[0].textContent.includes("A first"));
    assert.ok(lumine.workspace.getCenter().getActivePaneItem() === first);
  });

  it("returns to unchanged tabs without rescanning and reconciles live cursor and viewport state", async (t) => {
    const calls = work(t);
    const ids = () => main.headers.flatMap((header) => [header.id, header.children[0].id]);
    const secondIds = ids();
    assert.equal(new Set(secondIds).size, 4);
    first.setCursorBufferPosition([41, 0], { autoscroll: false });
    first.getVisibleRowRange.mock.mockImplementation(globalThis.mockResult.value([40, 50]));
    await activate(first);
    const firstIds = ids();
    await activate(second);
    assert.deepEqual(ids(), secondIds);
    await activate(first);
    assert.deepEqual(ids(), firstIds);

    assert.equal(calls.scan.mock.callCount(), 0);
    assert.equal(calls.build.mock.callCount(), 3);
    assert.equal(calls.render.mock.callCount(), 3);
    assert.equal(main.headers[0].text, "A first");
    assert.equal(main.headers[0].children[0].currentCount, 0);
    assert.equal(main.headers[1].children[0].currentCount, 1);
    assert.equal(main.headers[1].children[0].visibility, 1);
    assert.ok(
      tree.element
        .querySelector(".navigation-block.current")
        .textContent.includes("A second child"),
    );
  });

  it("publishes the latest model without patching or filtering a background tree", async (t) => {
    const pane = lumine.workspace.paneForItem(tree);
    const other = {
      element: document.createElement("section"),
      getTitle: () => "Other panel",
      getAllowedLocations: () => ["left", "right"],
      canCopy: () => false,
    };
    pane.activateItem(other);
    const render = t.mock.method(tree, "render");
    const filter = t.mock.method(tree, "filter");
    const publications = [];
    const observation = main.onDidUpdateHeaders((editor) => publications.push(editor));
    try {
      for (const editor of [first, second, first]) {
        lumine.workspace.paneForItem(editor).activateItem(editor);
        await waitForFrames(() => main.editor === editor && !tree.initializing);
      }
      assert.deepEqual(publications, [first, second, first]);
      assert.equal(render.mock.callCount(), 0);
      assert.equal(filter.mock.callCount(), 0);
      assert.equal(main.headers[0].text, "A first");
      pane.activateItem(tree);
      await waitForFrames(() =>
        tree.element
          .querySelector(".navigation-block.current")
          ?.textContent.includes("A first child"),
      );
      assert.equal(tree.rowsSuspended, false);
      assert.equal(render.mock.callCount(), 1);
      assert.equal(filter.mock.callCount(), 1);
    } finally {
      observation.dispose();
    }
  });

  it("keeps an already active observation when asked to subscribe to that item again", async (t) => {
    const calls = work(t);
    const observer = main.builtinEditorAdapter.activeObserver;
    const headers = main.headers;
    const rows = [...tree.element.querySelectorAll(".navigation-block")];
    for (let index = 0; index < 3; index++) main.subscribeToItem(second);
    await flushMicrotasks();

    assert.equal(main.builtinEditorAdapter.activeObserver, observer);
    assert.equal(main.headers, headers);
    assert.deepEqual([...tree.element.querySelectorAll(".navigation-block")], rows);
    for (const spy of Object.values(calls)) assert.equal(spy.mock.callCount(), 0);
  });

  it("reuses shared-buffer rows and retargets retained navigation callbacks to the focused split", async (t) => {
    await activate(first);
    const pane = lumine.workspace.paneForItem(first);
    const copied = await lumine.workspace.copyPaneItem(first, {
      sourcePane: pane,
      splitDirection: "right",
    });
    const split = copied.pane.getActiveItem();
    t.mock.method(split, "getVisibleRowRange", globalThis.mockResult.value([40, 50]));
    split.setCursorBufferPosition([41, 0], { autoscroll: false });
    await waitForItem(split);
    const calls = work(t);
    const headers = main.headers;
    const retainedNavigate = headers[0].navigate;
    const rows = [...tree.element.querySelectorAll(".navigation-block")];
    const publications = [];
    const observation = main.onDidUpdateHeaders((editor) => publications.push(editor));
    try {
      for (const editor of [first, split, first]) {
        await activate(editor);
        assert.equal(main.headers, headers);
        assert.equal(main.headers[0].editor, editor);
        assert.deepEqual([...tree.element.querySelectorAll(".navigation-block")], rows);
      }
      for (const spy of Object.values(calls)) assert.equal(spy.mock.callCount(), 0);
      assert.deepEqual(publications, [first, split, first]);
      const inactivePosition = split.getCursorBufferPosition();
      await retainedNavigate({ focus: false });
      assert.deepEqual(first.getCursorBufferPosition().serialize(), [0, 0]);
      assert.deepEqual(split.getCursorBufferPosition(), inactivePosition);
    } finally {
      observation.dispose();
      split.destroy();
    }
  });

  it("keeps measured rows through a redraw and a hidden switch between shared splits", async () => {
    lumine.workspace.getElement().style.cssText = "width:1100px;height:560px";
    lumine.config.set("navigation-panel.panel.traceVisible", false);
    tree.textWrap = true;
    const port = tree.refs.navigationScroller;
    port.style.cssText = "position:relative;width:180px;height:220px;flex:none;overflow:auto";
    const target = 300;
    const lines = Array.from(
      { length: 512 },
      (_, index) => `//$// Section ${index}${" long title".repeat(4 + (index % 3))}`,
    );
    await setSource(second, lines.join("\n"), target);
    await waitForFrames(() => tree.headerWindow?.viewport.items.length === lines.length, {
      description: "windowed outline of the shared document",
    });
    const pane = lumine.workspace.paneForItem(second);
    const copied = await lumine.workspace.copyPaneItem(second, {
      sourcePane: pane,
      splitDirection: "right",
    });
    const split = copied.pane.getActiveItem();
    try {
      split.setCursorBufferPosition([target, 0], { autoscroll: false });
      await waitForFrames(
        () => main.editor === split && !tree.initializing && !tree.scrollFrame.pending,
        {
          description: "active copy of the shared buffer",
        },
      );
      const { viewport } = tree.headerWindow;
      assert.ok(port.clientHeight >= 200 && port.clientWidth > 100, "Sized outline viewport");
      const row = viewport.reveal(target);
      port.scrollTop = row.offsetTop - 65;
      await waitForFrames(() => viewport.geometry.size(target) > viewport.estimate, {
        description: "wrapped current heading measured",
      });
      const geometry = viewport.geometry;
      const offset = () => row.getBoundingClientRect().top - port.getBoundingClientRect().top;
      const initial = offset();
      assert.ok(
        port.scrollTop > 1000 && initial > 35 && initial < 170,
        "Current row inside the scroll window",
      );
      const dock = lumine.workspace.paneContainerForItem(tree);
      for (const [next, hidden] of [
        [pane, false],
        [copied.pane, true],
      ]) {
        if (hidden) dock.hide();
        next.activate();
        await waitForFrames(() => main.editor === next.getActiveItem() && !tree.initializing, {
          description: "switched split with the same outline",
        });
        if (hidden) dock.show();
        else await tree.update(main.headers, { instant: true });
        for (let frame = 0; frame < 3; frame++) {
          await new Promise(requestAnimationFrame);
          assert.ok(tree.headerWindow.viewport.geometry === geometry, "Retain measured heights");
          assert.ok(tree.headerWindow.viewport.elementAt(target) === row, "Retain current row");
          assert.equal(offset(), initial, `Split transition, frame ${frame}`);
        }
        assert.ok(main.headers[target].editor === next.getActiveItem(), "Retarget navigation");
      }
    } finally {
      split.destroy();
    }
  });

  it("rescans an inactive document after its source changes", async (t) => {
    await setSource(first, source("Edited A"), 1);
    const calls = work(t);
    const old = tree.element.querySelector(".navigation-block.current .navigation-text");
    const navigate = t.mock.method(main.builtinEditorAdapter, "navigateTo", () => {});
    const pane = lumine.workspace.paneForItem(first);
    pane.activateItem(first);
    old.click();
    assert.equal(navigate.mock.callCount(), 0);
    assert.ok(old.closest("[inert]"));
    await waitForItem(first);
    assert.equal(tree.element.querySelector("[inert], .dock-loading"), null);
    assert.equal(calls.scan.mock.callCount(), 1);
    assert.equal(calls.build.mock.callCount(), 1);
    assert.equal(main.headers[0].text, "Edited A first");
    await activate(second);
    await activate(first);
    assert.equal(calls.scan.mock.callCount(), 1);
  });

  it("does not retarget an edited split until the replacement outline arrives", async (t) => {
    await activate(first);
    const pane = lumine.workspace.paneForItem(first);
    const copied = await lumine.workspace.copyPaneItem(first, {
      sourcePane: pane,
      splitDirection: "right",
    });
    const split = copied.pane.getActiveItem();
    try {
      await waitForItem(split);
      const old = tree.element.querySelector(".navigation-text");
      const navigate = t.mock.method(main.builtinEditorAdapter, "navigateTo", () => {});
      split.setText(source("Modified"));
      pane.activate();
      old.click();
      assert.equal(navigate.mock.callCount(), 0);
      assert.ok(old.closest("[inert]"));
      await waitForItem(first);
      assert.equal(main.headers[0].text, "Modified first");
      assert.equal(tree.element.querySelector("[inert], .dock-loading"), null);
    } finally {
      split.destroy();
    }
  });

  it("announces a changed split even when its cursor and visible state are identical", async (t) => {
    await activate(first);
    const pane = lumine.workspace.paneForItem(first);
    const copied = await lumine.workspace.copyPaneItem(first, {
      sourcePane: pane,
      splitDirection: "right",
    });
    const split = copied.pane.getActiveItem();
    t.mock.method(split, "getVisibleRowRange", globalThis.mockResult.value([0, 10]));
    await waitForItem(split);
    const calls = work(t);
    const headers = main.headers;
    const published = t.mock.fn();
    const subscription = main.onDidUpdateHeaders(published);
    try {
      await activate(first);
      assert.deepEqual(globalThis.callArgs(published), [[first, headers]]);
      assert.equal(main.headers, headers);
      assert.equal(main.headers[0].editor, first);
      for (const spy of Object.values(calls)) assert.equal(spy.mock.callCount(), 0);
    } finally {
      subscription.dispose();
      split.destroy();
    }
  });

  it("invalidates inactive cache entries when scanner options change", async (t) => {
    lumine.config.set("navigation-panel.editor.maxHeadingDepth", 1);
    await conditionPromise(
      () => main.headers?.[0]?.children.length === 0,
      "active outline after changing heading depth",
    );
    const calls = work(t);
    const pane = lumine.workspace.paneForItem(first);
    pane.activateItem(first);
    pane.activate();
    await conditionPromise(
      () => main.editor === first && main.headers?.[0]?.children.length === 0,
      "inactive outline after changing heading depth",
    );
    assert.equal(calls.scan.mock.callCount(), 1);
    assert.equal(main.headers[0].text, "A first");
  });

  it("ignores cancelled observations during rapid tab changes", async (t) => {
    const calls = work(t);
    const pane = lumine.workspace.paneForItem(first);
    for (const editor of [first, second, first, second, first]) pane.activateItem(editor);
    await waitForItem(first);
    assert.equal(calls.scan.mock.callCount(), 0);
    assert.equal(main.editor, first);
    assert.equal(main.headers[0].text, "A first");
    assert.equal(main.headers[0].children[0].currentCount, 1);
    assert.equal(main.headers[1].children[0].currentCount, 0);
  });

  it("keeps the final observer when a cached publication switches tabs reentrantly", async (t) => {
    const calls = work(t);
    const pane = lumine.workspace.paneForItem(first);
    let stage = 0;
    const subscription = main.onDidUpdateHeaders((editor) => {
      if (stage === 0 && editor === first) {
        stage = 1;
        pane.activateItem(second);
      } else if (stage === 1 && editor === second) {
        stage = 2;
        pane.activateItem(first);
      }
    });
    try {
      await activate(first);
      assert.equal(stage, 2);
      assert.equal(calls.scan.mock.callCount(), 0);
      const observer = main.builtinEditorAdapter.activeObserver;
      assert.equal(observer.editor, first);
      first.setCursorBufferPosition([41, 0], { autoscroll: false });
      await conditionPromise(
        () => main.headers?.[1]?.children[0].currentCount === 1,
        "cursor tracking after a reentrant cached activation",
      );
      assert.equal(main.builtinEditorAdapter.activeObserver, observer);
      assert.equal(main.headers[0].children[0].currentCount, 0);
      assert.equal(main.headers[1].children[0].currentCount, 1);
    } finally {
      subscription.dispose();
    }
  });
});
