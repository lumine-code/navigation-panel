const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("editor outline tracking before the first header", () => {
  let adapter, editor, observer, publish, viewport, scrollTop, tracing;

  beforeEach(async (t) => {
    await lumine.packages.activatePackage(path.resolve(__dirname, "../.."));
    const grammar = await lumine.packages.activatePackage("language-javascript");
    await grammar.resourceLoadPromise;
    editor = lumine.workspace.buildTextEditor();
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.js"));
    editor.setText([...Array(200).fill(""), "//$// First", "//$// Second"].join("\n"));
    editor.setCursorBufferPosition([0, 0], { autoscroll: false });
    await editor.getBuffer().getLanguageMode().ready;
    viewport = t.mock.method(
      editor,
      "getVisibleRowRange",
      ((value) => () => {
        return value;
      })([0, 10]),
    );
    scrollTop = t.mock.method(lumine.views.getView(editor), "getScrollTop", () => 0);
    tracing = true;
    publish = t.mock.fn();
    const { EditorAdapter } = require("../../lib/editor-adapter");
    adapter = new EditorAdapter({ traceVisible: () => tracing });
    adapter.observeHeaders(editor, publish);
    observer = adapter.activeObserver;
    await conditionPromise(() => observer.headers?.length === 2);
    publish.mock.resetCalls();
  });

  afterEach(async () => {
    adapter?.destroy();
    editor?.destroy();
    await lumine.packages.deactivatePackage("navigation-panel");
  });

  it("keeps publishing the start boundary while scrolling with no visible-state changes", () => {
    assert.equal(observer.scrollBoundary, "start");
    observer.handleVisibleChange();
    viewport.mock.mockImplementation(
      ((value) => () => {
        return value;
      })([30, 40]),
    );
    scrollTop.mock.mockImplementation(() => 600);
    observer.handleVisibleChange();

    assert.equal(publish.mock.callCount(), 2);
    assert.deepEqual(publish.mock.calls.at(-1).arguments[1], {
      scrollBoundary: "start",
      scrollDirection: 600,
      visibilityChanges: [],
    });
    assert.equal(
      observer.headers.every((header) => header.visibility === 0),
      true,
    );
  });

  it("retains the viewport boundary when the cursor belongs to a later header", async () => {
    editor.setCursorBufferPosition([201, 0], { autoscroll: false });
    await flushMicrotasks();

    assert.equal(publish.mock.calls.at(-1).arguments[1].scrollBoundary, "start");
    assert.equal(observer.headers[1].currentCount, 1);
    assert.equal(observer.headers[1].visibility, 0);
  });

  it("clears the boundary as soon as the first header enters the viewport", () => {
    viewport.mock.mockImplementation(
      ((value) => () => {
        return value;
      })([190, 200]),
    );
    observer.handleVisibleChange();

    assert.equal(publish.mock.calls.at(-1).arguments[1].scrollBoundary, null);
    assert.equal(observer.headers[0].visibility, 1);

    viewport.mock.mockImplementation(
      ((value) => () => {
        return value;
      })([80, 90]),
    );
    observer.handleVisibleChange();
    assert.equal(publish.mock.calls.at(-1).arguments[1].scrollBoundary, "start");
  });

  it("does not infer a start boundary from an empty outline", async () => {
    editor.setText("Plain text\nwithout headings");
    observer.outline.request();
    await conditionPromise(() => observer.headers?.length === 0);

    assert.deepEqual(observer.headers, []);
    assert.equal(publish.mock.calls.at(-1).arguments[1].scrollBoundary, null);
  });

  it("does no viewport tracking when tracing is disabled", () => {
    tracing = false;
    viewport.mock.resetCalls();
    assert.equal(observer.handleVisibleChange(), false);
    assert.equal(viewport.mock.callCount(), 0);
    assert.equal(publish.mock.callCount(), 0);
    observer.emit();
    assert.equal(publish.mock.calls.at(-1).arguments[1].scrollBoundary, null);
  });

  it("clears the panel's viewport boundary when tracing is disabled", async () => {
    observer.destroy();
    const main = lumine.packages.getActivePackage("navigation-panel").mainModule;
    const tree = main.getNavigationTree();
    main.adapterSubscribe(main.builtinEditorAdapter, editor);
    await conditionPromise(() => main.headers?.length === 2);
    main.updateAdapterHeaders(null, { scrollBoundary: "start", stateChanges: [] });
    assert.equal(tree.scrollBoundary, "start");

    lumine.config.set("navigation-panel.panel.traceVisible", false);

    assert.equal(main.scrollBoundary, null);
    assert.equal(tree.scrollBoundary, null);
  });
});
