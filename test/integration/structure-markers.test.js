const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("incremental heading markers", () => {
  const tree = "//$// Top\n//$// Group\n//$$$// Child\n//$$$$// Leaf\n//$// Next";
  let editor, buffer, markers, scanner, editHeadings, previous;

  beforeEach(async () => {
    await lumine.packages.activatePackage(path.resolve(__dirname, "../.."));
    const { EditorMarkers } = require("../../lib/editor-markers");
    const { ScannerJavascript } = require("../../lib/scanner-javascript");
    ({ editHeadings } = require("../../lib/outline-edit"));
    editor = lumine.workspace.buildTextEditor();
    buffer = editor.getBuffer();
    scanner = new ScannerJavascript(buffer);
    markers = new EditorMarkers();
    markers.markLines = true;
    markers.markerUserLevel = false;
    markers.markerType = "line";
  });

  afterEach(() => {
    markers.destroy();
    editor.destroy();
  });

  function start(text) {
    editor.setText(text);
    previous = scanner.getHeaders();
    markers.refresh(editor, previous);
  }

  function update(first, last = first, delta = 0) {
    const change = { previous, first, last, delta, scannerName: "javascript" };
    const { headers, structure } = editHeadings(change, scanner);
    const applied = markers.refreshStructure(
      editor,
      structure,
      headers,
      new AbortController().signal,
    );
    previous = headers;
    return applied;
  }

  function layer(level) {
    return markers.getLayer(editor, level);
  }

  function marker(level, row) {
    return layer(level).findMarkers({ startRow: row })[0];
  }

  it("only touches the inserted and deleted heading among identical shifted rows", (t) => {
    const heading = "//$// Heading";
    start(Array(500).fill(heading).join("\n"));
    const next = marker(1, 430);
    const all = t.mock.method(layer(1), "getMarkers");
    const mark = t.mock.method(layer(1), "markRange");
    buffer.insert([430, 0], heading + "\n");
    assert.ok(update(430, 430, 1));
    const added = marker(1, 430);
    assert.ok(marker(1, 431) === next, "Keep the original marker on its shifted heading");
    assert.equal(layer(1).getMarkerCount(), 501);
    buffer.delete([
      [430, 0],
      [431, 0],
    ]);
    assert.ok(!added.isValid());
    assert.ok(update(430, 431, -1));
    assert.ok(added.isDestroyed());
    assert.ok(marker(1, 430) === next, "Keep the same marker after deletion");
    assert.equal(layer(1).getMarkerCount(), 500);
    assert.equal(all.mock.callCount(), 0);
    assert.equal(mark.mock.callCount(), 1);
    assert.ok(markers.isCurrent(editor, previous));
  });

  it("publishes only the final levels in both splits when reparenting a branch and undoing", () => {
    start(tree);
    const sibling = editor.copy();
    const tail = marker(1, 4);
    try {
      markers.observeEditor(sibling);
      function expectUpdate(expected) {
        const views = [editor, sibling];
        const updates = [[], []];
        const subscriptions = views.map((view, i) =>
          view.onDidUpdateDecorations(() => {
            const levels = [];
            for (const { properties, bufferRange } of Object.values(
              view.decorationsStateForScreenRowRange(0, view.getScreenLineCount()),
            )) {
              const level = /\bnavigation-marker-(\d+)\b/.exec(properties.class);
              if (level) levels[bufferRange.start.row] = Number(level[1]);
            }
            updates[i].push(levels);
          }),
        );
        try {
          assert.ok(update(1));
          for (const snapshots of updates) {
            assert.ok(snapshots.length);
            for (const levels of snapshots) assert.deepEqual(levels, expected);
          }
        } finally {
          for (const subscription of subscriptions) subscription.dispose();
        }
      }
      buffer.insert([1, 3], "$");
      expectUpdate([1, 2, 3, 4, 1]);
      const leaf = layer(4);
      assert.ok(markers.getLayer(sibling, 4) === leaf, "Share the newly created layer");
      buffer.undo();
      expectUpdate([1, 1, 2, 3, 1]);
      assert.ok(leaf.isDestroyed());
      assert.ok(marker(1, 4) === tail, "Preserve the following root");
    } finally {
      sibling.destroy();
    }
  });

  it("leaves declared levels intact when descendants shift under a new parent", () => {
    markers.markerUserLevel = true;
    start(tree);
    const child = marker(3, 2);
    const leaf = marker(4, 3);
    buffer.insert([1, 11], "\n//$$// Group 2");
    assert.ok(update(1, 1, 1));
    assert.ok(marker(3, 3) === child, "Keep the shifted child");
    assert.ok(marker(4, 4) === leaf, "Keep the shifted grandchild");
    assert.ok(marker(2, 2).isValid());
  });

  it("requests full reconciliation before writing to an incomplete layer", () => {
    start(tree);
    const group = marker(1, 1);
    marker(1, 4).destroy();
    buffer.insert([1, 3], "$");
    assert.equal(update(1), false);
    assert.ok(!group.isDestroyed());
    markers.refresh(editor, previous);
    assert.ok(marker(1, 4).isValid());
    assert.ok(marker(2, 1).isValid());
  });

  it("abandons stale moves when a marker listener synchronously edits the buffer", () => {
    start(tree);
    marker(1, 1).onDidDestroy(() => buffer.insert([0, 0], "\n"));
    buffer.insert([1, 3], "$");
    assert.ok(update(1));
    assert.ok(!markers.isCurrent(editor, previous));
    assert.ok(!layer(4));
    markers.refresh(editor, scanner.getHeaders());
    assert.ok(marker(2, 2).isValid());
    assert.ok(marker(4, 4).isValid());
  });

  it("discards a result superseded while the new layer is published", () => {
    start("body");
    buffer.insert([0, 0], "//$// ");
    const subscription = editor.onDidUpdateDecorations(() => {
      subscription.dispose();
      buffer.insert([0, 0], "\n");
    });
    assert.ok(update(0));
    assert.ok(!markers.isCurrent(editor, previous));
    assert.ok(marker(1, 1).isValid());
  });
});
