const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("text editor outline state publications", () => {
  let editor, adapter, lease, observer, publish, scan, markers, viewport, scrollTop, tracing;

  function headers() {
    const heading = (text, row, lastRow, children = [], depth = 1) => ({
      text,
      startPoint: { row, column: 0 },
      endPoint: { row, column: 5 },
      level: depth,
      revel: depth,
      lastRow,
      children,
    });
    return [heading("First", 0, 5, [heading("Child", 2, 5, [], 2)]), heading("Second", 6, 2001)];
  }

  async function observe() {
    lease = adapter.observeHeaders(editor, publish);
    observer = adapter.activeObserver;
    await waitForFrames(() => observer.headers && !observer.isUpdating);
  }

  function rescan() {
    observer.outline.invalidate();
    observer.outline.request();
    return waitForFrames(() => !observer.isUpdating);
  }

  beforeEach(async (t) => {
    await lumine.packages.activatePackage(path.resolve(__dirname, "../.."));
    const grammar = await lumine.packages.activatePackage("language-javascript");
    await grammar.resourceLoadPromise;
    const { EditorAdapter } = require("../../lib/editor-adapter");
    const { EditorMarkers } = require("../../lib/editor-markers");
    const { ScannerJavascript } = require("../../lib/scanner-javascript");
    editor = lumine.workspace.buildTextEditor();
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.js"));
    const stoppedChanging = new Promise((resolve) => {
      const observation = editor.onDidStopChanging(() => {
        observation.dispose();
        resolve();
      });
    });
    editor.setText(Array(2002).fill("// body").join("\n"));
    editor.setCursorBufferPosition([0, 0], { autoscroll: false });
    await stoppedChanging;
    viewport = t.mock.method(
      editor,
      "getVisibleRowRange",
      ((value) => () => {
        return value;
      })([0, 3]),
    );
    scrollTop = t.mock.method(lumine.views.getView(editor), "getScrollTop", () => 0);
    tracing = true;
    publish = t.mock.fn();
    markers = new EditorMarkers();
    markers.markLines = true;
    t.mock.method(markers, "refresh");
    scan = t.mock.method(ScannerJavascript.prototype, "getHeaders", headers);
    adapter = new EditorAdapter({ traceVisible: () => tracing, markers });
    await observe();
    publish.mock.resetCalls();
    scan.mock.resetCalls();
    markers.refresh.mock.resetCalls();
    viewport.mock.resetCalls();
    scrollTop.mock.resetCalls();
  });

  afterEach(() => {
    lease.dispose();
    adapter.destroy();
    editor.destroy();
  });

  it("uses the same cursor counts before and after commitment across short rows", async () => {
    editor.setText(["hello", "a", "", "world", "x", "y", "four", "", "next"].join("\n"));
    await rescan();
    const counts = () => [
      observer.headers[0].currentCount,
      observer.headers[0].stackCount,
      observer.headers[0].children[0].currentCount,
      observer.headers[1].currentCount,
    ];
    const session = editor.beginColumnSelection([0, 2]);
    session.update([8, 4]);
    await Promise.resolve();
    assert.deepEqual(counts(), [1, 2, 1, 2]);
    session.commit();
    await Promise.resolve();
    assert.deepEqual(counts(), [1, 2, 1, 2]);
  });

  it("publishes only affected cursor entries and reuses the structural path index", async () => {
    const tree = observer.headers;
    const paths = observer.headerPaths;
    editor.setCursorBufferPosition([2, 0], { autoscroll: false });
    await Promise.resolve();
    assert.deepEqual(
      publish.mock.calls.map((call) => call.arguments),
      [
        [
          null,
          {
            scrollBoundary: null,
            stateChanges: [
              { path: [0], currentCount: 0, stackCount: 1 },
              { path: [0, 0], currentCount: 1, stackCount: 1 },
            ],
          },
        ],
      ],
    );
    assert.equal(observer.headers, tree);
    assert.equal(observer.headerPaths, paths);
    assert.equal(scan.mock.callCount(), 0);
    assert.equal(markers.refresh.mock.callCount(), 0);
    assert.equal(viewport.mock.callCount(), 0);
    assert.equal(scrollTop.mock.callCount(), 0);
  });

  it("locates cursors in ordered sibling groups without walking the outline on each move", async () => {
    scan.mock.mockImplementation(
      ((value) => () => {
        return value;
      })(
        Array.from({ length: 2000 }, (_, row) => ({
          text: String(row),
          startPoint: { row, column: 0 },
          lastRow: row,
          revel: 1,
          children: [],
        })),
      ),
    );
    await rescan();
    let reads = 0;
    for (const [row, header] of observer.headers.entries()) {
      Object.defineProperty(header.startPoint, "row", {
        get() {
          reads++;
          return row;
        },
      });
    }
    publish.mock.resetCalls();
    editor.setCursorBufferPosition([2, 0], { autoscroll: false });
    await Promise.resolve();
    assert.equal(editor.getLastCursor().navigationItems[0], observer.headers[2]);
    assert.ok(reads < 16);
    reads = 0;
    assert.equal(observer.handleVisibleChange(), false);
    assert.ok(reads === 0);
    assert.equal(publish.mock.callCount(), 1);
  });

  it("keeps the last matching sibling for duplicate and unordered header rows", async () => {
    for (const rows of [
      [0, 2, 2, 9],
      [0, 6, 2, 9],
    ]) {
      scan.mock.mockImplementation(
        ((value) => () => {
          return value;
        })(
          rows.map((row) => ({
            text: String(row),
            startPoint: { row, column: 0 },
            lastRow: row,
            revel: 1,
            children: [],
          })),
        ),
      );
      await rescan();
      editor.setCursorBufferPosition([6, 0], { autoscroll: false });
      await Promise.resolve();
      assert.equal(editor.getLastCursor().navigationItems[0], observer.headers[2]);
    }
  });

  it("does not publish movement within a section or a burst returning to its original section", async () => {
    editor.setCursorBufferPosition([2, 0], { autoscroll: false });
    await Promise.resolve();
    publish.mock.resetCalls();
    editor.setCursorBufferPosition([3, 0], { autoscroll: false });
    await Promise.resolve();
    assert.equal(publish.mock.callCount(), 0);
    editor.setCursorBufferPosition([8, 0], { autoscroll: false });
    editor.setCursorBufferPosition([3, 0], { autoscroll: false });
    await Promise.resolve();
    assert.equal(publish.mock.callCount(), 0);
    assert.equal(observer.headers[0].stackCount, 1);
    assert.equal(observer.headers[0].children[0].currentCount, 1);
    assert.ok(observer.headers[1].currentCount === 0);
  });

  it("coalesces a thousand cursor additions and removals with exact shared ancestor counts", async () => {
    editor.setSelectedBufferRanges(
      Array.from({ length: 1000 }, (_, row) => [
        [row, 0],
        [row, 0],
      ]),
    );
    await Promise.resolve();
    assert.equal(publish.mock.callCount(), 1);
    assert.equal(publish.mock.calls.at(-1).arguments[0], null);
    assert.equal(observer.headers[0].currentCount, 2);
    assert.equal(observer.headers[0].stackCount, 6);
    assert.equal(observer.headers[0].children[0].currentCount, 4);
    assert.equal(observer.headers[1].currentCount, 994);
    publish.mock.resetCalls();
    editor.setSelectedBufferRanges([
      [
        [3, 0],
        [3, 0],
      ],
    ]);
    await Promise.resolve();
    assert.equal(publish.mock.callCount(), 1);
    assert.ok(observer.headers[0].currentCount === 0);
    assert.equal(observer.headers[0].stackCount, 1);
    assert.equal(observer.headers[0].children[0].currentCount, 1);
    assert.ok(observer.headers[1].currentCount === 0);
    assert.equal(scan.mock.callCount(), 0);
  });

  it("merges a pending cursor publication into synchronous viewport changes", async () => {
    editor.setCursorBufferPosition([6, 0], { autoscroll: false });
    viewport.mock.mockImplementation(
      ((value) => () => {
        return value;
      })([6, 9]),
    );
    scrollTop.mock.mockImplementation(() => 120);
    assert.equal(observer.handleVisibleChange(), true);
    await Promise.resolve();
    assert.deepEqual(
      publish.mock.calls.map((call) => call.arguments),
      [
        [
          null,
          {
            scrollBoundary: null,
            scrollDirection: 120,
            stateChanges: [
              { path: [0], currentCount: 0, stackCount: 0, visibility: 0 },
              { path: [1], currentCount: 1, stackCount: 1, visibility: 1 },
              { path: [0, 0], visibility: 0 },
            ],
          },
        ],
      ],
    );
    assert.equal(observer.cursorEmitPending, false);
    assert.ok(observer.pendingCursorChanges.size === 0);
    assert.equal(scan.mock.callCount(), 0);
  });

  it("uses the initial viewport baseline for the first scroll direction", () => {
    viewport.mock.mockImplementation(
      ((value) => () => {
        return value;
      })([6, 9]),
    );
    scrollTop.mock.mockImplementation(() => 120);
    observer.handleVisibleChange();
    assert.deepEqual(
      publish.mock.calls.map((call) => call.arguments),
      [
        [
          null,
          {
            scrollBoundary: null,
            scrollDirection: 120,
            visibilityChanges: [
              { path: [0], visibility: 0 },
              { path: [0, 0], visibility: 0 },
              { path: [1], visibility: 1 },
            ],
          },
        ],
      ],
    );
  });

  it("updates visibility after geometry changes without rescanning at a fixed scroll top", async () => {
    viewport.mock.mockImplementation(
      ((value) => () => {
        return value;
      })([0, 9]),
    );
    observer.editorView.emitter.emit("did-change-scroll-geometry");
    await conditionPromise(() => publish.mock.callCount() > 0);
    assert.deepEqual(
      publish.mock.calls.map((call) => call.arguments),
      [
        [
          null,
          {
            scrollBoundary: null,
            scrollDirection: 0,
            visibilityChanges: [{ path: [1], visibility: 1 }],
          },
        ],
      ],
    );
    assert.equal(scan.mock.callCount(), 0);
  });

  it("keeps viewport work gated while tracing is hidden", async () => {
    tracing = false;
    editor.setCursorBufferPosition([6, 0], { autoscroll: false });
    observer.editorView.emitter.emit("did-change-scroll-geometry");
    observer.editorView.emitter.emit("did-change-scroll-top");
    observer.handleVisibleChange();
    await Promise.resolve();
    assert.equal(publish.mock.calls.at(-1).arguments[0], null);
    assert.ok(publish.mock.calls.at(-1).arguments[1].stateChanges.length > 0);
    assert.equal(viewport.mock.callCount(), 0);
    assert.equal(scrollTop.mock.callCount(), 0);
    assert.equal(scan.mock.callCount(), 0);
  });

  it("does not read viewport geometry or scroll positions during a hidden full scan", async () => {
    tracing = false;
    await rescan();
    assert.equal(scan.mock.callCount(), 1);
    assert.equal(viewport.mock.callCount(), 0);
    assert.equal(scrollTop.mock.callCount(), 0);
    assert.equal(publish.mock.calls.at(-1).arguments[0], observer.headers);
    assert.equal(observer.lastScrollTop, undefined);
  });

  it("publishes deliberate navigation as state, including an unchanged destination", async (t) => {
    tracing = false;
    t.mock.method(editor, "scrollToZone", () => {});
    await adapter.navigateTo(editor, observer.headers[1], { focus: false });
    assert.equal(publish.mock.callCount(), 1);
    assert.equal(publish.mock.calls.at(-1).arguments[0], null);
    assert.ok(publish.mock.calls.at(-1).arguments[1].stateChanges.length > 0);
    publish.mock.resetCalls();
    await adapter.navigateTo(editor, observer.headers[1], { focus: false });
    assert.deepEqual(
      publish.mock.calls.map((call) => call.arguments),
      [[null, { scrollBoundary: null, stateChanges: [] }]],
    );
    assert.equal(scan.mock.callCount(), 0);
    assert.equal(viewport.mock.callCount(), 0);
  });

  it("supersedes a queued state patch with a complete structural publication", async () => {
    editor.setCursorBufferPosition([6, 0], { autoscroll: false });
    observer.emit({ instant: true });
    await Promise.resolve();
    assert.equal(publish.mock.callCount(), 1);
    assert.equal(publish.mock.calls.at(-1).arguments[0], observer.headers);
    assert.partialDeepStrictEqual(publish.mock.calls.at(-1).arguments[1], {
      instant: true,
      scrollBoundary: null,
    });
    assert.ok(observer.pendingCursorChanges.size === 0);
  });

  it("retains final counts after an earlier listener moves a cursor reentrantly", async () => {
    lease.dispose();
    const cursor = editor.getLastCursor();
    let moved = false;
    const reentrant = cursor.onDidChangePosition(() => {
      if (moved) return;
      moved = true;
      cursor.setBufferPosition([6, 0]);
    });
    await observe();
    publish.mock.resetCalls();
    try {
      cursor.setBufferPosition([2, 0]);
      await Promise.resolve();
      assert.equal(publish.mock.callCount(), 1);
      assert.equal(publish.mock.calls.at(-1).arguments[0], null);
      assert.equal(cursor.navigationItems[0], observer.headers[1]);
      assert.ok(observer.headers[0].currentCount === 0);
      assert.ok(observer.headers[0].stackCount === 0);
      assert.ok(observer.headers[0].children[0].currentCount === 0);
      assert.equal(observer.headers[1].currentCount, 1);
      assert.equal(observer.headers[1].stackCount, 1);
    } finally {
      reentrant.dispose();
    }
  });

  it("keeps the published tree and its cursor deltas when marker refresh fails", async () => {
    const previous = observer.headers;
    const paths = observer.headerPaths;
    markers.refresh.mock.mockImplementation(() => {
      editor.setCursorBufferPosition([6, 0], { autoscroll: false });
      throw new Error("Marker refresh failed");
    });
    await rescan();
    assert.equal(observer.headers, previous);
    assert.equal(observer.headerPaths, paths);
    assert.equal(publish.mock.callCount(), 1);
    assert.equal(publish.mock.calls.at(-1).arguments[0], null);
    assert.equal(previous[1].currentCount, 1);
    publish.mock.resetCalls();
    editor.setCursorBufferPosition([2, 0], { autoscroll: false });
    await Promise.resolve();
    assert.equal(
      publish.mock.calls.at(-1).arguments[1].stateChanges.some((change) =>
        require("node:util").isDeepStrictEqual(change, {
          path: [0, 0],
          currentCount: 1,
          stackCount: 1,
        }),
      ),
      true,
    );
  });

  it("keeps cursor publications on the old tree while a replacement is cancelled", async () => {
    const previous = observer.headers;
    const paths = observer.headerPaths;
    let finish;
    scan.mock.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const pending = rescan();
    await waitForFrames(() => finish);
    editor.setCursorBufferPosition([6, 0], { autoscroll: false });
    await Promise.resolve();
    assert.equal(observer.headers, previous);
    assert.equal(observer.headerPaths, paths);
    assert.equal(publish.mock.callCount(), 1);
    assert.equal(publish.mock.calls.at(-1).arguments[0], null);
    observer.outline.invalidate();
    finish(headers());
    await pending;
    assert.equal(observer.headers, previous);
    assert.equal(observer.headerPaths, paths);
    assert.equal(publish.mock.callCount(), 1);
    publish.mock.resetCalls();
    editor.setCursorBufferPosition([2, 0], { autoscroll: false });
    await Promise.resolve();
    assert.equal(
      publish.mock.calls.at(-1).arguments[1].stateChanges.some((change) =>
        require("node:util").isDeepStrictEqual(change, {
          path: [0, 0],
          currentCount: 1,
          stackCount: 1,
        }),
      ),
      true,
    );
  });

  it("cancels queued cursor and viewport publications on teardown", async () => {
    editor.setCursorBufferPosition([6, 0], { autoscroll: false });
    observer.editorView.emitter.emit("did-change-scroll-geometry");
    lease.dispose();
    await Promise.resolve();
    observer.handleVisibleChange();
    assert.equal(publish.mock.callCount(), 0);
    assert.ok(observer.pendingCursorChanges.size === 0);
    assert.equal(scan.mock.callCount(), 0);
  });
});
