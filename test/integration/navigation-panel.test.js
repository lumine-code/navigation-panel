const { describe, beforeEach, it, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { Disposable } = require("lumine");

// Activate by path: resolving by name would need this checkout linked into
// ~/.lumine/packages-dev first.
const packageRoot = path.join(__dirname, "../..");

function getTextEditorHeaders(editor) {
  const { captureEditorSnapshot, createScanner } = require("../../lib/editor-snapshot");
  return createScanner(captureEditorSnapshot(editor))?.getHeaders() ?? null;
}

// The spec runner freezes setTimeout, so etch renders are awaited by polling
// on animation frames instead of timers.
function pollUntil(condition, timeoutMs = 15000) {
  const start = performance.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      if (condition()) {
        resolve();
      } else if (performance.now() - start > timeoutMs) {
        reject(new Error("Timed out waiting for condition"));
      } else {
        requestAnimationFrame(check);
      }
    };
    check();
  });
}

describe("navigation-panel", () => {
  let workspaceElement, mainModule;

  beforeEach(async () => {
    workspaceElement = lumine.views.getView(lumine.workspace);
    globalThis.attachToDOM(workspaceElement);
    const pkg = await lumine.packages.activatePackage(packageRoot);
    mainModule = pkg.mainModule;
  });

  it("keeps panel-owned commands off the global cold-command surface", () => {
    const command = "navigation-panel:all-categories";
    const workspaceCommands = lumine.commands.findCommands({ target: workspaceElement });
    const panelCommands = lumine.commands.findCommands({
      target: mainModule.getNavigationTree().element,
    });
    assert.equal(
      workspaceCommands.some(({ name }) => name === command),
      false,
    );
    assert.equal(
      panelCommands.some(({ name }) => name === command),
      true,
    );
  });

  it("keeps the reading position on Unfold All unless folds were removed", async (t) => {
    const grammarPackage = await lumine.packages.activatePackage("language-javascript");
    await grammarPackage.resourceLoadPromise;
    const editor = await lumine.workspace.open();
    try {
      editor.setGrammar(lumine.grammars.grammarForScopeName("source.js"));
      const lines = Array.from({ length: 240 }, (_, row) => `// row ${row}`);
      lines[0] = "//$// Heading";
      editor.setText(lines.join("\n"));
      mainModule.getNavigationTree();
      await pollUntil(() => mainModule.editor === editor && mainModule.headers?.length === 1);
      const element = editor.getElement();
      element.style.height = "300px";
      element.setUpdatedSynchronously(false);
      editor.setCursorBufferPosition([4, 0], { autoscroll: false });
      const component = element.getComponent();
      component.updateSync();
      const row = editor.screenPositionForBufferPosition([96, 0]).row;
      const scrollTop = component.pixelPositionAfterBlocksForRow(row) + 2.5;
      element.setScrollTop(scrollTop);
      component.updateSync();
      assert.equal(element.getScrollTop(), scrollTop);

      const command = "navigation-panel:unfold-all";
      assert.equal(lumine.commands.canDispatch(workspaceElement, command), true);
      const unfoldAll = () => lumine.commands.dispatch(workspaceElement, command);
      const revealCursor = t.mock.method(editor, "scrollToCursorPosition");
      await unfoldAll();
      component.updateSync();
      assert.equal(element.getScrollTop(), scrollTop);
      assert.equal(revealCursor.mock.callCount(), 0);

      editor.foldBufferRange([
        [140, 0],
        [144, 0],
      ]);
      assert.equal(editor.isFoldedAtBufferRow(142), true);
      await unfoldAll();
      component.updateSync();
      assert.equal(editor.isFoldedAtBufferRow(142), false);
      assert.equal(revealCursor.mock.callCount(), 1);
      assert.ok(element.getScrollTop() < scrollTop);
    } finally {
      editor.destroy();
    }
  });

  it("reports menu choice state from the live panel while leaving bulk operations as actions", () => {
    const tree = mainModule.getNavigationTree();
    const state = (command) => lumine.commands.getCommandState(command, { target: tree.element });
    tree.categoriesChange(["info"], true);
    assert.deepEqual(state("navigation-panel:info-toggle"), { type: "checkbox", checked: true });
    tree.categoriesChange(["info"], false);
    assert.deepEqual(state("navigation-panel:info-toggle"), { type: "checkbox", checked: false });
    assert.equal(state("navigation-panel:categories-toggle"), null);
    assert.equal(
      lumine.commands.getCommandState("navigation-panel:info-toggle", { target: workspaceElement }),
      null,
    );

    lumine.commands.dispatch(tree.element, "navigation-panel:expand-mode");
    assert.deepEqual(state("navigation-panel:expand-mode"), { type: "radio", checked: true });
    assert.deepEqual(state("navigation-panel:collapse-mode"), { type: "radio", checked: false });
    assert.deepEqual(state("navigation-panel:auto-collapse"), { type: "radio", checked: false });
    lumine.commands.dispatch(tree.element, "navigation-panel:auto-collapse");
    assert.equal(state("navigation-panel:expand-mode").checked, false);
    assert.equal(state("navigation-panel:auto-collapse").checked, true);
  });

  it("puts the configured default side first", () => {
    const tree = mainModule.getNavigationTree();
    lumine.config.set("navigation-panel.panel.defaultSide", "left");
    assert.equal(tree.getDefaultLocation(), "left");
    assert.deepEqual(tree.getAllowedLocations(), ["left", "right"]);

    lumine.config.set("navigation-panel.panel.defaultSide", "right");
    assert.equal(tree.getDefaultLocation(), "right");
    assert.deepEqual(tree.getAllowedLocations(), ["right", "left"]);
  });

  it("shows an empty body when category filters hide every header and restores their rows", async () => {
    const tree = mainModule.getNavigationTree();
    tree.update(
      [
        {
          text: "Chapter",
          level: 1,
          classList: [],
          startPoint: { row: 0, column: 0 },
          children: [],
        },
      ],
      { instant: true },
    );
    tree.categoriesChange(["standard"], false);
    await pollUntil(
      () => tree.element.querySelector(".panel-empty-state")?.textContent === "No results",
    );
    assert.equal(tree.element.querySelector(".navigation-block"), null);
    tree.categoriesChange(["standard"], true);
    await pollUntil(() => tree.element.querySelector(".navigation-block"));
    assert.equal(tree.element.querySelector(".panel-empty-state"), null);
  });

  function createFakeAdapterSetup(t) {
    const fakeItem = {
      canCopy: () => false,
      element: document.createElement("div"),
      getTitle: () => "Fake Document",
    };
    const headers = [
      {
        text: "Chapter One",
        level: 1,
        classList: [],
        startPoint: { row: 0, column: 0 },
        children: [
          {
            text: "Section A",
            level: 2,
            classList: [],
            startPoint: { row: 2, column: 0 },
            children: [],
          },
        ],
      },
      {
        text: "Chapter Two",
        level: 1,
        classList: [],
        startPoint: { row: 5, column: 0 },
        children: [],
      },
    ];
    const navigateTo = t.mock.fn();
    const adapter = {
      handlesItem: (item) => item === fakeItem,
      observeHeaders: (item, callback) => {
        callback(headers, { instant: true });
        return new Disposable(() => {});
      },
      navigateTo,
    };
    return { fakeItem, headers, adapter, navigateTo };
  }

  describe("workspace serialization", () => {
    it("restores one tree and wires adapters delivered after restoration", async (t) => {
      await lumine.packages.deactivatePackage("navigation-panel");
      const pack = lumine.packages.getLoadedPackage("navigation-panel");
      mainModule = pack.mainModule;
      const initialize = t.mock.method(mainModule, "initialize");
      const deserialize = t.mock.method(mainModule, "deserializeNavigationTree");
      const activate = t.mock.method(mainModule, "activate");
      const state = { deserializer: "navigation-panel/NavigationTree" };
      const restored = lumine.deserializers.deserialize(state);

      assert.deepEqual(restored.serialize(), state);
      assert.equal(mainModule.getNavigationTree(), restored);
      assert.equal(lumine.deserializers.deserialize(restored.serialize()), restored);
      assert.equal(initialize.mock.callCount(), 1);
      assert.equal(deserialize.mock.callCount(), 2);
      // The restored tree is a facade created before the initial package batch;
      // the live activation hook runs when the normal bootstrap reaches it.
      assert.equal(activate.mock.callCount(), 0);

      await lumine.packages.activatePackage(packageRoot);
      assert.equal(initialize.mock.callCount(), 1);
      assert.equal(activate.mock.callCount(), 1);
      assert.equal(mainModule.navigationTree, restored);

      const { fakeItem, adapter } = createFakeAdapterSetup(t);
      mainModule.consumeNavigationAdapter(adapter);
      const pane = lumine.workspace.getCenter().getActivePane();
      pane.addItem(fakeItem);
      pane.activateItem(fakeItem);

      await pollUntil(() => restored.element.querySelectorAll(".navigation-text").length === 3);
      assert.equal(mainModule.navigationTree, restored);

      restored.destroy();
      assert.equal(mainModule.navigationTree, null);
      const reopened = lumine.deserializers.deserialize(state);
      assert.notEqual(reopened, restored);
      assert.equal(mainModule.getNavigationTree(), reopened);
    });
  });

  describe("navigation.adapter consumption", () => {
    it("renders outline entries provided by an adapter", async (t) => {
      const { fakeItem, adapter } = createFakeAdapterSetup(t);
      mainModule.consumeNavigationAdapter(adapter);

      const pane = lumine.workspace.getCenter().getActivePane();
      pane.addItem(fakeItem);
      pane.activateItem(fakeItem);

      mainModule.open();
      const treeElement = mainModule.navigationTree.element;
      await pollUntil(() => treeElement.querySelectorAll(".navigation-text").length === 3);

      const texts = Array.from(treeElement.querySelectorAll(".navigation-text")).map((el) =>
        el.textContent.trim(),
      );
      assert.deepEqual(texts, ["Chapter One", "Section A", "Chapter Two"]);
    });

    it("updates traced visibility without rebuilding the outline tree", async (t) => {
      const { fakeItem, adapter } = createFakeAdapterSetup(t);
      mainModule.consumeNavigationAdapter(adapter);
      const pane = lumine.workspace.getCenter().getActivePane();
      pane.addItem(fakeItem);
      pane.activateItem(fakeItem);
      mainModule.open();
      const tree = mainModule.navigationTree;
      await pollUntil(() => tree.element.querySelectorAll(".navigation-block").length === 3);
      const update = t.mock.method(tree, "update");
      const scrollToCurrent = t.mock.method(tree, "scrollToCurrent", () => {});

      mainModule.updateAdapterHeaders(null, {
        scrollDirection: 10,
        visibilityChanges: [{ path: [0], visibility: 1 }],
      });

      assert.equal(update.mock.callCount(), 0);
      assert.ok(scrollToCurrent.mock.callCount() > 0);
      assert.equal(mainModule.headers[0].visibility, 1);
      assert.ok(tree.element.querySelector(".navigation-block").classList.contains("visible"));
    });

    it("updates traced search results without a full tree render", async (t) => {
      const { fakeItem, adapter } = createFakeAdapterSetup(t);
      mainModule.consumeNavigationAdapter(adapter);
      const pane = lumine.workspace.getCenter().getActivePane();
      pane.addItem(fakeItem);
      pane.activateItem(fakeItem);
      mainModule.open();
      const tree = mainModule.navigationTree;
      await pollUntil(() => tree.element.querySelectorAll(".navigation-block").length === 3);
      tree.searchQuery = "Chapter";
      tree.update(mainModule.headers, { instant: true });
      await pollUntil(
        () =>
          tree.searches?.length === 2 &&
          tree.element.querySelectorAll(".navigation-block").length === 2,
      );
      const update = t.mock.method(tree, "update");
      const scrollToCurrent = t.mock.method(tree, "scrollToCurrent", () => {});

      mainModule.updateAdapterHeaders(null, {
        scrollDirection: 10,
        visibilityChanges: [{ path: [0], visibility: 1 }],
      });

      assert.equal(update.mock.callCount(), 0);
      assert.ok(scrollToCurrent.mock.callCount() > 0);
      assert.equal(tree.searches[0].sourceItem, mainModule.headers[0]);
      assert.equal(tree.searches[0].visibility, 1);
      assert.ok(tree.element.querySelector(".navigation-block").classList.contains("visible"));
    });

    it("navigates through the adapter when an entry is clicked", async (t) => {
      const { fakeItem, adapter, navigateTo } = createFakeAdapterSetup(t);
      mainModule.consumeNavigationAdapter(adapter);

      const pane = lumine.workspace.getCenter().getActivePane();
      pane.addItem(fakeItem);
      pane.activateItem(fakeItem);

      mainModule.open();
      const treeElement = mainModule.navigationTree.element;
      await pollUntil(() => treeElement.querySelectorAll(".navigation-text").length === 3);

      const entries = treeElement.querySelectorAll(".navigation-text");
      entries[2].dispatchEvent(new MouseEvent("click", { bubbles: true }));

      assert.ok(navigateTo.mock.callCount() > 0);
      const [calledItem, calledHeader] = navigateTo.mock.calls.at(-1).arguments;
      assert.equal(calledItem, fakeItem);
      assert.equal(calledHeader.text, "Chapter Two");
    });

    it("clears the outline when the active item has no adapter", async (t) => {
      const { fakeItem, adapter } = createFakeAdapterSetup(t);
      mainModule.consumeNavigationAdapter(adapter);

      const pane = lumine.workspace.getCenter().getActivePane();
      pane.addItem(fakeItem);
      pane.activateItem(fakeItem);
      await pollUntil(() => mainModule.headers && mainModule.headers.length === 2);

      const plainItem = {
        element: document.createElement("div"),
        getTitle: () => "Plain",
        canCopy: () => false,
      };
      pane.addItem(plainItem);
      pane.activateItem(plainItem);

      assert.equal(mainModule.headers, null);
    });

    it("reads the heading-depth limit once per tree build", (t) => {
      const { AdapterManager } = require("../../lib/adapter-manager");
      const manager = new AdapterManager();
      const { fakeItem, headers, adapter } = createFakeAdapterSetup(t);
      manager.active = adapter;
      const configGet = t.mock.method(lumine.config, "get");

      const built = manager.buildHeaders(headers, fakeItem);

      const depthReads = globalThis
        .callArgs(configGet)
        .filter(([key]) => key === "navigation-panel.editor.maxHeadingDepth");
      assert.equal(depthReads.length, 1);
      assert.equal(built[0].children[0].text, "Section A");
    });
  });

  describe("built-in editor cursor updates", () => {
    let editor;
    const cursorRanges = () =>
      Array.from({ length: 1000 }, (_, index) => [
        [index * 2, 4],
        [index * 2, 4],
      ]);

    beforeEach(async () => {
      const javascriptPackage = await lumine.packages.activatePackage("language-javascript");
      await javascriptPackage.resourceLoadPromise;
      editor = await lumine.workspace.open();
      editor.setGrammar(lumine.grammars.grammarForScopeName("source.js"));
      editor.setText(
        Array.from(
          { length: 2000 },
          (_, row) =>
            `function function${row}() {}` + (row % 2 === 0 ? ` //$f// Header ${row / 2}` : ""),
        ).join("\n"),
      );
      await editor.getBuffer().getLanguageMode().ready;
      await pollUntil(() => mainModule.editor === editor && mainModule.headers?.length === 1000);
    });

    it("activates a focused destination through the workspace before moving its cursor", async (t) => {
      const open = t.mock.method(lumine.workspace, "open");

      await mainModule.builtinEditorAdapter.navigateTo(editor, {
        startPoint: { row: 6, column: 0 },
      });

      const [opened, options] = open.mock.calls.at(-1).arguments;
      assert.equal(opened, editor);
      assert.equal(options.pane, lumine.workspace.paneForItem(editor));
      assert.equal(options.searchAllPanes, true);
      assert.equal(options.signal.aborted, false);
      assert.deepEqual(editor.getCursorBufferPosition().serialize(), [6, 0]);
    });

    it("publishes bulk cursor additions and removals once", async (t) => {
      const updateHeaders = t.mock.method(mainModule, "updateAdapterHeaders", () => {});

      editor.setSelectedBufferRanges(cursorRanges());
      await Promise.resolve();
      assert.equal(updateHeaders.mock.callCount(), 1);

      updateHeaders.mock.resetCalls();
      editor.consolidateSelections();
      await Promise.resolve();
      assert.equal(updateHeaders.mock.callCount(), 1);
    });

    it("ignores cursor bursts within sections and publishes section changes once", async (t) => {
      editor.setSelectedBufferRanges(cursorRanges());
      await Promise.resolve();
      const observer = mainModule.builtinEditorAdapter.activeObserver;
      const clearCursorItems = t.mock.method(observer, "clearCursorItems");
      const findCursorItems = t.mock.method(observer, "findCursorItems");
      const updateHeaders = t.mock.method(mainModule, "updateAdapterHeaders", () => {});

      editor.selectRight();
      await Promise.resolve();
      editor.selectLeft();
      await Promise.resolve();
      assert.equal(updateHeaders.mock.callCount(), 0);
      assert.equal(clearCursorItems.mock.callCount(), 0);
      assert.equal(findCursorItems.mock.callCount(), 0);

      editor.selectDown();
      await Promise.resolve();
      assert.equal(updateHeaders.mock.callCount(), 0);
      assert.equal(clearCursorItems.mock.callCount(), 1000);
      assert.equal(findCursorItems.mock.callCount(), 1000);
      assert.equal(editor.getCursors().length, 1000);

      editor.selectDown();
      await Promise.resolve();
      assert.equal(updateHeaders.mock.callCount(), 1);
      assert.equal(editor.getCursors().length, 1000);
    });
  });

  it("keeps the final cursor row after a reentrant move", async (t) => {
    const { EditorAdapter } = require("../../lib/editor-adapter");
    const editor = lumine.workspace.buildTextEditor();
    editor.setText("zero\none\ntwo");
    const cursor = editor.getLastCursor();
    let movedReentrantly = false;
    cursor.onDidChangePosition(() => {
      if (movedReentrantly) return;
      movedReentrantly = true;
      cursor.setBufferPosition([2, 0]);
    });
    const publish = t.mock.fn();
    const adapter = new EditorAdapter();
    adapter.observeHeaders(editor, publish);
    const observer = adapter.activeObserver;
    observer.headers = [
      {
        startPoint: { row: 0, column: 0 },
        children: [],
        currentCount: 0,
        stackCount: 0,
      },
      {
        startPoint: { row: 2, column: 0 },
        children: [],
        currentCount: 0,
        stackCount: 0,
      },
    ];
    observer.findCursorItems(cursor, 0);
    publish.mock.resetCalls();

    try {
      cursor.setBufferPosition([1, 0]);
      await Promise.resolve();

      assert.deepEqual(cursor.getBufferPosition().serialize(), [2, 0]);
      assert.equal(cursor.navigationItems[0].startPoint.row, 2);
      assert.equal(publish.mock.callCount(), 1);
    } finally {
      adapter.destroy();
      editor.destroy();
    }
  });

  describe("visible-header tracking", () => {
    function buildObserver(t, { headers, traceVisible = () => true }) {
      const { EditorHeaderObserver } = require("../../lib/editor-adapter");
      const observer = Object.create(EditorHeaderObserver.prototype);
      observer.editor = {
        getVisibleRowRange: t.mock.fn(globalThis.mockResult.value([10, 20])),
        bufferPositionForScreenPosition: t.mock.fn(([row]) => ({ row })),
      };
      observer.editorView = {
        getScrollTop: t.mock.fn(() => 100),
      };
      observer.headers = headers;
      observer.traceVisible = traceVisible;
      observer.emit = t.mock.fn();
      observer.lastScrollTop = 0;
      observer.scrollBoundary = null;
      return observer;
    }

    function header(startRow, lastRow = startRow, visibility) {
      return {
        startPoint: { row: startRow, column: 0 },
        lastRow,
        visibility,
        children: [],
      };
    }

    it("does no viewport work while tracing is not visible", (t) => {
      const traceVisible = t.mock.fn(() => false);
      const observer = buildObserver(t, { headers: [header(0, 99, 0)], traceVisible });
      const markVisibleItems = t.mock.method(observer, "markVisibleItems");

      assert.equal(observer.handleVisibleChange(), false);
      assert.ok(traceVisible.mock.callCount() > 0);
      assert.equal(observer.editorView.getScrollTop.mock.callCount(), 0);
      assert.equal(observer.editor.getVisibleRowRange.mock.callCount(), 0);
      assert.equal(markVisibleItems.mock.callCount(), 0);
      assert.equal(observer.emit.mock.callCount(), 0);
    });

    it("converts only the viewport bounds regardless of header count", (t) => {
      const headers = Array.from({ length: 1000 }, (_, row) => header(row));
      const observer = buildObserver(t, { headers });

      assert.equal(observer.markVisibleItems(), true);
      assert.equal(observer.editor.getVisibleRowRange.mock.callCount(), 1);
      assert.equal(observer.editor.bufferPositionForScreenPosition.mock.callCount(), 2);
      globalThis.assertCalledWith(observer.editor.bufferPositionForScreenPosition, [10, 0]);
      globalThis.assertCalledWith(observer.editor.bufferPositionForScreenPosition, [20, Infinity]);
      assert.equal(headers[9].visibility, 0);
      assert.equal(headers[10].visibility, 1);
      assert.equal(headers[20].visibility, 1);
      assert.equal(headers[21].visibility, 0);

      assert.equal(observer.markVisibleItems(), false);
      assert.equal(observer.editor.bufferPositionForScreenPosition.mock.callCount(), 4);
    });

    it("touches only nearby ordered ranges when the viewport moves or jumps", (t) => {
      let reads = 0;
      const headers = Array.from({ length: 5000 }, (_, row) => {
        const item = header(row, row, 0);
        Object.defineProperty(item.startPoint, "row", {
          get() {
            reads++;
            return row;
          },
        });
        return item;
      });
      const observer = buildObserver(t, { headers });
      observer.markVisibleItems([10, 20]);
      reads = 0;
      for (const [first, last] of [
        [11, 21],
        [4210, 4220],
        [0, 10],
        [2, 4],
        [0, 10],
        [5000, 5010],
      ]) {
        const expected = headers.flatMap((item, index) => {
          const visibility = Number(index >= first && index <= last);
          return visibility === item.visibility ? [] : [{ path: [index], visibility }];
        });
        assert.equal(observer.markVisibleItems([first, last]), true);
        assert.deepEqual(observer.pendingVisibilityChanges, expected);
      }
      assert.ok(reads < 500, `read ${reads} heading positions across six viewport changes`);
    });

    it("preserves nested overlapping and unordered heading ranges", (t) => {
      const root = header(0, 99, 0);
      root.children = [header(40, 50, 0), header(5, 15, 0)];
      const observer = buildObserver(t, { headers: [root, header(100, 120, 0)] });
      observer.markVisibleItems([10, 11]);
      assert.deepEqual(observer.pendingVisibilityChanges, [
        { path: [0], visibility: 1 },
        { path: [0, 1], visibility: 1 },
      ]);
      observer.markVisibleItems([45, 50]);
      assert.deepEqual(observer.pendingVisibilityChanges, [
        { path: [0, 0], visibility: 1 },
        { path: [0, 1], visibility: 0 },
      ]);
      observer.markVisibleItems([100, 101]);
      assert.deepEqual(observer.pendingVisibilityChanges, [
        { path: [0], visibility: 0 },
        { path: [0, 0], visibility: 0 },
        { path: [1], visibility: 1 },
      ]);
    });

    it("publishes only when the visible header set changes", (t) => {
      const first = header(0, 49, 1);
      const second = header(50, 99, 0);
      const observer = buildObserver(t, { headers: [first, second] });

      assert.equal(observer.handleVisibleChange(), false);
      assert.equal(observer.emit.mock.callCount(), 0);

      observer.editor.getVisibleRowRange.mock.mockImplementation(
        globalThis.mockResult.value([60, 70]),
      );
      observer.editorView.getScrollTop.mock.mockImplementation(() => 600);
      assert.equal(observer.handleVisibleChange(), true);
      assert.equal(first.visibility, 0);
      assert.equal(second.visibility, 1);
      assert.deepEqual(globalThis.callArgs(observer.emit), [
        [
          {
            scrollDirection: 500,
            visibilityChanges: [
              { path: [0], visibility: 0 },
              { path: [1], visibility: 1 },
            ],
          },
        ],
      ]);
    });

    it("applies visibility-only updates without rebuilding or publishing headers", (t) => {
      const root = header(0, 99, 0);
      const child = header(50, 99, 0);
      root.children.push(child);
      const tree = mainModule.getNavigationTree();
      mainModule.headers = [root];
      const updateVisibility = t.mock.method(tree, "updateVisibility", () => {});
      const update = t.mock.method(tree, "update", () => {});
      const buildHeaders = t.mock.method(mainModule.adapterManager, "buildHeaders", () => {});
      const markDirty = t.mock.method(mainModule.navigationList, "markDirty", () => {});
      const published = t.mock.fn();
      const subscription = mainModule.onDidUpdateHeaders(published);
      const props = {
        scrollDirection: 25,
        visibilityChanges: [{ path: [0, 0], visibility: 1 }],
      };

      try {
        mainModule.updateAdapterHeaders(null, props);

        assert.equal(root.visibility, 0);
        assert.equal(child.visibility, 1);
        assert.deepEqual(globalThis.callArgs(updateVisibility), [
          [
            [root, child],
            {
              ...props,
              scrollBoundary: null,
            },
          ],
        ]);
        assert.equal(update.mock.callCount(), 0);
        assert.equal(buildHeaders.mock.callCount(), 0);
        assert.equal(markDirty.mock.callCount(), 0);
        assert.equal(published.mock.callCount(), 0);
      } finally {
        subscription.dispose();
      }
    });

    it("invalidates cached visibility when tracing is disabled", (t) => {
      const first = header(0, 49, 1);
      const second = header(50, 99, 0);
      const observer = buildObserver(t, { headers: [first, second] });

      assert.equal(observer.clearVisibleItems(), true);
      assert.equal(first.visibility, 0);
      assert.equal(second.visibility, 0);
      assert.equal(observer.markVisibleItems(), true);
      assert.equal(first.visibility, 1);
      assert.equal(second.visibility, 0);
    });

    it("suspends tracing and windowed header reveals while the document is hidden", async (t) => {
      lumine.config.set("navigation-panel.panel.traceVisible", true);
      const tree = mainModule.open();
      const owner = tree.element.ownerDocument;
      const previous = Object.getOwnPropertyDescriptor(owner, "visibilityState");
      const headers = Array.from({ length: 240 }, (_, index) => ({
        id: "heading-" + index,
        text: "Heading " + index,
        classList: [],
        children: [],
        currentCount: index === 220 ? 1 : 0,
      }));
      const follow = t.mock.method(tree, "followOffset");
      assert.equal(mainModule.builtinEditorAdapter.traceVisible(), true);
      let state = "hidden";
      Object.defineProperty(owner, "visibilityState", { configurable: true, get: () => state });
      try {
        owner.dispatchEvent(new Event("visibilitychange"));
        assert.equal(mainModule.builtinEditorAdapter.traceVisible(), false);
        tree.beginInitialization(headers);
        tree.update(headers, { instant: true, synchronous: true });
        tree.endInitialization();
        assert.ok(tree.headerWindow);
        assert.equal(follow.mock.callCount(), 0);
        state = "visible";
        owner.dispatchEvent(new Event("visibilitychange"));
        assert.equal(mainModule.builtinEditorAdapter.traceVisible(), true);
        await pollUntil(() => follow.mock.callCount() > 0);
        assert.equal(tree.headerWindow.followIndex(), 220);
      } finally {
        if (previous) Object.defineProperty(owner, "visibilityState", previous);
        else delete owner.visibilityState;
        owner.dispatchEvent(new Event("visibilitychange"));
      }
    });

    it("does not revive a completed focus-current command during viewport updates", () => {
      const { NavigationItem } = require("../../lib/navi-item");
      const child = {
        text: "Child",
        classList: [],
        children: [],
        startPoint: { row: 1, column: 0 },
        currentCount: 0,
        stackCount: 0,
        visibility: 1,
      };
      const item = {
        text: "Parent",
        classList: [],
        children: [child],
        startPoint: { row: 0, column: 0 },
        currentCount: 0,
        stackCount: 0,
        visibility: 0,
      };
      const view = new NavigationItem({
        item,
        states: {
          visibility: 1,
          collapseWork: 2,
          info: true,
          success: true,
          warning: true,
          error: true,
          standard: true,
        },
      });

      try {
        view.showChildren = false;
        view.updateVisibility();
        assert.equal(view.showChildren, false);
      } finally {
        view.destroy();
      }
    });
  });

  describe("built-in markdown scanner", () => {
    it("builds a nested header tree from markdown text", async () => {
      const { ScannerMarkdown } = require("../../lib/scanner-markdown");
      const editor = await lumine.workspace.open();
      editor.setText("# One\n\ntext\n\n## Sub\n\n```\n# not a header\n```\n\n# Two\n");

      const scanner = new ScannerMarkdown(editor.getBuffer());
      const headers = scanner.getHeaders();

      assert.equal(headers.length, 2);
      assert.equal(headers[0].text, "One");
      assert.equal(headers[0].children.length, 1);
      assert.equal(headers[0].children[0].text, "Sub");
      assert.equal(headers[1].text, "Two");

      const repeatedHeaders = scanner.getHeaders();
      assert.deepEqual(
        repeatedHeaders.map((header) => header.text),
        ["One", "Two"],
      );
      assert.deepEqual(
        repeatedHeaders[0].children.map((header) => header.text),
        ["Sub"],
      );
    });
  });

  describe("stateful built-in scanners", () => {
    it("resets Typst raw-block state before every scan", async () => {
      const { ScannerTypst } = require("../../lib/scanner-typst");
      const editor = await lumine.workspace.open();
      editor.setText("= One\n\n```typ\n= Hidden\n```\n\n== Two\n");
      const scanner = new ScannerTypst(editor.getBuffer());

      for (let iteration = 0; iteration < 2; iteration++) {
        const headers = scanner.getHeaders();
        assert.deepEqual(
          headers.map((header) => header.text),
          ["One"],
        );
        assert.deepEqual(
          headers[0].children.map((header) => header.text),
          ["Two"],
        );
      }
    });

    it("resets reStructuredText section levels before every scan", async () => {
      const { ScannerRest } = require("../../lib/scanner-rest");
      const editor = await lumine.workspace.open();
      editor.setText("Title\n=====\n\nSection\n-------\n");
      const scanner = new ScannerRest(editor.getBuffer());

      for (let iteration = 0; iteration < 2; iteration++) {
        const headers = scanner.getHeaders();
        assert.deepEqual(
          headers.map((header) => header.text),
          ["Title"],
        );
        assert.deepEqual(
          headers[0].children.map((header) => header.text),
          ["Section"],
        );
      }
    });
  });

  describe("built-in scanner contract", () => {
    it("runs one scan after setup and passes every raw match to parse in order", () => {
      const { ScannerAbstract } = require("../../lib/scanner-abstract");
      const calls = [];
      const matches = [
        {
          level: 1,
          text: "First",
          classList: ["first"],
          range: {
            start: { row: 1, column: 0 },
            end: { row: 1, column: 5 },
          },
        },
        {
          ignored: true,
          range: {
            start: { row: 4, column: 0 },
            end: { row: 4, column: 7 },
          },
        },
        {
          level: 1,
          text: "Last",
          classList: ["last"],
          range: {
            start: { row: 8, column: 0 },
            end: { row: 8, column: 4 },
          },
        },
      ];

      class ScannerWithCustomSource extends ScannerAbstract {
        beforeScan() {
          calls.push("beforeScan");
        }

        scan(callback) {
          calls.push("scan");
          for (const match of matches) callback(match);
        }

        parse(match) {
          calls.push(match);
          return match.ignored ? undefined : super.parse(match);
        }
      }

      const scanner = new ScannerWithCustomSource({ getLineCount: () => 12 });
      const headers = scanner.getHeaders();

      assert.deepEqual(calls, ["beforeScan", "scan", ...matches]);
      assert.deepEqual(
        headers.map((header) => header.text),
        ["First", "Last"],
      );
      assert.equal(headers[0].lastRow, 7);
      assert.equal(headers[1].lastRow, 12);
    });
  });

  describe("built-in BibTeX scanner", () => {
    async function scan(text) {
      const { ScannerBibtex } = require("../../lib/scanner-bibtex");
      const editor = await lumine.workspace.open();
      editor.setText(text);
      return new ScannerBibtex(editor.getBuffer()).getHeaders();
    }

    function flatten(headers) {
      return headers.flatMap((header) => [header, ...flatten(header.children)]);
    }

    it("scans the language-bibtex fixture through the built-in adapter", async () => {
      const bibtexPath =
        lumine.packages.resolvePackagePath("language-bibtex") ??
        path.resolve(__dirname, "../..", "..", "language-bibtex");
      const bibtexPackage = await lumine.packages.activatePackage(bibtexPath);
      await bibtexPackage.resourceLoadPromise;
      const grammar = lumine.grammars.grammarForScopeName("text.bibtex");
      const fixture = fs.readFileSync(
        path.join(bibtexPackage.path, "spec", "fixtures", "sample.bib"),
        "utf8",
      );
      const editor = await lumine.workspace.open();
      editor.setGrammar(grammar);
      editor.setText(fixture);

      assert.ok(grammar);
      assert.deepEqual(
        getTextEditorHeaders(editor).map((header) => header.text),
        ["article: knuth1984", "book: ross1988"],
      );
    });

    for (const [name, newline] of [
      ["LF", "\n"],
      ["CRLF", "\r\n"],
    ]) {
      it(`supports braces and parentheses with ${name} line endings`, async () => {
        const headers = await scan(
          [
            '@article{braced, title = "Braced"}',
            '@book(parenthesized)key, title = "Parenthesized")',
          ].join(newline),
        );

        assert.deepEqual(
          headers.map((header) => header.text),
          ["article: braced", "book: parenthesized)key"],
        );
        assert.deepEqual(
          headers.map((header) => header.startPoint.row),
          [0, 1],
        );
      });
    }

    it("accepts multiline openers and keys while keeping a one-line directive range", async () => {
      const headers = await scan(
        ["@ArTiClE", "  {", "    multiline-key", "    ,", '    title = "Title"', "  }"].join("\n"),
      );

      assert.equal(headers.length, 1);
      assert.equal(headers[0].text, "ArTiClE: multiline-key");
      assert.deepEqual(headers[0].startPoint, { row: 0, column: 0 });
      assert.deepEqual(headers[0].endPoint, { row: 0, column: 8 });
    });

    it("accepts a UTF-8 BOM before the first directive", async () => {
      const headers = await scan('\ufeff@BOOK{Bird1987, title = "Bird"}');

      assert.deepEqual(
        headers.map((header) => header.text),
        ["BOOK: Bird1987"],
      );
      assert.deepEqual(headers[0].startPoint, { row: 0, column: 0 });
    });

    it("skips special directives case-insensitively and entries without keys", async () => {
      const headers = await scan(
        [
          '@STRING{publisher = "Press"}',
          '@pReAmBlE("preamble")',
          '@Comment{ @article{fake-comment, title = "Fake"} }',
          '@comment{ an unmatched " quote and @book{nested-comment, text} }',
          "@COMMENT ignored text",
          '@article{, title = "Empty"}',
          '@book{missing-delimiter title = "Missing"}',
          '@misc{real, title = "Real"}',
        ].join("\n"),
      );

      assert.deepEqual(
        headers.map((header) => header.text),
        ["misc: real"],
      );
    });

    it("ignores entry-like text inside nested, quoted, and escaped values", async () => {
      const headers = await scan(
        String.raw`@article{outer,
  title = {A 6" widget and @book{fake-nested, title = Fake}},
  note = "Escaped quote \" and @misc{fake-quoted,",
  annotation = "Nested {6" widget and @inproceedings(fake-parenthesized,} text"
}
@book(real, title = "Real")`,
      );

      assert.deepEqual(
        headers.map((header) => header.text),
        ["article: outer", "book: real"],
      );
    });

    it("recovers at a following directive after an unterminated entry", async () => {
      const headers = await scan(
        [
          "@article{broken,",
          '  title = "unterminated',
          '@book{recovered, title = "Recovered"}',
        ].join("\n"),
      );

      assert.deepEqual(
        headers.map((header) => header.text),
        ["article: broken", "book: recovered"],
      );
      assert.deepEqual(
        headers.map((header) => header.startPoint.row),
        [0, 2],
      );
    });

    it("bounds recovery work for many unterminated comments", async () => {
      const brokenComments = Array.from(
        { length: 1000 },
        (_, index) => `@comment{unterminated-${index}`,
      );
      const headers = await scan(
        [...brokenComments, '@book{recovered, title = "Recovered"}'].join("\n"),
      );

      assert.deepEqual(headers, []);
    });

    it("fully balances the first entry recovered after malformed input", async () => {
      const headers = await scan(
        [
          "@comment{broken-0",
          "@comment{broken-1",
          "@comment{broken-2",
          "@article{recovered,",
          "  note = {",
          "    @book{fake, title={Fake}}",
          "  }",
          "}",
          "@misc{real, title={Real}}",
        ].join("\n"),
      );

      assert.deepEqual(
        headers.map((header) => header.text),
        ["article: recovered", "misc: real"],
      );
    });

    it("keeps top-level percent markers, their hierarchy, classes, and line ranges", async () => {
      const lines = [
        "Lead %$*% Bibliography",
        "%$$+% Sources",
        '@article{first, title = "First"}',
        "%$-% Warnings",
        "%$!% Errors",
        "%$_% Separator",
      ];
      const headers = await scan(lines.join("\n"));
      const flat = flatten(headers);

      assert.deepEqual(
        headers.map((header) => header.text),
        ["Lead Bibliography", "Warnings", "Errors", "Separator"],
      );
      assert.equal(headers[0].children[0].text, "Sources");
      assert.equal(headers[0].children[0].children[0].text, "article: first");
      assert.deepEqual(
        flat.map((header) => header.classList),
        [["info"], ["success"], [], ["warning"], ["error"], ["separator"]],
      );
      assert.deepEqual(
        flat.map((header) => header.startPoint),
        lines.map((_, row) => ({ row, column: 0 })),
      );
      assert.deepEqual(
        flat.map((header) => header.endPoint),
        lines.map((line, row) => ({ row, column: line.length })),
      );
    });

    it("does not treat percent markers inside entries as navigation headers", async () => {
      const headers = await scan(
        [
          "@article{outer,",
          '  title = "Outer",',
          "  % } does not close the entry",
          "  %$!% Not a marker",
          "  note = {",
          '    @book{fake, title = "Fake"}',
          "  }",
          "}",
          "%$*% Real marker",
        ].join("\n"),
      );

      assert.deepEqual(
        headers.map((header) => header.text),
        ["article: outer", "Real marker"],
      );
      assert.deepEqual(
        headers.map((header) => header.classList),
        [[], ["info"]],
      );
    });
  });

  describe("built-in python scanner", () => {
    async function scan(text) {
      const { ScannerPython } = require("../../lib/scanner-python");
      const editor = await lumine.workspace.open();
      editor.setText(text);
      return new ScannerPython(editor.getBuffer()).getHeaders();
    }

    it("ignores document cell markers without navigation annotations", async () => {
      const headers = await scan(
        [
          "# %%",
          "#%% Compact title",
          "# %% Named",
          "# %%% Child",
          "# %%%% Grandchild",
          "# %% md Short",
          "# %% markdown Long",
          "# %% [md] Bracketed short",
          "# %% [markdown] Notes",
          "# %% [raw] Payload",
          "# %% [code] Code",
          "#$# Explicit navigation header",
        ].join("\n"),
      );

      assert.deepEqual(
        headers.map((header) => header.text),
        ["Explicit navigation header"],
      );
    });

    it("preserves legacy Python headers and cell markers", async () => {
      const headers = await scan(
        "#$# Legacy top\n#%%$# Legacy cell peer\n#%%$$# Legacy cell child",
      );

      assert.equal(headers.length, 2);
      assert.equal(headers[0].text, "Legacy top");
      assert.equal(headers[0].level, 1);
      assert.deepEqual(headers[0].classList, []);
      assert.equal(headers[1].text, "Legacy cell peer");
      assert.equal(headers[1].level, 1);
      assert.deepEqual(headers[1].classList, ["cell"]);
      assert.equal(headers[1].children[0].text, "Legacy cell child");
      assert.equal(headers[1].children[0].level, 2);
      assert.deepEqual(headers[1].children[0].classList, ["cell"]);
    });

    // The IPython grammar is a dialect of python with its own scope, so it has
    // to be mapped to the python scanner explicitly — scanner lookup is an
    // exact scope match, not a selector.
    it("scans editors using the IPython grammar", async () => {
      const ipythonPackage = await lumine.packages.activatePackage("language-ipython");
      await ipythonPackage.resourceLoadPromise;
      const grammar = lumine.grammars.grammarForScopeName("source.python.ipy");
      assert.ok(grammar);

      const editor = await lumine.workspace.open();
      editor.setGrammar(grammar);
      editor.setText(
        [
          "%matplotlib inline",
          "# %% Ordinary code cell",
          "#%%$# Setup",
          "cwd = %pwd",
          "#%%$$# Load",
          "files = !dir",
          "# %% [markdown] Notes",
          "Literal **Markdown**.",
          "# %% [raw] Payload",
          "{ raw text without Python syntax",
          "#%%$# Timing",
          "%%time",
          "value = 1",
        ].join("\n"),
      );

      const mode = editor.getBuffer().getLanguageMode();
      await mode.ready;
      await mode.atGrammarSettlement();
      assert.equal(mode.rootLanguageLayer.tree.rootNode.hasError, false);
      const headers = getTextEditorHeaders(editor);
      assert.equal(headers.length, 2);
      assert.equal(headers[0].text, "Setup");
      assert.deepEqual(
        headers[0].children.map((header) => header.text),
        ["Load"],
      );
      assert.equal(headers[1].text, "Timing");
      assert.deepEqual(headers[0].classList, ["cell"]);
      assert.deepEqual(headers[0].children[0].classList, ["cell"]);
    });

    it("returns no headers when the python scanner is disabled", async () => {
      const ipythonPackage = await lumine.packages.activatePackage("language-ipython");
      await ipythonPackage.resourceLoadPromise;
      lumine.config.set("navigation-panel.scanners.python", false);

      const editor = await lumine.workspace.open();
      editor.setGrammar(lumine.grammars.grammarForScopeName("source.python.ipy"));
      editor.setText("#$# Setup");

      assert.equal(getTextEditorHeaders(editor), null);
    });
  });

  describe("provided navigation-panel service", () => {
    it("exposes the outline reading API and notifies on updates", async (t) => {
      const service = mainModule.provideNavigationHeaders();
      assert.equal(typeof service.getEditor, "function");
      assert.equal(typeof service.getFlattenHeaders, "function");
      assert.equal(typeof service.onDidUpdateHeaders, "function");
      assert.equal(typeof service.observeHeaders, "function");

      const updates = [];
      const subscription = service.onDidUpdateHeaders((editor, headers) => {
        updates.push({ editor, headers });
      });

      const { fakeItem, adapter } = createFakeAdapterSetup(t);
      const adapterDisposable = mainModule.consumeNavigationAdapter(adapter);
      const pane = lumine.workspace.getCenter().getActivePane();
      pane.addItem(fakeItem);
      pane.activateItem(fakeItem);

      await pollUntil(() => updates.length > 0);
      assert.equal(service.getEditor(), fakeItem);

      const flat = service.getFlattenHeaders();
      assert.deepEqual(
        flat.map((header) => header.text),
        ["Chapter One", "Section A", "Chapter Two"],
      );

      subscription.dispose();
      adapterDisposable.dispose();
    });
  });

  describe("list auto-scroll", () => {
    let NavigationTree, tree;

    beforeEach((t) => {
      ({ NavigationTree } = require("../../lib/navi-tree"));
      // Exercise animation independently of the host's accessibility preference.
      const media = window.matchMedia.bind(window);
      t.mock.method(window, "matchMedia", (query) =>
        query === "(prefers-reduced-motion: reduce)" ? { matches: false } : media(query),
      );
    });

    function installAnimationFrameHarness(t) {
      let nextId = 1;
      const pending = new Map();
      // Keep the application and Etch on their real frame scheduler. The
      // outline's animation clock must never swallow a cleanup frame.
      const clock = {
        requestAnimationFrame: t.mock.fn((callback) => {
          const id = nextId++;
          pending.set(id, callback);
          return id;
        }),
        cancelAnimationFrame: t.mock.fn((id) => pending.delete(id)),
      };
      for (const frame of [tree.scrollFrame, tree.revealFrame]) {
        const schedule = frame.schedule.bind(frame);
        t.mock.method(frame, "schedule", (owner, callback) =>
          schedule(owner === window ? clock : owner, callback),
        );
      }
      return {
        ...clock,
        pendingCount: () => pending.size,
        pendingId: () => pending.keys().next().value,
        step(timestamp) {
          const entry = pending.entries().next().value;
          if (!entry) return false;
          const [id, callback] = entry;
          pending.delete(id);
          callback(timestamp);
          return true;
        },
        drain() {
          let timestamp = 0;
          let count = 0;
          while (this.step((timestamp += 1000 / 120))) {
            if (++count > 1000) throw new Error("Scroll animation did not settle");
          }
        },
      };
    }

    function attachFakeScroller() {
      tree.refs.navigationScroller = {
        clientHeight: 100,
        scrollHeight: 2000,
        scrollTop: 0,
      };
    }

    afterEach(async () => {
      const current = tree;
      tree = null;
      await current?.destroy();
    });

    it("navigates, collapses and follows headings outside a large mounted window", async () => {
      const make = (id) => ({
        id,
        text: "Heading " + id,
        classList: [],
        children: [],
        visibility: 0,
        currentCount: 0,
        stackCount: 0,
      });
      const root = make("root");
      root.children = Array.from({ length: 5000 }, (_, i) => make(i));
      tree = new NavigationTree();
      tree.visibility = 1;
      tree.element.style.cssText = "height:260px;width:300px";
      globalThis.attachToDOM(tree.element);
      await tree.update([root], { instant: true });
      const port = tree.refs.navigationScroller;
      assert.ok(port.querySelectorAll(".navigation-block").length < 80);
      tree.selectAdjacentHeader(-1);
      assert.ok(tree.getSelectedHeaderBlock().textContent.includes("Heading 4999"));
      tree.setSelectedHeaderCollapsed(true);
      assert.equal(port.querySelectorAll(".navigation-block").length, 1);
      tree.setSelectedHeaderCollapsed(false);
      tree.resetSelectedHeader();
      root.children[3200].visibility = 1;
      tree.updateState([root.children[3200]], { instant: true });
      assert.ok(port.scrollTop > 0);
      assert.ok(
        port.querySelector(".navigation-block.visible").textContent.includes("Heading 3200"),
      );
      await tree.update([make("single")], { instant: true });
      assert.equal(port.querySelectorAll(".navigation-block").length, 1);
      assert.ok(port.textContent.includes("Heading single"));
    });

    it("retargets an active animation without scheduling another frame", (t) => {
      tree = new NavigationTree();
      attachFakeScroller();
      const frames = installAnimationFrameHarness(t);

      tree.scrollToElement({ offsetTop: 500 });
      assert.equal(frames.pendingCount(), 1);
      frames.step(0);
      const pendingFrame = frames.pendingId();
      const frameRequests = frames.requestAnimationFrame.mock.callCount();

      tree.scrollToElement({ offsetTop: 600 });
      assert.equal(frames.requestAnimationFrame.mock.callCount(), frameRequests);
      assert.equal(frames.pendingId(), pendingFrame);
      assert.equal(frames.pendingCount(), 1);
      assert.equal(tree.scrollTargetTop, 515);
    });

    it("uses the latest target and lands on it exactly", (t) => {
      tree = new NavigationTree();
      attachFakeScroller();
      const frames = installAnimationFrameHarness(t);

      tree.scrollToElement({ offsetTop: 500 });
      frames.step(0);
      tree.scrollToElement({ offsetTop: 600 });
      frames.drain();

      assert.equal(tree.refs.navigationScroller.scrollTop, 515);
      assert.equal(tree.scrollTargetTop, null);
      assert.equal(tree.scrollFrame.pending, false);
      assert.equal(frames.pendingCount(), 0);
    });

    it("cancels an active animation when the target enters the comfortable band", (t) => {
      tree = new NavigationTree();
      attachFakeScroller();
      const frames = installAnimationFrameHarness(t);

      tree.scrollToElement({ offsetTop: 500 });
      const pendingFrame = frames.pendingId();
      tree.scrollToElement({ offsetTop: 40 });

      assert.deepEqual(globalThis.callArgs(frames.cancelAnimationFrame), [[pendingFrame]]);
      assert.equal(tree.scrollTargetTop, null);
      assert.equal(tree.scrollFrame.pending, false);
      assert.equal(frames.pendingCount(), 0);
    });

    it("stops following when another input changes the panel scroll position", (t) => {
      tree = new NavigationTree();
      attachFakeScroller();
      const frames = installAnimationFrameHarness(t);

      tree.scrollToElement({ offsetTop: 500 });
      frames.step(0);
      tree.refs.navigationScroller.scrollTop = 300;
      frames.step(1000 / 120);

      assert.equal(tree.refs.navigationScroller.scrollTop, 300);
      assert.equal(tree.scrollTargetTop, null);
      assert.equal(tree.scrollFrame.pending, false);
      assert.equal(frames.pendingCount(), 0);
    });

    it("coalesces requests to reveal the selection and cancels them when tracking ends", async (t) => {
      tree = new NavigationTree();
      const frames = installAnimationFrameHarness(t);
      const reveal = t.mock.method(tree, "scrollToSelectedHeader", () => {});
      const request = () => tree.clearQuery({ scrollToSelection: true });
      request();
      request();
      assert.equal(frames.pendingCount(), 1);
      frames.step(16);
      assert.equal(reveal.mock.callCount(), 1);

      request();
      tree.refs.navigationScroller.dispatchEvent(new Event("wheel"));
      assert.equal(frames.pendingCount(), 0);
      request();
      tree.resetSource();
      assert.equal(frames.pendingCount(), 0);
      request();
      const stale = frames.requestAnimationFrame.mock.calls.at(-1).arguments[0];
      const destroyed = tree.destroy();
      stale(32);
      assert.equal(reveal.mock.callCount(), 1);
      await destroyed;
    });

    it("transfers a pending scroll to the adopted document and ignores the old frame", (t) => {
      tree = new NavigationTree();
      attachFakeScroller();
      const frames = installAnimationFrameHarness(t);
      tree.animateScrollTo(500);
      const stale = frames.requestAnimationFrame.mock.calls.at(-1).arguments[0];
      const destination = {
        requestAnimationFrame: t.mock.fn(globalThis.mockResult.sequence([1, 2])),
        cancelAnimationFrame: t.mock.fn(),
      };
      Object.defineProperty(tree.element, "ownerDocument", {
        configurable: true,
        value: { defaultView: destination },
      });
      try {
        tree.didAttachToWindow();
        assert.equal(frames.pendingCount(), 0);
        assert.equal(destination.requestAnimationFrame.mock.callCount(), 1);
        stale(1000);
        assert.equal(tree.refs.navigationScroller.scrollTop, 0);
        destination.requestAnimationFrame.mock.calls.at(0).arguments[0](20);
        assert.ok(tree.refs.navigationScroller.scrollTop > 0);
        tree.resetSource();
        assert.deepEqual(globalThis.callArgs(destination.cancelAnimationFrame), [[2]]);
      } finally {
        delete tree.element.ownerDocument;
      }
    });
  });

  describe("panel reopening", () => {
    it("reveals the dock before requesting focus for the main window", async (t) => {
      t.mock.method(document, "hasFocus", () => false);
      const mainWindow = lumine.workspace.getMainWindow();
      let finishShow;
      const showing = new Promise((resolve) => (finishShow = resolve));
      t.mock.method(mainWindow, "show", () => showing);
      const focus = t.mock.method(mainWindow, "focus", async () => {});

      const toggling = mainModule.toggleFocus();
      const tree = mainModule.navigationTree;
      assert.equal(lumine.workspace.paneContainerForItem(tree)?.isContentVisible(), true);
      assert.equal(focus.mock.callCount(), 0);

      finishShow();
      await toggling;
      assert.equal(focus.mock.callCount(), 1);
    });

    it("does not focus the main window after the requested panel is hidden", async (t) => {
      t.mock.method(document, "hasFocus", () => false);
      const { promise, resolve } = Promise.withResolvers();
      const mainWindow = lumine.workspace.getMainWindow();
      t.mock.method(mainWindow, "show", globalThis.mockResult.value(promise));
      const focus = t.mock.method(mainWindow, "focus", async () => {});
      const showing = lumine.commands.dispatch(workspaceElement, "navigation-panel:toggle-focus");
      try {
        const tree = mainModule.navigationTree;
        const dock = lumine.workspace.paneContainerForItem(tree);
        assert.equal(dock.isContentVisible(), true);
        await lumine.commands.dispatch(workspaceElement, "navigation-panel:hide");
        assert.equal(mainModule.navigationTree, tree);
        assert.equal(dock.isContentVisible(), false);
      } finally {
        resolve();
        await showing;
      }
      assert.equal(focus.mock.callCount(), 0);
    });

    async function closeAndReopenPanel() {
      await mainModule.toggleFocus();
      const firstTree = mainModule.navigationTree;
      await pollUntil(() => lumine.workspace.paneForItem(firstTree));
      await pollUntil(() => document.activeElement === firstTree.refs.navigationScroller);
      assert.equal(firstTree.refs.searchEditor.element.contains(document.activeElement), false);
      await lumine.workspace.paneForItem(firstTree).destroyItem(firstTree);
      assert.equal(mainModule.navigationTree, null);

      await mainModule.toggleFocus();
      assert.notEqual(mainModule.navigationTree, firstTree);
      await pollUntil(() => lumine.workspace.paneForItem(mainModule.navigationTree));
      await pollUntil(
        () => document.activeElement === mainModule.navigationTree.refs.navigationScroller,
      );
      return mainModule.navigationTree;
    }

    function clickSearch(tree) {
      const searchElement = tree.refs.searchEditor.element;
      searchElement.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }),
      );
      assert.equal(searchElement.contains(document.activeElement), true);
    }

    it("focuses search by mouse for an unsupported grammar", async () => {
      const tree = await closeAndReopenPanel();
      assert.ok(tree.element.textContent.includes("This grammar is not supported"));
      const empty = tree.element.querySelector(".panel-empty-state");
      assert.equal(tree.refs.navigationScroller.contains(empty), true);
      assert.equal(empty.contains(tree.element.querySelector(".navigation-search")), false);
      assert.equal(empty.contains(tree.element.querySelector(".navigation-desk")), false);
      assert.ok(
        empty.getBoundingClientRect().top >=
          tree.element.querySelector(".navigation-search").getBoundingClientRect().bottom,
      );

      clickSearch(tree);
    });

    it("focuses search by mouse when a query has no results", async () => {
      const tree = await closeAndReopenPanel();
      tree.searchQuery = "missing";
      tree.update(
        [
          {
            text: "Chapter",
            level: 1,
            classList: [],
            startPoint: { row: 0, column: 0 },
            children: [],
          },
        ],
        { instant: true },
      );
      await pollUntil(() => tree.element.textContent.includes("No results"));
      assert.equal(tree.element.querySelector(".panel-empty-state").textContent, "No results");
      tree.focusHeaderList();

      clickSearch(tree);
    });
  });
});
