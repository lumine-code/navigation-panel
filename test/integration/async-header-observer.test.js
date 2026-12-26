const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const packageRoot = path.join(__dirname, "../..");

describe("Asynchronous navigation headings", () => {
  let editor, adapter, lease, observer, publish, markers, scanner, grammar;

  beforeEach(async (t) => {
    await lumine.packages.activatePackage(packageRoot);
    const javascript = await lumine.packages.activatePackage("language-javascript");
    await javascript.resourceLoadPromise;
    grammar = lumine.grammars.grammarForScopeName("source.js");
    const { EditorAdapter } = require("../../lib/editor-adapter");
    const { EditorMarkers } = require("../../lib/editor-markers");
    const { ScannerJavascript } = require("../../lib/scanner-javascript");
    editor = lumine.workspace.buildTextEditor();
    editor.setGrammar(grammar);
    editor.setText("//$// First\nbody\n//$// Second");
    await editor.getBuffer().getLanguageMode().ready;
    publish = t.mock.fn();
    markers = new EditorMarkers();
    markers.markLines = true;
    t.mock.method(markers, "refresh");
    scanner = t.mock.method(ScannerJavascript.prototype, "getHeaders");
    adapter = new EditorAdapter({ markers });
    lease = adapter.observeHeaders(editor, publish);
    observer = adapter.activeObserver;
    await waitForFrames(() => observer.headers?.length === 2 && !observer.isUpdating);
    markers.refresh.mock.resetCalls();
    scanner.mock.resetCalls();
    publish.mock.resetCalls();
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
    scanner.mock.mockImplementationOnce((options) => {
      signal = options.signal;
      return new Promise((resolve) => (finish = resolve));
    });
    rescan();
    await waitForFrames(() => finish);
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
    assert.equal(scan.signal.aborted, true);
    await scan.finish();

    assert.equal(observer.headers, previous);
    assert.equal(markers.refresh.mock.callCount(), 0);
    assert.equal(publish.mock.callCount(), 0);
  });

  it("never publishes or paints a scan completed after teardown", async () => {
    const scan = await startDelayedScan();
    lease.dispose();
    assert.equal(scan.signal.aborted, true);
    await scan.finish();

    assert.equal(markers.refresh.mock.callCount(), 0);
    assert.equal(publish.mock.callCount(), 0);
  });

  it("runs a replacement after discarding the superseded scan", async () => {
    const scan = await startDelayedScan();
    const latest = [];
    scanner.mock.mockImplementation(() => latest);
    rescan();
    assert.equal(scan.signal.aborted, true);
    await scan.finish();
    await waitForFrames(() => !observer.isUpdating);

    assert.deepEqual(observer.headers, latest);
    assert.notEqual(observer.headers, latest);
    assert.equal(markers.refresh.mock.callCount(), 1);
    const [target, ...args] = markers.refresh.mock.calls[0].arguments;
    assert.equal(target, editor);
    assert.deepEqual(args, [latest]);
    assert.equal(publish.mock.callCount(), 1);
    assert.equal(publish.mock.calls.at(-1).arguments[0], observer.headers);
    assert.partialDeepStrictEqual(publish.mock.calls.at(-1).arguments[1], {
      instant: true,
      scrollBoundary: null,
    });
  });

  it("publishes the complete scan before cursor state triggered by marker refresh", async () => {
    markers.refresh.mock.mockImplementation(() => {
      editor.setCursorBufferPosition([2, 0], { autoscroll: false });
    });
    rescan();
    await waitForFrames(() => !observer.isUpdating);
    await flushMicrotasks();

    assert.equal(publish.mock.callCount(), 1);
    const raw = markers.refresh.mock.calls.at(0).arguments[1];
    const headers = publish.mock.calls.at(0).arguments[0];
    assert.equal(headers, observer.headers);
    assert.notEqual(headers, raw);
    assert.equal(publish.mock.calls.at(0).arguments[1].stateChanges, undefined);
    assert.ok(headers[0].currentCount === 0);
    assert.equal(headers[1].currentCount, 1);
    for (const header of raw) {
      assert.equal(header.editor, undefined);
      assert.equal(header.currentCount, undefined);
      assert.equal(header.stackCount, undefined);
      assert.equal(header.visibility, undefined);
    }
  });

  it("resumes after None without waiting for an obsolete scanner to settle", async () => {
    const scan = await startDelayedScan();

    lumine.grammars.assignGrammar(editor, lumine.grammars.nullGrammar);
    assert.equal(observer.headers, null);
    assert.equal(scan.signal.aborted, true);
    lumine.grammars.assignGrammar(editor, grammar);
    await waitForFrames(() => observer.headers?.length === 2 && !observer.isUpdating);
    const latest = observer.headers;
    assert.equal(markers.refresh.mock.callCount(), 1);
    assert.deepEqual(
      markers.refresh.mock.calls.at(0).arguments[1].map((h) => h.text),
      ["First", "Second"],
    );

    await scan.finish();
    assert.equal(observer.headers, latest);
    assert.equal(markers.refresh.mock.callCount(), 1);
    assert.equal(publish.mock.calls.at(-1).arguments[0], latest);
  });

  it("cancels a shared scan only after its last visible consumer leaves", async (t) => {
    markers.markLines = false;
    adapter.outlines.setVisible(editor, true);
    const update = t.mock.fn();
    const overview = adapter.outlines.observeMarkers(editor, update);
    update.mock.resetCalls();
    const scan = await startDelayedScan();
    lease.dispose();
    assert.equal(scan.signal.aborted, false);
    assert.equal(scanner.mock.callCount(), 1);
    overview.dispose();
    assert.equal(scan.signal.aborted, true);
    await scan.finish();
    assert.equal(update.mock.callCount(), 0);
    assert.equal(markers.refresh.mock.callCount(), 0);
    assert.equal(publish.mock.callCount(), 0);
  });

  it("finishes a scan for a visible split after its original editor closes", async (t) => {
    const sibling = editor.copy();
    try {
      adapter.outlines.setVisible(sibling, true);
      const update = t.mock.fn();
      const overview = adapter.outlines.observeMarkers(sibling, update);
      update.mock.resetCalls();
      const scan = await startDelayedScan();
      lease.dispose();
      editor.destroy();
      assert.equal(scan.signal.aborted, false);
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
      assert.equal(scanner.mock.callCount(), 1);
      assert.deepEqual(
        markers.refresh.mock.calls.map((call) => call.arguments),
        [[sibling, result]],
      );
      assert.deepEqual(
        update.mock.calls.map((call) => call.arguments),
        [[[{ startPoint: result[0].startPoint, revel: 1 }]]],
      );
      assert.equal(publish.mock.callCount(), 0);
      overview.dispose();
    } finally {
      sibling.destroy();
    }
  });

  it("stops a delayed publication if a marker consumer edits the shared buffer", async (t) => {
    const sibling = editor.copy();
    const previous = observer.headers;
    let edit = false;
    const first = adapter.outlines.observeMarkers(editor, () => {
      if (!edit) return;
      edit = false;
      sibling.getBuffer().insert([0, 0], "// intro\n");
    });
    const later = t.mock.fn();
    const second = adapter.outlines.observeMarkers(sibling, later);
    try {
      later.mock.resetCalls();
      const scan = await startDelayedScan();
      edit = true;
      await scan.finish([
        { text: "Obsolete", children: [], startPoint: { row: 0, column: 0 }, revel: 1 },
      ]);
      assert.equal(editor.lineTextForBufferRow(0), "// intro");
      assert.equal(later.mock.callCount(), 0);
      assert.equal(publish.mock.callCount(), 0);
      assert.equal(observer.headers, previous);

      observer.outline.request();
      await waitForFrames(() => !observer.isUpdating);
      assert.equal(later.mock.callCount(), 1);
      assert.deepEqual(
        later.mock.calls.at(0).arguments[0].map((point) => point.startPoint.row),
        [1, 3],
      );
      assert.equal(publish.mock.callCount(), 1);
      assert.deepEqual(
        observer.headers.map((header) => header.text),
        ["First", "Second"],
      );
    } finally {
      second.dispose();
      first.dispose();
      sibling.destroy();
    }
  });
});
