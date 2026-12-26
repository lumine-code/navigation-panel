const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { EditorAdapter } = require("../../lib/editor-adapter");

describe("editor section navigation scrolling", () => {
  let editor, adapter, subscription, scrollRequests;

  beforeEach(() => {
    editor = lumine.workspace.buildTextEditor();
    editor.setText("first\nsecond\nthird");
    adapter = new EditorAdapter();
    scrollRequests = [];
    subscription = editor.onDidRequestAutoscroll((request) => scrollRequests.push(request));
  });

  afterEach(() => {
    subscription.dispose();
    editor.destroy();
  });

  it("uses the current shared zone for each visited section", async () => {
    lumine.config.set("editor.scrollZone", [10, 60]);
    await adapter.navigateTo(editor, { startPoint: { row: 1 } }, { focus: false });
    assert.deepEqual(editor.getCursorBufferPosition().toArray(), [1, 0]);
    assert.deepEqual(
      scrollRequests.map((request) => request.options.mode),
      [[10, 60]],
    );

    lumine.config.set("editor.scrollZone", [40]);
    await adapter.navigateTo(editor, { startPoint: { row: 2 } }, { focus: false });
    assert.deepEqual(scrollRequests.at(-1).options.mode, [40, 40]);
  });

  it("keeps adding a cursor as a nearest reveal", async () => {
    lumine.config.set("editor.scrollZone", [25]);
    await adapter.navigateTo(editor, { startPoint: { row: 2 } }, { addCursor: true });
    assert.ok(
      ((items, expected) => items.some((item) => isDeepStrictEqual(item, expected)))(
        editor.getCursorBufferPositions().map((point) => point.toArray()),
        [2, 0],
      ),
    );
    assert.deepEqual(scrollRequests.at(-1).options.mode, [0, 100]);
  });

  it("keeps the newer scroll selection when the earlier focused open completes late", async (t) => {
    const workspace = lumine.workspace;
    globalThis.attachToDOM(workspace.getElement());
    await workspace.open(editor);
    const gate = Promise.withResolvers();
    const open = t.mock.method(
      workspace,
      "open",
      ((value) => () => {
        return value;
      })(gate.promise),
    );
    const focus = t.mock.method(lumine.views.getView(editor), "focus", () => {});
    const navigation = adapter.navigateTo(editor, { startPoint: { row: 1 } });
    try {
      const { pane, signal } = open.mock.calls.at(-1).arguments[1];
      assert.equal(pane, workspace.paneForItem(editor));
      assert.equal(signal.aborted, false);
      await adapter.navigateTo(editor, { startPoint: { row: 2 } }, { focus: false });
      assert.equal(signal.aborted, true);
    } finally {
      gate.resolve(editor);
      await navigation;
    }

    assert.deepEqual(editor.getCursorBufferPosition().toArray(), [2, 0]);
    assert.equal(focus.mock.callCount(), 0);
  });

  it("cancels the focused open after another pane becomes active", async (t) => {
    const workspace = lumine.workspace;
    await workspace.open(editor);
    const pane = workspace.paneForItem(editor);
    const other = pane.splitRight({ activate: false });
    const gate = Promise.withResolvers();
    const open = t.mock.method(
      workspace,
      "open",
      ((value) => () => {
        return value;
      })(gate.promise),
    );
    const positionBeforeNavigation = editor.getCursorBufferPosition().toArray();
    const navigation = adapter.navigateTo(editor, { startPoint: { row: 2 } });
    try {
      assert.equal(open.mock.calls.at(-1).arguments[1].signal.aborted, false);
      other.activate();
      assert.equal(open.mock.calls.at(-1).arguments[1].signal.aborted, true);
    } finally {
      gate.resolve(editor);
      await navigation;
    }

    assert.deepEqual(editor.getCursorBufferPosition().toArray(), positionBeforeNavigation);
  });

  it("retires the focused open and retained actions when the adapter is destroyed", async (t) => {
    const workspace = lumine.workspace;
    await workspace.open(editor);
    const gate = Promise.withResolvers();
    const open = t.mock.method(
      workspace,
      "open",
      ((value) => () => {
        return value;
      })(gate.promise),
    );
    const positionBeforeNavigation = editor.getCursorBufferPosition().toArray();
    const navigation = adapter.navigateTo(editor, { startPoint: { row: 2 } });
    try {
      adapter.destroy();
      assert.equal(open.mock.calls.at(-1).arguments[1].signal.aborted, true);
      await adapter.navigateTo(editor, { startPoint: { row: 1 } }, { focus: false });
    } finally {
      gate.resolve(editor);
      await navigation;
    }

    assert.deepEqual(editor.getCursorBufferPosition().toArray(), positionBeforeNavigation);
  });
});
