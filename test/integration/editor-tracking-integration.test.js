const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("built-in editor tracking work", () => {
  let main, editor, tree, observer;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage(path.resolve(__dirname, "../.."))).mainModule;
    const grammar = await lumine.packages.activatePackage("language-javascript");
    await grammar.resourceLoadPromise;
    editor = await lumine.workspace.open();
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.js"));
    const stoppedChanging = new Promise((resolve) => {
      const subscription = editor.onDidStopChanging(() => {
        subscription.dispose();
        resolve();
      });
    });
    editor.setText(
      [
        "//$// First",
        ...Array(9).fill("// First body"),
        "//$$// First child",
        ...Array(29).fill("// Child body"),
        "//$// Second",
        "//$$// Second child",
        ...Array(20).fill("// Second body"),
      ].join("\n"),
    );
    editor.setCursorBufferPosition([0, 0], { autoscroll: false });
    await editor.getBuffer().getLanguageMode().ready;
    await stoppedChanging;
    main.open();
    tree = main.navigationTree;
    tree.visibility = 1;
    await conditionPromise(
      () =>
        main.editor === editor &&
        main.headers?.length === 2 &&
        tree.element.querySelectorAll(".navigation-block").length === 4 &&
        !tree.initializing &&
        !main.builtinEditorAdapter.activeObserver?.isUpdating,
      "initial editor outline",
    );
    observer = main.builtinEditorAdapter.activeObserver;
    await flushMicrotasks();
    observer.updateVisibleItems.cancel();
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("navigation-panel");
    editor?.destroy();
  });

  function watchWork(t) {
    return {
      headers: main.headers,
      rows: [...tree.element.querySelectorAll(".navigation-block")],
      scan: t.mock.method(
        require("../../lib/scanner-javascript").ScannerJavascript.prototype,
        "getHeaders",
      ),
      build: t.mock.method(main.adapterManager, "buildHeaders"),
      update: t.mock.method(tree, "update"),
      filter: t.mock.method(tree, "filter"),
      list: t.mock.method(main.navigationList, "markDirty"),
      publish: t.mock.method(main, "updateAdapterHeaders"),
    };
  }

  function expectStateOnly(work) {
    assert.equal(work.scan.mock.callCount(), 0);
    assert.equal(work.build.mock.callCount(), 0);
    assert.equal(work.update.mock.callCount(), 0);
    assert.equal(work.filter.mock.callCount(), 0);
    assert.equal(work.list.mock.callCount(), 0);
    assert.equal(main.headers, work.headers);
    assert.deepEqual([...tree.element.querySelectorAll(".navigation-block")], work.rows);
  }

  it("marks every covered section before release and restores cursor paths on cancel or commit", async (t) => {
    const work = watchWork(t);
    const drag = editor.beginColumnSelection([0, 0]);
    drag.update([41, 4]);
    await flushMicrotasks();
    assert.equal(editor.getCursorCount(), 1);
    assert.equal(main.headers[0].currentCount, 10);
    assert.equal(main.headers[0].children[0].currentCount, 30);
    assert.equal(main.headers[0].stackCount, 40);
    assert.equal(main.headers[1].currentCount, 1);
    assert.equal(main.headers[1].children[0].currentCount, 1);
    assert.equal(tree.element.querySelectorAll(".navigation-block.current").length, 4);
    drag.update([12, 4]);
    await flushMicrotasks();
    assert.equal(main.headers[0].children[0].currentCount, 3);
    assert.equal(main.headers[1].stackCount, 0);
    drag.cancel();
    await flushMicrotasks();
    assert.equal(main.headers[0].currentCount, 1);
    assert.equal(main.headers[0].children[0].currentCount, 0);
    const extra = editor.beginColumnSelection([40, 1], { preserve: true });
    extra.update([41, 3]);
    await flushMicrotasks();
    assert.equal(main.headers[0].currentCount, 1);
    assert.equal(main.headers[1].children[0].currentCount, 1);
    extra.commit();
    await flushMicrotasks();
    assert.equal(main.headers[1].stackCount, 2);
    assert.equal(main.headers[1].children[0].currentCount, 1);
    expectStateOnly(work);
  });

  it("changes the current section without rescanning, filtering or replacing rows", async (t) => {
    const work = watchWork(t);
    editor.setCursorBufferPosition([41, 0], { autoscroll: false });
    await flushMicrotasks();

    assert.equal(work.publish.mock.callCount(), 1);
    assert.ok(work.publish.mock.calls.at(-1).arguments[1].stateChanges.length > 0);
    assert.equal(main.headers[0].stackCount, 0);
    assert.equal(main.headers[1].stackCount, 1);
    assert.equal(main.headers[1].children[0].currentCount, 1);
    await conditionPromise(
      () =>
        tree.element
          .querySelector(".navigation-block.current")
          ?.textContent.includes("Second child"),
      "current section classes in the panel",
    );
    assert.ok(
      tree.element.querySelector(".navigation-block.current")?.textContent.includes("Second child"),
    );
    expectStateOnly(work);
  });

  it("ignores cursor motion inside a section and a burst returning to the same section", async (t) => {
    const work = watchWork(t);
    editor.setCursorBufferPosition([2, 2], { autoscroll: false });
    editor.setCursorBufferPosition([8, 3], { autoscroll: false });
    await flushMicrotasks();
    editor.setCursorBufferPosition([41, 0], { autoscroll: false });
    editor.setCursorBufferPosition([5, 0], { autoscroll: false });
    await flushMicrotasks();

    assert.equal(work.publish.mock.callCount(), 0);
    assert.equal(main.headers[0].currentCount, 1);
    expectStateOnly(work);
  });

  it("updates a resized viewport at the same scroll position without rebuilding", async (t) => {
    const viewport = t.mock.method(
      editor,
      "getVisibleRowRange",
      ((value) => () => {
        return value;
      })([0, 5]),
    );
    const scroll = t.mock.method(observer.editorView, "getScrollTop", () => 0);
    observer.handleVisibleChange();
    const work = watchWork(t);
    viewport.mock.mockImplementation(
      ((value) => () => {
        return value;
      })([0, 50]),
    );
    observer.editorView.emitter.emit("did-change-scroll-geometry");
    await conditionPromise(
      () => main.headers[1].children[0].visibility === 1,
      "resized editor visibility",
    );

    assert.equal(scroll(), 0);
    assert.equal(work.publish.mock.callCount(), 1);
    expectStateOnly(work);
  });

  it("scrolls with visibility updates and skips repeated unchanged viewport state", async (t) => {
    const viewport = t.mock.method(
      editor,
      "getVisibleRowRange",
      ((value) => () => {
        return value;
      })([0, 5]),
    );
    const scroll = t.mock.method(observer.editorView, "getScrollTop", () => 0);
    observer.handleVisibleChange();
    const work = watchWork(t);
    const refresh = t.mock.method(observer, "handleVisibleChange");
    viewport.mock.mockImplementation(
      ((value) => () => {
        return value;
      })([40, 50]),
    );
    scroll.mock.mockImplementation(() => 1000);
    observer.editorView.emitter.emit("did-change-scroll-top");
    await conditionPromise(
      () => main.headers[1].children[0].visibility === 1,
      "scrolled editor visibility",
    );
    assert.equal(work.publish.mock.callCount(), 1);
    assert.equal(work.publish.mock.calls.at(-1).arguments[1].scrollDirection, 1000);
    assert.notEqual(work.publish.mock.calls.at(-1).arguments[1].visibilityChanges, undefined);

    const refreshCount = refresh.mock.callCount();
    scroll.mock.mockImplementation(() => 1100);
    observer.editorView.emitter.emit("did-change-scroll-top");
    await conditionPromise(
      () => refresh.mock.callCount() > refreshCount,
      "unchanged viewport check",
    );
    assert.equal(work.publish.mock.callCount(), 1);
    expectStateOnly(work);
  });

  it("keeps pending cursor state when scrolling publishes before its microtask", async (t) => {
    const viewport = t.mock.method(
      editor,
      "getVisibleRowRange",
      ((value) => () => {
        return value;
      })([0, 5]),
    );
    t.mock.method(observer.editorView, "getScrollTop", () => 0);
    observer.handleVisibleChange();
    const work = watchWork(t);
    editor.setCursorBufferPosition([41, 0], { autoscroll: false });
    viewport.mock.mockImplementation(
      ((value) => () => {
        return value;
      })([40, 50]),
    );
    observer.handleVisibleChange();
    await flushMicrotasks();

    assert.equal(main.headers[1].children[0].currentCount, 1);
    assert.equal(main.headers[1].children[0].visibility, 1);
    assert.equal(main.headers[0].currentCount, 0);
    assert.equal(main.headers[0].visibility, 0);
    assert.equal(work.publish.mock.callCount(), 1);
    expectStateOnly(work);
  });

  it("navigates to a header using one state update with tracing disabled", async (t) => {
    lumine.config.set("navigation-panel.panel.traceVisible", false);
    const work = watchWork(t);
    await main.builtinEditorAdapter.navigateTo(editor, main.headers[1].children[0], {
      focus: false,
    });
    await flushMicrotasks();

    assert.equal(editor.getCursorBufferPosition().row, 41);
    assert.equal(main.headers[1].children[0].currentCount, 1);
    assert.equal(work.publish.mock.callCount(), 1);
    expectStateOnly(work);
  });

  it("rescans a real source edit and publishes its complete replacement outline", async (t) => {
    const work = watchWork(t);
    editor.setText("//$// Replacement\n//$$// Replacement child\n");
    await conditionPromise(
      () => main.headers?.length === 1 && main.headers[0].text === "Replacement",
      "replacement editor outline",
    );

    assert.equal(work.scan.mock.callCount(), 1);
    assert.equal(work.build.mock.callCount(), 1);
    assert.notEqual(main.headers, work.headers);
    assert.equal(main.headers[0].children[0].text, "Replacement child");
    assert.equal(work.publish.mock.calls.at(-1).arguments[1].stateChanges, undefined);
  });
});
