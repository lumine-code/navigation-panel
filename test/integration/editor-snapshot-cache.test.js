const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("cached text editor outline snapshots", () => {
  let adapter,
    editor,
    grammar,
    publish,
    scan,
    markers,
    viewport,
    scrollTop,
    tracing,
    leases,
    extras;

  function headings(owner) {
    const heading = (row, lastRow) => ({
      text: owner.lineForRow(row),
      startPoint: { row, column: 0 },
      endPoint: { row, column: 5 },
      lastRow,
      level: 1,
      revel: 1,
      children: [],
      classList: [],
      currentCount: 0,
      stackCount: 0,
    });
    const result = [heading(0, 5), heading(6, 11)];
    Object.defineProperty(result, "outlineStatus", {
      value: { complete: false, omittedRows: 1, headingLimit: false, labelPreviews: 0 },
    });
    return result;
  }

  function setTextAndWait(owner, text) {
    return new Promise((resolve) => {
      const observation = owner.onDidStopChanging(() => {
        observation.dispose();
        resolve();
      });
      owner.setText(text);
      owner.setCursorBufferPosition([0, 0], { autoscroll: false });
    });
  }

  beforeEach(async (t) => {
    await lumine.packages.activatePackage(path.resolve(__dirname, "../.."));
    const { EditorAdapter } = require("../../lib/editor-adapter");
    const { EditorMarkers } = require("../../lib/editor-markers");
    const { ScannerJavascript } = require("../../lib/scanner-javascript");
    leases = [];
    extras = [];
    editor = lumine.workspace.buildTextEditor();
    await setTextAndWait(
      editor,
      Array.from({ length: 12 }, (_, row) => `Heading ${row}`).join("\n"),
    );
    grammar = { scopeName: "source.js" };
    t.mock.method(editor, "getGrammar", () => grammar);
    viewport = t.mock.method(editor, "getVisibleRowRange", globalThis.mockResult.value([0, 3]));
    scrollTop = t.mock.method(lumine.views.getView(editor), "getScrollTop", () => 0);
    tracing = true;
    publish = t.mock.fn();
    scan = t.mock.method(ScannerJavascript.prototype, "getHeaders", function () {
      return headings(this.buffer);
    });
    markers = new EditorMarkers();
    markers.markLines = true;
    t.mock.method(markers, "refresh");
    adapter = new EditorAdapter({ traceVisible: () => tracing, markers });
  });

  afterEach(() => {
    for (const lease of leases) lease.dispose();
    adapter.destroy();
    for (const extra of extras) extra.destroy();
    editor.destroy();
  });

  async function observe(owner = editor, callback = publish) {
    const lease = adapter.observeHeaders(owner, callback);
    leases.push(lease);
    const observer = adapter.activeObserver;
    await conditionPromise(() => !observer.isUpdating);
    return { observer, lease };
  }

  function trackStoppedChanges(t) {
    const subscribe = t.mock.method(editor.getBuffer(), "onDidStopChanging");
    const outline = adapter.outlines.forEditor(editor);
    const [stopped] = subscribe.mock.calls[0].arguments;
    const read = t.mock.fn((row) => [{ newRange: { start: { row }, end: { row } } }]);
    const stop = (row) =>
      stopped({
        get changes() {
          return read(row);
        },
      });
    return { outline, stop, read };
  }

  it("only requests lazy edit ranges for a new scan with a traced viewport", async (t) => {
    const { outline, stop, read } = trackStoppedChanges(t);
    stop(1);
    const external = outline.useAdapter(editor, {});
    stop(1);
    external.dispose();
    assert.ok(!outline.task);

    outline.setVisible(editor, true);
    outline.invalidate();
    stop(1);
    await conditionPromise(() => !outline.task);
    assert.equal(scan.mock.callCount(), 1);
    await observe();
    stop(1);
    assert.equal(scan.mock.callCount(), 1);

    tracing = false;
    outline.invalidate();
    stop(1);
    await conditionPromise(() => !outline.task);
    assert.equal(publish.mock.calls.at(-1).arguments[1].instant, null);
    assert.equal(read.mock.callCount(), 0);

    tracing = true;
    for (const [row, instant] of [
      [1, true],
      [9, null],
    ]) {
      outline.invalidate();
      stop(row);
      stop(row);
      await conditionPromise(() => !outline.task);
      assert.equal(publish.mock.calls.at(-1).arguments[1].instant, instant);
    }
    grammar = { scopeName: "text.plain" };
    stop(1);
    assert.equal(publish.mock.calls.at(-1).arguments[0], null);
    assert.deepEqual(globalThis.callArgs(read), [[1], [9]]);
  });

  it("drops queued reveal ranges when the document or viewport changes owner", async (t) => {
    const { outline, stop } = trackStoppedChanges(t);
    const { lease } = await observe();
    outline.setVisible(editor, true);
    outline.invalidate();
    stop(9);
    editor.getBuffer().insert([0, 0], "Changed ");
    await conditionPromise(() => !outline.task);
    const [latest, options] = publish.mock.calls.at(-1).arguments;
    assert.equal(latest[0].text, "Changed Heading 0");
    assert.equal(options.instant, true);

    outline.invalidate();
    stop(9);
    lease.dispose();
    await observe();
    assert.equal(publish.mock.calls.at(-1).arguments[1].instant, true);
  });

  it("retires adapter markers while hidden or waiting for a scan without flashing on cache hits", async () => {
    const outline = adapter.outlines.forEditor(editor);
    const rows = [];
    leases.push(
      outline.observeMarkers(editor, (points) => rows.push(points.map((p) => p.startPoint.row))),
    );
    outline.setVisible(editor, true);
    await conditionPromise(() => !outline.task);
    function claim() {
      const owner = outline.useAdapter(editor, {});
      owner.update([{ startPoint: { row: 3, column: 0 }, revel: 1, children: [] }]);
      assert.deepEqual(rows.at(-1), [3]);
      assert.equal(markers.getLayer(editor, 1).getMarkerCount(), 1);
      rows.length = 0;
      return owner;
    }

    claim().dispose();
    assert.deepEqual(rows, [[0, 6]]);
    const hidden = claim();
    outline.setVisible(editor, false);
    hidden.dispose();
    assert.deepEqual(rows, [[]]);
    assert.equal(markers.getLayer(editor, 1), undefined);
    outline.setVisible(editor, true);
    assert.deepEqual(rows, [[], [0, 6]]);
    assert.equal(scan.mock.callCount(), 1);

    const pending = claim();
    outline.invalidate();
    pending.dispose();
    assert.deepEqual(rows, [[]]);
    assert.equal(markers.getLayer(editor, 1), undefined);
    await conditionPromise(() => !outline.task);
    assert.deepEqual(rows, [[], [0, 6]]);
    assert.equal(markers.getLayer(editor, 1).getMarkerCount(), 2);
  });

  it("replays an unchanged editor synchronously without scanning or repainting current markers", async () => {
    const initial = await observe();
    const first = publish.mock.calls.at(-1).arguments[0];
    initial.lease.dispose();
    publish.mock.resetCalls();
    scan.mock.resetCalls();
    markers.refresh.mock.resetCalls();

    const lease = adapter.observeHeaders(editor, publish);
    leases.push(lease);
    assert.equal(publish.mock.callCount(), 1);
    const [restored, options] = publish.mock.calls.at(-1).arguments;
    assert.notEqual(restored, first);
    assert.notEqual(restored[0], first[0]);
    assert.notEqual(restored[0].startPoint, first[0].startPoint);
    assert.deepEqual(restored.outlineStatus, first.outlineStatus);
    assert.ok(!Object.keys(restored).includes("outlineStatus"));
    assert.equal(options.editorSnapshot.buffer, editor.getBuffer());
    assert.equal(options.editorSnapshot.revision, editor.getBuffer().getTextRevision());
    assert.equal(options.editorSnapshot.grammar, grammar);
    assert.equal(typeof options.editorSnapshot.config, "string");
    assert.equal(options.editorSnapshot.reusable, true);
    assert.equal(scan.mock.callCount(), 0);
    assert.equal(markers.refresh.mock.callCount(), 0);
  });

  it("reconciles current cursors and viewport instead of replaying cached state", async () => {
    const { lease } = await observe();
    lease.dispose();
    editor.setCursorBufferPosition([6, 0], { autoscroll: false });
    viewport.mock.mockImplementation(globalThis.mockResult.value([6, 9]));
    scrollTop.mock.mockImplementation(() => 500);
    publish.mock.resetCalls();
    scan.mock.resetCalls();
    await observe();
    const headers = publish.mock.calls.at(-1).arguments[0];
    assert.equal(headers[0].currentCount, 0);
    assert.equal(headers[0].stackCount, 0);
    assert.equal(headers[0].visibility, 0);
    assert.equal(headers[1].currentCount, 1);
    assert.equal(headers[1].stackCount, 1);
    assert.equal(headers[1].visibility, 1);
    assert.equal(adapter.activeObserver.lastScrollTop, 500);
    assert.equal(scan.mock.callCount(), 0);
  });

  it("refreshes cleared marker layers from the cached outline without rescanning", async () => {
    const { lease } = await observe();
    lease.dispose();
    markers.clear(editor);
    markers.refresh.mock.resetCalls();
    scan.mock.resetCalls();
    await observe();
    assert.equal(scan.mock.callCount(), 0);
    assert.equal(markers.refresh.mock.callCount(), 1);
    assert.equal(markers.getLayer(editor, 1)?.getMarkerCount() ?? 0, 2);
  });

  it("honors the current runtime marker toggle on a cache hit", async () => {
    const { lease } = await observe();
    lease.dispose();
    markers.markLines = false;
    markers.refresh.mock.resetCalls();
    scan.mock.resetCalls();
    await observe();
    assert.equal(scan.mock.callCount(), 0);
    assert.equal(markers.refresh.mock.callCount(), 0);
    assert.equal(markers.getLayer(editor, 1)?.getMarkerCount() ?? 0, 0);
  });

  it("invalidates an inactive editor snapshot after a real buffer edit", async () => {
    const { lease } = await observe();
    lease.dispose();
    await setTextAndWait(editor, "Changed\n" + Array(11).fill("body").join("\n"));
    scan.mock.resetCalls();
    await observe();
    assert.equal(scan.mock.callCount(), 1);
    assert.equal(publish.mock.calls.at(-1).arguments[0][0].text, "Changed");
  });

  it("invalidates inactive snapshots after grammar identity and scanner settings change", async () => {
    let { lease } = await observe();
    lease.dispose();
    grammar = { scopeName: "source.js" };
    scan.mock.resetCalls();
    ({ lease } = await observe());
    assert.equal(scan.mock.callCount(), 1);
    lease.dispose();
    const depth = lumine.config.get("navigation-panel.editor.maxHeadingDepth");
    lumine.config.set("navigation-panel.editor.maxHeadingDepth", depth === 1 ? 2 : 1);
    scan.mock.resetCalls();
    await observe();
    assert.equal(scan.mock.callCount(), 1);
  });

  it("refreshes relevant active configuration while ignoring panel settings and other scanners", async () => {
    await observe();
    scan.mock.resetCalls();
    const side = lumine.config.get("navigation-panel.panel.defaultSide");
    lumine.config.set("navigation-panel.panel.defaultSide", side === "left" ? "right" : "left");
    lumine.config.set("navigation-panel.scanners.python", false);
    await Promise.resolve();
    assert.equal(scan.mock.callCount(), 0);
    const depth = lumine.config.get("navigation-panel.editor.maxHeadingDepth");
    const changedDepth = depth === 1 ? 2 : 1;
    lumine.config.set("navigation-panel.editor.maxHeadingDepth", changedDepth);
    await conditionPromise(() => scan.mock.callCount() === 1 && !adapter.activeObserver.isUpdating);
    assert.ok(
      publish.mock.calls
        .at(-1)
        .arguments[1].editorSnapshot.config.includes(`"maxDepth":${changedDepth}`),
    );
  });

  it("does not retain snapshots while its scanner is disabled", async () => {
    await observe();
    lumine.config.set("navigation-panel.scanners.javascript", false);
    assert.equal(publish.mock.calls.at(-1).arguments[0], null);
    assert.ok(!adapter.outlines.forEditor(editor).cache);
    assert.equal(publish.mock.calls.at(-1).arguments[1].editorSnapshot.reusable, false);
    scan.mock.resetCalls();
    lumine.config.set("navigation-panel.scanners.javascript", true);
    await conditionPromise(() => scan.mock.callCount() === 1 && !adapter.activeObserver.isUpdating);
  });

  it("cancels the queued replacement when scanner settings return to the cached values", async () => {
    const { observer } = await observe();
    const previous = observer.headers;
    const key = "navigation-panel.editor.maxHeadingDepth";
    const depth = lumine.config.get(key);
    publish.mock.resetCalls();
    scan.mock.resetCalls();
    markers.refresh.mock.resetCalls();
    lumine.config.set(key, depth === 1 ? 2 : 1);
    assert.equal(observer.isUpdating, true);
    lumine.config.set(key, depth);
    await waitForFrames(() => true);
    assert.equal(observer.headers, previous);
    assert.equal(publish.mock.callCount(), 0);
    assert.equal(scan.mock.callCount(), 0);
    assert.equal(markers.refresh.mock.callCount(), 0);
  });

  it("shares SOFiSTiK data across splits and binds new actions to the current editor", async (t) => {
    grammar = { scopeName: "source.sofistik" };
    await setTextAndWait(editor, "+prog aqua\nEND\n");
    const { ScannerSofistik } = require("../../lib/scanner-sofistik");
    const sofistikScan = t.mock.method(ScannerSofistik.prototype, "getHeaders");
    let { lease } = await observe();
    assert.equal(publish.mock.calls.at(-1).arguments[1].editorSnapshot.reusable, false);
    lease.dispose();
    const sibling = editor.copy();
    extras.push(sibling);
    t.mock.method(sibling, "getGrammar", () => grammar);
    t.mock.method(sibling, "getVisibleRowRange", globalThis.mockResult.value([0, 1]));
    ({ lease } = await observe(sibling));
    const icons = "navigation-panel.sofistik.icons";
    const initial = lumine.config.get(icons);
    lumine.config.set(icons, false);
    assert.equal(publish.mock.calls.at(-1).arguments[0][0].display, undefined);
    lumine.config.set(icons, true);
    assert.notEqual(publish.mock.calls.at(-1).arguments[0][0].display, undefined);
    lumine.config.set(icons, initial);
    lease.dispose();
    assert.equal(sofistikScan.mock.callCount(), 1);
    await observe();
    assert.equal(sofistikScan.mock.callCount(), 1);
    const firstEdit = t.mock.method(editor, "setTextInBufferRange");
    const secondEdit = t.mock.method(sibling, "setTextInBufferRange");
    publish.mock.calls.at(-1).arguments[0][0].toggleProg();
    assert.equal(firstEdit.mock.callCount(), 1);
    assert.equal(secondEdit.mock.callCount(), 0);
    assert.equal(editor.lineTextForBufferRow(0), "-prog aqua");
  });

  it("does not cache a cancelled asynchronous scan or deliver its late result", async () => {
    let finish;
    scan.mock.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const lease = adapter.observeHeaders(editor, publish);
    leases.push(lease);
    await conditionPromise(() => finish);
    lease.dispose();
    finish(headings(editor.getBuffer()));
    await flushMicrotasks();
    assert.equal(publish.mock.callCount(), 0);
    assert.ok(!adapter.outlines.forEditor(editor).cache);
    scan.mock.mockImplementation(function () {
      return headings(this.buffer);
    });
    await observe();
    assert.equal(scan.mock.callCount(), 2);
  });

  it("does not cache a failed scan", async () => {
    scan.mock.mockImplementation(() => {
      throw new Error("Failed scan");
    });
    const { lease } = await observe();
    assert.ok(!adapter.outlines.forEditor(editor).cache);
    assert.equal(publish.mock.callCount(), 0);
    lease.dispose();
    scan.mock.mockImplementation(function () {
      return headings(this.buffer);
    });
    await observe();
    assert.equal(scan.mock.callCount(), 2);
  });

  it("prevents a pending scan from repopulating an invalidated cache", async () => {
    let finish;
    scan.mock.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const lease = adapter.observeHeaders(editor, publish);
    leases.push(lease);
    await conditionPromise(() => finish);
    adapter.activeObserver.outline.invalidate();
    finish(headings(editor.getBuffer()));
    await flushMicrotasks();
    assert.equal(publish.mock.callCount(), 0);
    assert.ok(!adapter.outlines.forEditor(editor).cache);
  });

  it("does not overwrite a newer active observer after a reentrant synchronous cache hit", async () => {
    const { lease } = await observe();
    lease.dispose();
    const other = lumine.workspace.buildTextEditor();
    extras.push(other);
    let replacement;
    const old = adapter.observeHeaders(editor, () => {
      replacement = adapter.observeHeaders(other, () => {});
    });
    leases.push(old, replacement);
    assert.equal(adapter.activeObserver.editor, other);
    old.dispose();
    assert.equal(adapter.activeObserver.editor, other);
  });

  it("retains one cursor owner when cached publication reenters the same editor through another item", async (t) => {
    const { lease } = await observe();
    lease.dispose();
    const other = lumine.workspace.buildTextEditor();
    extras.push(other);
    const latest = t.mock.fn();
    let middle, current;
    const original = adapter.observeHeaders(editor, () => {
      middle = adapter.observeHeaders(other, () => {
        current = adapter.observeHeaders(editor, latest);
      });
    });
    leases.push(original, middle, current);
    assert.equal(adapter.activeObserver.editor, editor);
    assert.equal(latest.mock.callCount(), 1);
    latest.mock.resetCalls();
    original.dispose();
    middle.dispose();
    editor.setCursorBufferPosition([6, 0], { autoscroll: false });
    await Promise.resolve();
    assert.equal(latest.mock.callCount(), 1);
    assert.equal(latest.mock.calls.at(-1).arguments[0], null);
    assert.equal(adapter.activeObserver.headers[1].currentCount, 1);
    current.dispose();
    latest.mock.resetCalls();
    editor.setCursorBufferPosition([0, 0], { autoscroll: false });
    await Promise.resolve();
    assert.equal(latest.mock.callCount(), 0);
  });
});
