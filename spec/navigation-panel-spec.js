const fs = require("fs");
const path = require("path");
const { Disposable } = require("lumine");

// Activate by path: resolving by name would need this checkout linked into
// ~/.lumine/packages-dev first.
const packageRoot = path.join(__dirname, "..");

function getTextEditorHeaders(editor) {
  const { captureEditorSnapshot, createScanner } = require("../lib/editor-snapshot");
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
    jasmine.attachToDOM(workspaceElement);
    const pkg = await lumine.packages.activatePackage(packageRoot);
    mainModule = pkg.mainModule;
  });

  it("keeps panel-owned commands off the global cold-command surface", () => {
    const command = "navigation-panel:all-categories";
    const workspaceCommands = lumine.commands.findCommands({ target: workspaceElement });
    const panelCommands = lumine.commands.findCommands({
      target: mainModule.getNavigationTree().element,
    });
    expect(workspaceCommands.some(({ name }) => name === command)).toBe(false);
    expect(panelCommands.some(({ name }) => name === command)).toBe(true);
  });

  it("keeps the reading position on Unfold All unless folds were removed", async () => {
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
      expect(element.getScrollTop()).toBe(scrollTop);

      const command = "navigation-panel:unfold-all";
      expect(lumine.commands.canDispatch(workspaceElement, command)).toBeTrue();
      const unfoldAll = () => lumine.commands.dispatch(workspaceElement, command);
      const revealCursor = spyOn(editor, "scrollToCursorPosition").and.callThrough();
      await unfoldAll();
      component.updateSync();
      expect(element.getScrollTop()).toBe(scrollTop);
      expect(revealCursor).not.toHaveBeenCalled();

      editor.foldBufferRange([
        [140, 0],
        [144, 0],
      ]);
      expect(editor.isFoldedAtBufferRow(142)).toBeTrue();
      await unfoldAll();
      component.updateSync();
      expect(editor.isFoldedAtBufferRow(142)).toBeFalse();
      expect(revealCursor).toHaveBeenCalledTimes(1);
      expect(element.getScrollTop()).toBeLessThan(scrollTop);
    } finally {
      editor.destroy();
    }
  });

  it("reports menu choice state from the live panel while leaving bulk operations as actions", () => {
    const tree = mainModule.getNavigationTree();
    const state = (command) => lumine.commands.getCommandState(command, { target: tree.element });
    tree.categoriesChange(["info"], true);
    expect(state("navigation-panel:info-toggle")).toEqual({ type: "checkbox", checked: true });
    tree.categoriesChange(["info"], false);
    expect(state("navigation-panel:info-toggle")).toEqual({ type: "checkbox", checked: false });
    expect(state("navigation-panel:categories-toggle")).toBeNull();
    expect(
      lumine.commands.getCommandState("navigation-panel:info-toggle", { target: workspaceElement }),
    ).toBeNull();

    lumine.commands.dispatch(tree.element, "navigation-panel:expand-mode");
    expect(state("navigation-panel:expand-mode")).toEqual({ type: "radio", checked: true });
    expect(state("navigation-panel:collapse-mode")).toEqual({ type: "radio", checked: false });
    expect(state("navigation-panel:auto-collapse")).toEqual({ type: "radio", checked: false });
    lumine.commands.dispatch(tree.element, "navigation-panel:auto-collapse");
    expect(state("navigation-panel:expand-mode").checked).toBe(false);
    expect(state("navigation-panel:auto-collapse").checked).toBe(true);
  });

  it("puts the configured default side first", () => {
    const tree = mainModule.getNavigationTree();
    lumine.config.set("navigation-panel.panel.defaultSide", "left");
    expect(tree.getDefaultLocation()).toBe("left");
    expect(tree.getAllowedLocations()).toEqual(["left", "right"]);

    lumine.config.set("navigation-panel.panel.defaultSide", "right");
    expect(tree.getDefaultLocation()).toBe("right");
    expect(tree.getAllowedLocations()).toEqual(["right", "left"]);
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
    expect(tree.element.querySelector(".navigation-block")).toBeNull();
    tree.categoriesChange(["standard"], true);
    await pollUntil(() => tree.element.querySelector(".navigation-block"));
    expect(tree.element.querySelector(".panel-empty-state")).toBeNull();
  });

  function createFakeAdapterSetup() {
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
    const navigateTo = jasmine.createSpy("navigateTo");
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
    it("restores one tree and wires adapters delivered after restoration", async () => {
      await lumine.packages.deactivatePackage("navigation-panel");
      const pack = lumine.packages.getLoadedPackage("navigation-panel");
      mainModule = pack.mainModule;
      const initialize = spyOn(mainModule, "initialize").and.callThrough();
      const deserialize = spyOn(mainModule, "deserializeNavigationTree").and.callThrough();
      const activate = spyOn(mainModule, "activate").and.callThrough();
      const state = { deserializer: "navigation-panel/NavigationTree" };
      const restored = lumine.deserializers.deserialize(state);

      expect(restored.serialize()).toEqual(state);
      expect(mainModule.getNavigationTree()).toBe(restored);
      expect(lumine.deserializers.deserialize(restored.serialize())).toBe(restored);
      expect(initialize.calls.count()).toBe(1);
      expect(deserialize.calls.count()).toBe(2);
      // The restored tree is a facade created before the initial package batch;
      // the live activation hook runs when the normal bootstrap reaches it.
      expect(activate).not.toHaveBeenCalled();

      await lumine.packages.activatePackage(packageRoot);
      expect(initialize.calls.count()).toBe(1);
      expect(activate.calls.count()).toBe(1);
      expect(mainModule.navigationTree).toBe(restored);

      const { fakeItem, adapter } = createFakeAdapterSetup();
      mainModule.consumeNavigationAdapter(adapter);
      const pane = lumine.workspace.getCenter().getActivePane();
      pane.addItem(fakeItem);
      pane.activateItem(fakeItem);

      await pollUntil(() => restored.element.querySelectorAll(".navigation-text").length === 3);
      expect(mainModule.navigationTree).toBe(restored);

      restored.destroy();
      expect(mainModule.navigationTree).toBeNull();
      const reopened = lumine.deserializers.deserialize(state);
      expect(reopened).not.toBe(restored);
      expect(mainModule.getNavigationTree()).toBe(reopened);
    });
  });

  describe("navigation.adapter consumption", () => {
    it("renders outline entries provided by an adapter", async () => {
      const { fakeItem, adapter } = createFakeAdapterSetup();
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
      expect(texts).toEqual(["Chapter One", "Section A", "Chapter Two"]);
    });

    it("updates traced visibility without rebuilding the outline tree", async () => {
      const { fakeItem, adapter } = createFakeAdapterSetup();
      mainModule.consumeNavigationAdapter(adapter);
      const pane = lumine.workspace.getCenter().getActivePane();
      pane.addItem(fakeItem);
      pane.activateItem(fakeItem);
      mainModule.open();
      const tree = mainModule.navigationTree;
      await pollUntil(() => tree.element.querySelectorAll(".navigation-block").length === 3);
      const update = spyOn(tree, "update").and.callThrough();
      const scrollToCurrent = spyOn(tree, "scrollToCurrent");

      mainModule.updateAdapterHeaders(null, {
        scrollDirection: 10,
        visibilityChanges: [{ path: [0], visibility: 1 }],
      });

      expect(update).not.toHaveBeenCalled();
      expect(scrollToCurrent).toHaveBeenCalled();
      expect(mainModule.headers[0].visibility).toBe(1);
      expect(tree.element.querySelector(".navigation-block").classList).toContain("visible");
    });

    it("updates traced search results without a full tree render", async () => {
      const { fakeItem, adapter } = createFakeAdapterSetup();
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
      const update = spyOn(tree, "update").and.callThrough();
      const scrollToCurrent = spyOn(tree, "scrollToCurrent");

      mainModule.updateAdapterHeaders(null, {
        scrollDirection: 10,
        visibilityChanges: [{ path: [0], visibility: 1 }],
      });

      expect(update).not.toHaveBeenCalled();
      expect(scrollToCurrent).toHaveBeenCalled();
      expect(tree.searches[0].sourceItem).toBe(mainModule.headers[0]);
      expect(tree.searches[0].visibility).toBe(1);
      expect(tree.element.querySelector(".navigation-block").classList).toContain("visible");
    });

    it("navigates through the adapter when an entry is clicked", async () => {
      const { fakeItem, adapter, navigateTo } = createFakeAdapterSetup();
      mainModule.consumeNavigationAdapter(adapter);

      const pane = lumine.workspace.getCenter().getActivePane();
      pane.addItem(fakeItem);
      pane.activateItem(fakeItem);

      mainModule.open();
      const treeElement = mainModule.navigationTree.element;
      await pollUntil(() => treeElement.querySelectorAll(".navigation-text").length === 3);

      const entries = treeElement.querySelectorAll(".navigation-text");
      entries[2].dispatchEvent(new MouseEvent("click", { bubbles: true }));

      expect(navigateTo).toHaveBeenCalled();
      const [calledItem, calledHeader] = navigateTo.calls.mostRecent().args;
      expect(calledItem).toBe(fakeItem);
      expect(calledHeader.text).toBe("Chapter Two");
    });

    it("clears the outline when the active item has no adapter", async () => {
      const { fakeItem, adapter } = createFakeAdapterSetup();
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

      expect(mainModule.headers).toBeNull();
    });

    it("reads the heading-depth limit once per tree build", () => {
      const { AdapterManager } = require("../lib/adapter-manager");
      const manager = new AdapterManager();
      const { fakeItem, headers, adapter } = createFakeAdapterSetup();
      manager.active = adapter;
      const configGet = spyOn(lumine.config, "get").and.callThrough();

      const built = manager.buildHeaders(headers, fakeItem);

      const depthReads = configGet.calls
        .allArgs()
        .filter(([key]) => key === "navigation-panel.editor.maxHeadingDepth");
      expect(depthReads.length).toBe(1);
      expect(built[0].children[0].text).toBe("Section A");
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

    it("activates a focused destination through the workspace before moving its cursor", async () => {
      const open = spyOn(lumine.workspace, "open").and.callThrough();

      await mainModule.builtinEditorAdapter.navigateTo(editor, {
        startPoint: { row: 6, column: 0 },
      });

      const [opened, options] = open.calls.mostRecent().args;
      expect(opened).toBe(editor);
      expect(options.pane).toBe(lumine.workspace.paneForItem(editor));
      expect(options.searchAllPanes).toBe(true);
      expect(options.signal.aborted).toBe(false);
      expect(editor.getCursorBufferPosition()).toEqual([6, 0]);
    });

    it("publishes bulk cursor additions and removals once", async () => {
      const updateHeaders = spyOn(mainModule, "updateAdapterHeaders");

      editor.setSelectedBufferRanges(cursorRanges());
      await Promise.resolve();
      expect(updateHeaders.calls.count()).toBe(1);

      updateHeaders.calls.reset();
      editor.consolidateSelections();
      await Promise.resolve();
      expect(updateHeaders.calls.count()).toBe(1);
    });

    it("ignores cursor bursts within sections and publishes section changes once", async () => {
      editor.setSelectedBufferRanges(cursorRanges());
      await Promise.resolve();
      const observer = mainModule.builtinEditorAdapter.activeObserver;
      const clearCursorItems = spyOn(observer, "clearCursorItems").and.callThrough();
      const findCursorItems = spyOn(observer, "findCursorItems").and.callThrough();
      const updateHeaders = spyOn(mainModule, "updateAdapterHeaders");

      editor.selectRight();
      await Promise.resolve();
      editor.selectLeft();
      await Promise.resolve();
      expect(updateHeaders).not.toHaveBeenCalled();
      expect(clearCursorItems).not.toHaveBeenCalled();
      expect(findCursorItems).not.toHaveBeenCalled();

      editor.selectDown();
      await Promise.resolve();
      expect(updateHeaders).not.toHaveBeenCalled();
      expect(clearCursorItems.calls.count()).toBe(1000);
      expect(findCursorItems.calls.count()).toBe(1000);
      expect(editor.getCursors().length).toBe(1000);

      editor.selectDown();
      await Promise.resolve();
      expect(updateHeaders.calls.count()).toBe(1);
      expect(editor.getCursors().length).toBe(1000);
    });
  });

  it("keeps the final cursor row after a reentrant move", async () => {
    const { EditorAdapter } = require("../lib/editor-adapter");
    const editor = lumine.workspace.buildTextEditor();
    editor.setText("zero\none\ntwo");
    const cursor = editor.getLastCursor();
    let movedReentrantly = false;
    cursor.onDidChangePosition(() => {
      if (movedReentrantly) return;
      movedReentrantly = true;
      cursor.setBufferPosition([2, 0]);
    });
    const publish = jasmine.createSpy("publish");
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
    publish.calls.reset();

    try {
      cursor.setBufferPosition([1, 0]);
      await Promise.resolve();

      expect(cursor.getBufferPosition()).toEqual([2, 0]);
      expect(cursor.navigationItems[0].startPoint.row).toBe(2);
      expect(publish.calls.count()).toBe(1);
    } finally {
      adapter.destroy();
      editor.destroy();
    }
  });

  describe("visible-header tracking", () => {
    function buildObserver({ headers, traceVisible = () => true }) {
      const { EditorHeaderObserver } = require("../lib/editor-adapter");
      const observer = Object.create(EditorHeaderObserver.prototype);
      observer.editor = {
        getVisibleRowRange: jasmine.createSpy("getVisibleRowRange").and.returnValue([10, 20]),
        bufferPositionForScreenPosition: jasmine
          .createSpy("bufferPositionForScreenPosition")
          .and.callFake(([row]) => ({ row })),
      };
      observer.editorView = {
        getScrollTop: jasmine.createSpy("getScrollTop").and.returnValue(100),
      };
      observer.headers = headers;
      observer.traceVisible = traceVisible;
      observer.emit = jasmine.createSpy("emit");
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

    it("does no viewport work while tracing is not visible", () => {
      const traceVisible = jasmine.createSpy("traceVisible").and.returnValue(false);
      const observer = buildObserver({ headers: [header(0, 99, 0)], traceVisible });
      const markVisibleItems = spyOn(observer, "markVisibleItems").and.callThrough();

      expect(observer.handleVisibleChange()).toBe(false);
      expect(traceVisible).toHaveBeenCalled();
      expect(observer.editorView.getScrollTop).not.toHaveBeenCalled();
      expect(observer.editor.getVisibleRowRange).not.toHaveBeenCalled();
      expect(markVisibleItems).not.toHaveBeenCalled();
      expect(observer.emit).not.toHaveBeenCalled();
    });

    it("converts only the viewport bounds regardless of header count", () => {
      const headers = Array.from({ length: 1000 }, (_, row) => header(row));
      const observer = buildObserver({ headers });

      expect(observer.markVisibleItems()).toBe(true);
      expect(observer.editor.getVisibleRowRange.calls.count()).toBe(1);
      expect(observer.editor.bufferPositionForScreenPosition.calls.count()).toBe(2);
      expect(observer.editor.bufferPositionForScreenPosition).toHaveBeenCalledWith([10, 0]);
      expect(observer.editor.bufferPositionForScreenPosition).toHaveBeenCalledWith([20, Infinity]);
      expect(headers[9].visibility).toBe(0);
      expect(headers[10].visibility).toBe(1);
      expect(headers[20].visibility).toBe(1);
      expect(headers[21].visibility).toBe(0);

      expect(observer.markVisibleItems()).toBe(false);
      expect(observer.editor.bufferPositionForScreenPosition.calls.count()).toBe(4);
    });

    it("publishes only when the visible header set changes", () => {
      const first = header(0, 49, 1);
      const second = header(50, 99, 0);
      const observer = buildObserver({ headers: [first, second] });

      expect(observer.handleVisibleChange()).toBe(false);
      expect(observer.emit).not.toHaveBeenCalled();

      observer.editor.getVisibleRowRange.and.returnValue([60, 70]);
      observer.editorView.getScrollTop.and.returnValue(600);
      expect(observer.handleVisibleChange()).toBe(true);
      expect(first.visibility).toBe(0);
      expect(second.visibility).toBe(1);
      expect(observer.emit).toHaveBeenCalledOnceWith({
        scrollDirection: 500,
        visibilityChanges: [
          { path: [0], visibility: 0 },
          { path: [1], visibility: 1 },
        ],
      });
    });

    it("applies visibility-only updates without rebuilding or publishing headers", () => {
      const root = header(0, 99, 0);
      const child = header(50, 99, 0);
      root.children.push(child);
      const tree = mainModule.getNavigationTree();
      mainModule.headers = [root];
      const updateVisibility = spyOn(tree, "updateVisibility");
      const update = spyOn(tree, "update");
      const buildHeaders = spyOn(mainModule.adapterManager, "buildHeaders");
      const markDirty = spyOn(mainModule.navigationList, "markDirty");
      const published = jasmine.createSpy("published");
      const subscription = mainModule.onDidUpdateHeaders(published);
      const props = {
        scrollDirection: 25,
        visibilityChanges: [{ path: [0, 0], visibility: 1 }],
      };

      try {
        mainModule.updateAdapterHeaders(null, props);

        expect(root.visibility).toBe(0);
        expect(child.visibility).toBe(1);
        expect(updateVisibility).toHaveBeenCalledOnceWith([root, child], {
          ...props,
          scrollBoundary: null,
        });
        expect(update).not.toHaveBeenCalled();
        expect(buildHeaders).not.toHaveBeenCalled();
        expect(markDirty).not.toHaveBeenCalled();
        expect(published).not.toHaveBeenCalled();
      } finally {
        subscription.dispose();
      }
    });

    it("invalidates cached visibility when tracing is disabled", () => {
      const first = header(0, 49, 1);
      const second = header(50, 99, 0);
      const observer = buildObserver({ headers: [first, second] });

      expect(observer.clearVisibleItems()).toBe(true);
      expect(first.visibility).toBe(0);
      expect(second.visibility).toBe(0);
      expect(observer.markVisibleItems()).toBe(true);
      expect(first.visibility).toBe(1);
      expect(second.visibility).toBe(0);
    });

    it("traces only while the navigation tree is the visible dock item", () => {
      lumine.config.set("navigation-panel.panel.traceVisible", true);
      const tree = mainModule.getNavigationTree();
      const pane = { getActiveItem: () => tree };
      const container = { isVisible: () => true };
      spyOn(lumine.workspace, "paneForItem").and.returnValue(pane);
      spyOn(lumine.workspace, "paneContainerForItem").and.returnValue(container);

      expect(mainModule.builtinEditorAdapter.traceVisible()).toBe(true);

      spyOn(container, "isVisible").and.returnValue(false);
      expect(mainModule.builtinEditorAdapter.traceVisible()).toBe(false);

      container.isVisible.and.returnValue(true);
      spyOn(pane, "getActiveItem").and.returnValue({});
      expect(mainModule.builtinEditorAdapter.traceVisible()).toBe(false);
    });

    it("does not revive a completed focus-current command during viewport updates", () => {
      const { NavigationItem } = require("../lib/navi-item");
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
        expect(view.showChildren).toBe(false);
      } finally {
        view.destroy();
      }
    });
  });

  describe("built-in markdown scanner", () => {
    it("builds a nested header tree from markdown text", async () => {
      const { ScannerMarkdown } = require("../lib/scanner-markdown");
      const editor = await lumine.workspace.open();
      editor.setText("# One\n\ntext\n\n## Sub\n\n```\n# not a header\n```\n\n# Two\n");

      const scanner = new ScannerMarkdown(editor.getBuffer());
      const headers = scanner.getHeaders();

      expect(headers.length).toBe(2);
      expect(headers[0].text).toBe("One");
      expect(headers[0].children.length).toBe(1);
      expect(headers[0].children[0].text).toBe("Sub");
      expect(headers[1].text).toBe("Two");

      const repeatedHeaders = scanner.getHeaders();
      expect(repeatedHeaders.map((header) => header.text)).toEqual(["One", "Two"]);
      expect(repeatedHeaders[0].children.map((header) => header.text)).toEqual(["Sub"]);
    });
  });

  describe("stateful built-in scanners", () => {
    it("resets Typst raw-block state before every scan", async () => {
      const { ScannerTypst } = require("../lib/scanner-typst");
      const editor = await lumine.workspace.open();
      editor.setText("= One\n\n```typ\n= Hidden\n```\n\n== Two\n");
      const scanner = new ScannerTypst(editor.getBuffer());

      for (let iteration = 0; iteration < 2; iteration++) {
        const headers = scanner.getHeaders();
        expect(headers.map((header) => header.text)).toEqual(["One"]);
        expect(headers[0].children.map((header) => header.text)).toEqual(["Two"]);
      }
    });

    it("resets reStructuredText section levels before every scan", async () => {
      const { ScannerRest } = require("../lib/scanner-rest");
      const editor = await lumine.workspace.open();
      editor.setText("Title\n=====\n\nSection\n-------\n");
      const scanner = new ScannerRest(editor.getBuffer());

      for (let iteration = 0; iteration < 2; iteration++) {
        const headers = scanner.getHeaders();
        expect(headers.map((header) => header.text)).toEqual(["Title"]);
        expect(headers[0].children.map((header) => header.text)).toEqual(["Section"]);
      }
    });
  });

  describe("built-in scanner contract", () => {
    it("runs one scan after setup and passes every raw match to parse in order", () => {
      const { ScannerAbstract } = require("../lib/scanner-abstract");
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

      expect(calls).toEqual(["beforeScan", "scan", ...matches]);
      expect(headers.map((header) => header.text)).toEqual(["First", "Last"]);
      expect(headers[0].lastRow).toBe(7);
      expect(headers[1].lastRow).toBe(12);
    });
  });

  describe("built-in BibTeX scanner", () => {
    async function scan(text) {
      const { ScannerBibtex } = require("../lib/scanner-bibtex");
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
        path.resolve(__dirname, "..", "..", "language-bibtex");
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

      expect(grammar).toBeTruthy();
      expect(getTextEditorHeaders(editor).map((header) => header.text)).toEqual([
        "article: knuth1984",
        "book: ross1988",
      ]);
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

        expect(headers.map((header) => header.text)).toEqual([
          "article: braced",
          "book: parenthesized)key",
        ]);
        expect(headers.map((header) => header.startPoint.row)).toEqual([0, 1]);
      });
    }

    it("accepts multiline openers and keys while keeping a one-line directive range", async () => {
      const headers = await scan(
        ["@ArTiClE", "  {", "    multiline-key", "    ,", '    title = "Title"', "  }"].join("\n"),
      );

      expect(headers.length).toBe(1);
      expect(headers[0].text).toBe("ArTiClE: multiline-key");
      expect(headers[0].startPoint).toEqual({ row: 0, column: 0 });
      expect(headers[0].endPoint).toEqual({ row: 0, column: 8 });
    });

    it("accepts a UTF-8 BOM before the first directive", async () => {
      const headers = await scan('\ufeff@BOOK{Bird1987, title = "Bird"}');

      expect(headers.map((header) => header.text)).toEqual(["BOOK: Bird1987"]);
      expect(headers[0].startPoint).toEqual({ row: 0, column: 0 });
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

      expect(headers.map((header) => header.text)).toEqual(["misc: real"]);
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

      expect(headers.map((header) => header.text)).toEqual(["article: outer", "book: real"]);
    });

    it("recovers at a following directive after an unterminated entry", async () => {
      const headers = await scan(
        [
          "@article{broken,",
          '  title = "unterminated',
          '@book{recovered, title = "Recovered"}',
        ].join("\n"),
      );

      expect(headers.map((header) => header.text)).toEqual(["article: broken", "book: recovered"]);
      expect(headers.map((header) => header.startPoint.row)).toEqual([0, 2]);
    });

    it("bounds recovery work for many unterminated comments", async () => {
      const brokenComments = Array.from(
        { length: 1000 },
        (_, index) => `@comment{unterminated-${index}`,
      );
      const headers = await scan(
        [...brokenComments, '@book{recovered, title = "Recovered"}'].join("\n"),
      );

      expect(headers).toEqual([]);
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

      expect(headers.map((header) => header.text)).toEqual(["article: recovered", "misc: real"]);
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

      expect(headers.map((header) => header.text)).toEqual([
        "Lead Bibliography",
        "Warnings",
        "Errors",
        "Separator",
      ]);
      expect(headers[0].children[0].text).toBe("Sources");
      expect(headers[0].children[0].children[0].text).toBe("article: first");
      expect(flat.map((header) => header.classList)).toEqual([
        ["info"],
        ["success"],
        [],
        ["warning"],
        ["error"],
        ["separator"],
      ]);
      expect(flat.map((header) => header.startPoint)).toEqual(
        lines.map((_, row) => ({ row, column: 0 })),
      );
      expect(flat.map((header) => header.endPoint)).toEqual(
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

      expect(headers.map((header) => header.text)).toEqual(["article: outer", "Real marker"]);
      expect(headers.map((header) => header.classList)).toEqual([[], ["info"]]);
    });
  });

  describe("built-in python scanner", () => {
    async function scan(text) {
      const { ScannerPython } = require("../lib/scanner-python");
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

      expect(headers.map((header) => header.text)).toEqual(["Explicit navigation header"]);
    });

    it("preserves legacy Python headers and cell markers", async () => {
      const headers = await scan(
        "#$# Legacy top\n#%%$# Legacy cell peer\n#%%$$# Legacy cell child",
      );

      expect(headers.length).toBe(2);
      expect(headers[0].text).toBe("Legacy top");
      expect(headers[0].level).toBe(1);
      expect(headers[0].classList).toEqual([]);
      expect(headers[1].text).toBe("Legacy cell peer");
      expect(headers[1].level).toBe(1);
      expect(headers[1].classList).toEqual(["cell"]);
      expect(headers[1].children[0].text).toBe("Legacy cell child");
      expect(headers[1].children[0].level).toBe(2);
      expect(headers[1].children[0].classList).toEqual(["cell"]);
    });

    // The IPython grammar is a dialect of python with its own scope, so it has
    // to be mapped to the python scanner explicitly — scanner lookup is an
    // exact scope match, not a selector.
    it("scans editors using the IPython grammar", async () => {
      const ipythonPackage = await lumine.packages.activatePackage("language-ipython");
      await ipythonPackage.resourceLoadPromise;
      const grammar = lumine.grammars.grammarForScopeName("source.python.ipy");
      expect(grammar).toBeTruthy();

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
      expect(mode.rootLanguageLayer.tree.rootNode.hasError).toBe(false);
      const headers = getTextEditorHeaders(editor);
      expect(headers.length).toBe(2);
      expect(headers[0].text).toBe("Setup");
      expect(headers[0].children.map((header) => header.text)).toEqual(["Load"]);
      expect(headers[1].text).toBe("Timing");
      expect(headers[0].classList).toEqual(["cell"]);
      expect(headers[0].children[0].classList).toEqual(["cell"]);
    });

    it("returns no headers when the python scanner is disabled", async () => {
      const ipythonPackage = await lumine.packages.activatePackage("language-ipython");
      await ipythonPackage.resourceLoadPromise;
      lumine.config.set("navigation-panel.scanners.python", false);

      const editor = await lumine.workspace.open();
      editor.setGrammar(lumine.grammars.grammarForScopeName("source.python.ipy"));
      editor.setText("#$# Setup");

      expect(getTextEditorHeaders(editor)).toBeNull();
    });
  });

  describe("provided navigation-panel service", () => {
    it("exposes the outline reading API and notifies on updates", async () => {
      const service = mainModule.provideNavigationHeaders();
      expect(typeof service.getEditor).toBe("function");
      expect(typeof service.getFlattenHeaders).toBe("function");
      expect(typeof service.onDidUpdateHeaders).toBe("function");
      expect(typeof service.observeHeaders).toBe("function");

      const updates = [];
      const subscription = service.onDidUpdateHeaders((editor, headers) => {
        updates.push({ editor, headers });
      });

      const { fakeItem, adapter } = createFakeAdapterSetup();
      const adapterDisposable = mainModule.consumeNavigationAdapter(adapter);
      const pane = lumine.workspace.getCenter().getActivePane();
      pane.addItem(fakeItem);
      pane.activateItem(fakeItem);

      await pollUntil(() => updates.length > 0);
      expect(service.getEditor()).toBe(fakeItem);

      const flat = service.getFlattenHeaders();
      expect(flat.map((header) => header.text)).toEqual([
        "Chapter One",
        "Section A",
        "Chapter Two",
      ]);

      subscription.dispose();
      adapterDisposable.dispose();
    });
  });

  describe("list auto-scroll", () => {
    let NavigationTree, tree;

    beforeEach(() => {
      ({ NavigationTree } = require("../lib/navi-tree"));
      // Exercise animation independently of the host's accessibility preference.
      const media = window.matchMedia.bind(window);
      spyOn(window, "matchMedia").and.callFake((query) =>
        query === "(prefers-reduced-motion: reduce)" ? { matches: false } : media(query),
      );
    });

    function installAnimationFrameHarness() {
      let nextId = 1;
      const pending = new Map();
      spyOn(window, "requestAnimationFrame").and.callFake((callback) => {
        const id = nextId++;
        pending.set(id, callback);
        return id;
      });
      spyOn(window, "cancelAnimationFrame").and.callFake((id) => pending.delete(id));
      return {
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

    afterEach(() => {
      if (tree) {
        tree.destroy();
        tree = null;
      }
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
      jasmine.attachToDOM(tree.element);
      await tree.update([root], { instant: true });
      const port = tree.refs.navigationScroller;
      expect(port.querySelectorAll(".navigation-block").length).toBeLessThan(80);
      tree.selectAdjacentHeader(-1);
      expect(tree.getSelectedHeaderBlock().textContent).toContain("Heading 4999");
      tree.setSelectedHeaderCollapsed(true);
      expect(port.querySelectorAll(".navigation-block").length).toBe(1);
      tree.setSelectedHeaderCollapsed(false);
      tree.resetSelectedHeader();
      root.children[3200].visibility = 1;
      tree.updateState([root.children[3200]], { instant: true });
      expect(port.scrollTop).toBeGreaterThan(0);
      expect(port.querySelector(".navigation-block.visible").textContent).toContain("Heading 3200");
      await tree.update([make("single")], { instant: true });
      expect(port.querySelectorAll(".navigation-block").length).toBe(1);
      expect(port.textContent).toContain("Heading single");
    });

    it("retargets an active animation without scheduling another frame", () => {
      tree = new NavigationTree();
      attachFakeScroller();
      const frames = installAnimationFrameHarness();

      tree.scrollToElement({ offsetTop: 500 });
      expect(frames.pendingCount()).toBe(1);
      frames.step(0);
      const pendingFrame = frames.pendingId();
      const frameRequests = window.requestAnimationFrame.calls.count();

      tree.scrollToElement({ offsetTop: 600 });
      expect(window.requestAnimationFrame.calls.count()).toBe(frameRequests);
      expect(frames.pendingId()).toBe(pendingFrame);
      expect(frames.pendingCount()).toBe(1);
      expect(tree.scrollTargetTop).toBe(515);
    });

    it("uses the latest target and lands on it exactly", () => {
      tree = new NavigationTree();
      attachFakeScroller();
      const frames = installAnimationFrameHarness();

      tree.scrollToElement({ offsetTop: 500 });
      frames.step(0);
      tree.scrollToElement({ offsetTop: 600 });
      frames.drain();

      expect(tree.refs.navigationScroller.scrollTop).toBe(515);
      expect(tree.scrollTargetTop).toBeNull();
      expect(tree.scrollFrame.pending).toBeFalse();
      expect(frames.pendingCount()).toBe(0);
    });

    it("cancels an active animation when the target enters the comfortable band", () => {
      tree = new NavigationTree();
      attachFakeScroller();
      const frames = installAnimationFrameHarness();

      tree.scrollToElement({ offsetTop: 500 });
      const pendingFrame = frames.pendingId();
      tree.scrollToElement({ offsetTop: 40 });

      expect(window.cancelAnimationFrame).toHaveBeenCalledOnceWith(pendingFrame);
      expect(tree.scrollTargetTop).toBeNull();
      expect(tree.scrollFrame.pending).toBeFalse();
      expect(frames.pendingCount()).toBe(0);
    });

    it("stops following when another input changes the panel scroll position", () => {
      tree = new NavigationTree();
      attachFakeScroller();
      const frames = installAnimationFrameHarness();

      tree.scrollToElement({ offsetTop: 500 });
      frames.step(0);
      tree.refs.navigationScroller.scrollTop = 300;
      frames.step(1000 / 120);

      expect(tree.refs.navigationScroller.scrollTop).toBe(300);
      expect(tree.scrollTargetTop).toBeNull();
      expect(tree.scrollFrame.pending).toBeFalse();
      expect(frames.pendingCount()).toBe(0);
    });

    it("coalesces requests to reveal the selection and cancels them when tracking ends", () => {
      tree = new NavigationTree();
      const frames = installAnimationFrameHarness();
      const reveal = spyOn(tree, "scrollToSelectedHeader");
      const request = () => tree.clearQuery({ scrollToSelection: true });
      request();
      request();
      expect(frames.pendingCount()).toBe(1);
      frames.step(16);
      expect(reveal).toHaveBeenCalledTimes(1);

      request();
      tree.refs.navigationScroller.dispatchEvent(new Event("wheel"));
      expect(frames.pendingCount()).toBe(0);
      request();
      tree.resetSource();
      expect(frames.pendingCount()).toBe(0);
      request();
      const stale = window.requestAnimationFrame.calls.mostRecent().args[0];
      tree.destroy();
      stale(32);
      expect(reveal).toHaveBeenCalledTimes(1);
    });

    it("transfers a pending scroll to the adopted document and ignores the old frame", () => {
      tree = new NavigationTree();
      attachFakeScroller();
      const frames = installAnimationFrameHarness();
      tree.animateScrollTo(500);
      const stale = window.requestAnimationFrame.calls.mostRecent().args[0];
      const destination = {
        requestAnimationFrame: jasmine.createSpy("request").and.returnValues(1, 2),
        cancelAnimationFrame: jasmine.createSpy("cancel"),
      };
      Object.defineProperty(tree.element, "ownerDocument", {
        configurable: true,
        value: { defaultView: destination },
      });
      try {
        tree.didAttachToWindow();
        expect(frames.pendingCount()).toBe(0);
        expect(destination.requestAnimationFrame).toHaveBeenCalledTimes(1);
        stale(1000);
        expect(tree.refs.navigationScroller.scrollTop).toBe(0);
        destination.requestAnimationFrame.calls.first().args[0](20);
        expect(tree.refs.navigationScroller.scrollTop).toBeGreaterThan(0);
        tree.resetSource();
        expect(destination.cancelAnimationFrame).toHaveBeenCalledOnceWith(2);
      } finally {
        delete tree.element.ownerDocument;
      }
    });
  });

  describe("panel reopening", () => {
    it("reveals the dock before requesting focus for the main window", async () => {
      spyOn(document, "hasFocus").and.returnValue(false);
      const mainWindow = lumine.workspace.getMainWindow();
      let finishShow;
      const showing = new Promise((resolve) => (finishShow = resolve));
      spyOn(mainWindow, "show").and.returnValue(showing);
      const focus = spyOn(mainWindow, "focus").and.resolveTo();

      const toggling = mainModule.toggleFocus();
      const tree = mainModule.navigationTree;
      expect(lumine.workspace.paneContainerForItem(tree)?.isContentVisible()).toBe(true);
      expect(focus).not.toHaveBeenCalled();

      finishShow();
      await toggling;
      expect(focus).toHaveBeenCalledTimes(1);
    });

    it("does not focus the main window after the requested panel is hidden", async () => {
      spyOn(document, "hasFocus").and.returnValue(false);
      const { promise, resolve } = Promise.withResolvers();
      const mainWindow = lumine.workspace.getMainWindow();
      spyOn(mainWindow, "show").and.returnValue(promise);
      const focus = spyOn(mainWindow, "focus").and.resolveTo();
      const showing = lumine.commands.dispatch(workspaceElement, "navigation-panel:toggle-focus");
      try {
        const tree = mainModule.navigationTree;
        const dock = lumine.workspace.paneContainerForItem(tree);
        expect(dock.isContentVisible()).toBeTrue();
        await lumine.commands.dispatch(workspaceElement, "navigation-panel:hide");
        expect(mainModule.navigationTree).toBe(tree);
        expect(dock.isContentVisible()).toBeFalse();
      } finally {
        resolve();
        await showing;
      }
      expect(focus).not.toHaveBeenCalled();
    });

    async function closeAndReopenPanel() {
      await mainModule.toggleFocus();
      const firstTree = mainModule.navigationTree;
      await pollUntil(() => lumine.workspace.paneForItem(firstTree));
      await pollUntil(() => document.activeElement === firstTree.refs.navigationScroller);
      expect(firstTree.refs.searchEditor.element.contains(document.activeElement)).toBe(false);
      await lumine.workspace.paneForItem(firstTree).destroyItem(firstTree);
      expect(mainModule.navigationTree).toBeNull();

      await mainModule.toggleFocus();
      expect(mainModule.navigationTree).not.toBe(firstTree);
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
      expect(searchElement.contains(document.activeElement)).toBe(true);
    }

    it("focuses search by mouse for an unsupported grammar", async () => {
      const tree = await closeAndReopenPanel();
      expect(tree.element.textContent).toContain("This grammar is not supported");
      const empty = tree.element.querySelector(".panel-empty-state");
      expect(tree.refs.navigationScroller.contains(empty)).toBeTrue();
      expect(empty.contains(tree.element.querySelector(".navigation-search"))).toBeFalse();
      expect(empty.contains(tree.element.querySelector(".navigation-desk"))).toBeFalse();
      expect(empty.getBoundingClientRect().top).toBeGreaterThanOrEqual(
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
      expect(tree.element.querySelector(".panel-empty-state").textContent).toBe("No results");
      tree.focusHeaderList();

      clickSearch(tree);
    });
  });
});
