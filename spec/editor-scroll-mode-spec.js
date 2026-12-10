const { EditorAdapter } = require("../lib/editor-adapter");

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
    expect(editor.getCursorBufferPosition().toArray()).toEqual([1, 0]);
    expect(scrollRequests.map((request) => request.options.mode)).toEqual([[10, 60]]);

    lumine.config.set("editor.scrollZone", [40]);
    await adapter.navigateTo(editor, { startPoint: { row: 2 } }, { focus: false });
    expect(scrollRequests.at(-1).options.mode).toEqual([40, 40]);
  });

  it("keeps adding a cursor as a nearest reveal", async () => {
    lumine.config.set("editor.scrollZone", [25]);
    await adapter.navigateTo(editor, { startPoint: { row: 2 } }, { addCursor: true });
    expect(editor.getCursorBufferPositions().map((point) => point.toArray())).toContain([2, 0]);
    expect(scrollRequests.at(-1).options.mode).toEqual([0, 100]);
  });

  it("keeps the newer scroll selection when the earlier focused open completes late", async () => {
    const workspace = lumine.workspace;
    jasmine.attachToDOM(workspace.getElement());
    await workspace.open(editor);
    const gate = Promise.withResolvers();
    const open = spyOn(workspace, "open").and.returnValue(gate.promise);
    const focus = spyOn(lumine.views.getView(editor), "focus");
    const navigation = adapter.navigateTo(editor, { startPoint: { row: 1 } });
    try {
      const { pane, signal } = open.calls.mostRecent().args[1];
      expect(pane).toBe(workspace.paneForItem(editor));
      expect(signal.aborted).toBe(false);
      await adapter.navigateTo(editor, { startPoint: { row: 2 } }, { focus: false });
      expect(signal.aborted).toBe(true);
    } finally {
      gate.resolve(editor);
      await navigation;
    }

    expect(editor.getCursorBufferPosition().toArray()).toEqual([2, 0]);
    expect(focus).not.toHaveBeenCalled();
  });

  it("cancels the focused open after another pane becomes active", async () => {
    const workspace = lumine.workspace;
    await workspace.open(editor);
    const pane = workspace.paneForItem(editor);
    const other = pane.splitRight({ activate: false });
    const gate = Promise.withResolvers();
    const open = spyOn(workspace, "open").and.returnValue(gate.promise);
    const positionBeforeNavigation = editor.getCursorBufferPosition().toArray();
    const navigation = adapter.navigateTo(editor, { startPoint: { row: 2 } });
    try {
      expect(open.calls.mostRecent().args[1].signal.aborted).toBe(false);
      other.activate();
      expect(open.calls.mostRecent().args[1].signal.aborted).toBe(true);
    } finally {
      gate.resolve(editor);
      await navigation;
    }

    expect(editor.getCursorBufferPosition().toArray()).toEqual(positionBeforeNavigation);
  });

  it("retires the focused open and retained actions when the adapter is destroyed", async () => {
    const workspace = lumine.workspace;
    await workspace.open(editor);
    const gate = Promise.withResolvers();
    const open = spyOn(workspace, "open").and.returnValue(gate.promise);
    const positionBeforeNavigation = editor.getCursorBufferPosition().toArray();
    const navigation = adapter.navigateTo(editor, { startPoint: { row: 2 } });
    try {
      adapter.destroy();
      expect(open.calls.mostRecent().args[1].signal.aborted).toBe(true);
      await adapter.navigateTo(editor, { startPoint: { row: 1 } }, { focus: false });
    } finally {
      gate.resolve(editor);
      await navigation;
    }

    expect(editor.getCursorBufferPosition().toArray()).toEqual(positionBeforeNavigation);
  });
});
