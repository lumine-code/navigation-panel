const path = require("node:path");

const packageRoot = path.join(__dirname, "..");

describe("Asynchronous navigation headings", () => {
  let editor, adapter, lease, observer, publish, markers, scanner, grammar;

  beforeEach(async () => {
    await lumine.packages.activatePackage(packageRoot);
    const javascript = await lumine.packages.activatePackage("language-javascript");
    await javascript.resourceLoadPromise;
    grammar = lumine.grammars.grammarForScopeName("source.js");
    const { EditorAdapter } = require("../lib/editor-adapter");
    const { EditorMarkers } = require("../lib/editor-markers");
    const { ScannerJavascript } = require("../lib/scanner-javascript");
    editor = lumine.workspace.buildTextEditor();
    editor.setGrammar(grammar);
    editor.setText("//$// First\nbody\n//$// Second");
    await editor.getBuffer().getLanguageMode().ready;
    publish = jasmine.createSpy("publish");
    markers = new EditorMarkers();
    markers.markLines = true;
    spyOn(markers, "refresh").and.callThrough();
    scanner = spyOn(ScannerJavascript.prototype, "getHeaders").and.callThrough();
    adapter = new EditorAdapter({ markers });
    lease = adapter.observeHeaders(editor, publish);
    observer = adapter.activeObserver;
    await waitForFrames(() => observer.headers?.length === 2 && !observer.isUpdating);
    markers.refresh.calls.reset();
    scanner.calls.reset();
    publish.calls.reset();
  });

  afterEach(() => {
    lease.dispose();
    adapter.destroy();
    editor.destroy();
  });

  function rescan() {
    observer.outline.invalidate();
    observer.outline.request();
  }

  async function startDelayedScan() {
    let finish, signal;
    scanner.and.callFake((options) => {
      signal = options.signal;
      return new Promise((resolve) => (finish = resolve));
    });
    rescan();
    await waitForFrames(() => finish);
    scanner.and.callThrough();
    return {
      signal,
      finish: async (
        result = [{ text: "Stale", children: [], startPoint: { row: 0, column: 0 } }],
      ) => {
        finish(result);
        await flushMicrotasks();
      },
    };
  }

  it("cancels on the first edit and keeps the previous headers until the next idle scan", async () => {
    const previous = observer.headers;
    const scan = await startDelayedScan();

    editor.insertText("x");
    expect(scan.signal.aborted).toBe(true);
    await scan.finish();

    expect(observer.headers).toBe(previous);
    expect(markers.refresh).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("never publishes or paints a scan completed after teardown", async () => {
    const scan = await startDelayedScan();
    lease.dispose();
    expect(scan.signal.aborted).toBe(true);
    await scan.finish();

    expect(markers.refresh).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("runs a replacement after discarding the superseded scan", async () => {
    const scan = await startDelayedScan();
    const latest = [];
    scanner.and.returnValue(latest);
    rescan();
    expect(scan.signal.aborted).toBe(true);
    await scan.finish();
    await waitForFrames(() => !observer.isUpdating);

    expect(observer.headers).toEqual(latest);
    expect(observer.headers).not.toBe(latest);
    expect(markers.refresh).toHaveBeenCalledOnceWith(editor, latest);
    expect(publish.calls.count()).toBe(1);
    expect(publish.calls.mostRecent().args[0]).toBe(observer.headers);
    expect(publish.calls.mostRecent().args[1]).toEqual(
      jasmine.objectContaining({ instant: true, scrollBoundary: null }),
    );
  });

  it("publishes the complete scan before cursor state triggered by marker refresh", async () => {
    markers.refresh.and.callFake(() => {
      editor.setCursorBufferPosition([2, 0], { autoscroll: false });
    });
    rescan();
    await waitForFrames(() => !observer.isUpdating);
    await flushMicrotasks();

    expect(publish).toHaveBeenCalledTimes(1);
    const raw = markers.refresh.calls.first().args[1];
    const headers = publish.calls.first().args[0];
    expect(headers).toBe(observer.headers);
    expect(headers).not.toBe(raw);
    expect(publish.calls.first().args[1].stateChanges).toBeUndefined();
    expect(headers[0].currentCount).toBe(0);
    expect(headers[1].currentCount).toBe(1);
    for (const header of raw) {
      expect(header.editor).toBeUndefined();
      expect(header.currentCount).toBeUndefined();
      expect(header.stackCount).toBeUndefined();
      expect(header.visibility).toBeUndefined();
    }
  });

  it("resumes after None without waiting for an obsolete scanner to settle", async () => {
    const scan = await startDelayedScan();

    lumine.grammars.assignGrammar(editor, lumine.grammars.nullGrammar);
    expect(observer.headers).toBeNull();
    expect(scan.signal.aborted).toBe(true);
    lumine.grammars.assignGrammar(editor, grammar);
    await waitForFrames(() => observer.headers?.length === 2 && !observer.isUpdating);
    const latest = observer.headers;
    expect(markers.refresh).toHaveBeenCalledTimes(1);
    expect(markers.refresh.calls.first().args[1].map((h) => h.text)).toEqual(["First", "Second"]);

    await scan.finish();
    expect(observer.headers).toBe(latest);
    expect(markers.refresh).toHaveBeenCalledTimes(1);
    expect(publish.calls.mostRecent().args[0]).toBe(latest);
  });

  it("cancels a shared scan only after its last visible consumer leaves", async () => {
    markers.markLines = false;
    adapter.outlines.setVisible(editor, true);
    const update = jasmine.createSpy("overview markers");
    const overview = adapter.outlines.observeMarkers(editor, update);
    update.calls.reset();
    const scan = await startDelayedScan();
    lease.dispose();
    expect(scan.signal.aborted).toBeFalse();
    expect(scanner).toHaveBeenCalledTimes(1);
    overview.dispose();
    expect(scan.signal.aborted).toBeTrue();
    await scan.finish();
    expect(update).not.toHaveBeenCalled();
    expect(markers.refresh).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("finishes a scan for a visible split after its original editor closes", async () => {
    const sibling = editor.copy();
    try {
      adapter.outlines.setVisible(sibling, true);
      const update = jasmine.createSpy("overview markers");
      const overview = adapter.outlines.observeMarkers(sibling, update);
      update.calls.reset();
      const scan = await startDelayedScan();
      lease.dispose();
      editor.destroy();
      expect(scan.signal.aborted).toBeFalse();
      const result = [
        {
          text: "Second",
          startPoint: { row: 2, column: 0 },
          endPoint: { row: 2, column: 12 },
          level: 1,
          revel: 1,
          children: [],
        },
      ];
      await scan.finish(result);
      expect(scanner).toHaveBeenCalledTimes(1);
      expect(markers.refresh).toHaveBeenCalledOnceWith(sibling, result);
      expect(update).toHaveBeenCalledOnceWith([{ startPoint: result[0].startPoint, revel: 1 }]);
      expect(publish).not.toHaveBeenCalled();
      overview.dispose();
    } finally {
      sibling.destroy();
    }
  });

  it("stops a delayed publication if a marker consumer edits the shared buffer", async () => {
    const sibling = editor.copy();
    const previous = observer.headers;
    let edit = false;
    const first = adapter.outlines.observeMarkers(editor, () => {
      if (!edit) return;
      edit = false;
      sibling.getBuffer().insert([0, 0], "// intro\n");
    });
    const later = jasmine.createSpy("remaining marker consumer");
    const second = adapter.outlines.observeMarkers(sibling, later);
    try {
      later.calls.reset();
      const scan = await startDelayedScan();
      edit = true;
      await scan.finish([
        { text: "Obsolete", children: [], startPoint: { row: 0, column: 0 }, revel: 1 },
      ]);
      expect(editor.lineTextForBufferRow(0)).toBe("// intro");
      expect(later).not.toHaveBeenCalled();
      expect(publish).not.toHaveBeenCalled();
      expect(observer.headers).toBe(previous);

      observer.outline.request();
      await waitForFrames(() => !observer.isUpdating);
      expect(later).toHaveBeenCalledTimes(1);
      expect(later.calls.first().args[0].map((point) => point.startPoint.row)).toEqual([1, 3]);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(observer.headers.map((header) => header.text)).toEqual(["First", "Second"]);
    } finally {
      second.dispose();
      first.dispose();
      sibling.destroy();
    }
  });
});
