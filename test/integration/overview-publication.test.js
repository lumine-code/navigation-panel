const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("navigation overview publications", () => {
  let editor, outline;

  beforeEach(async (t) => {
    await lumine.packages.activatePackage(path.resolve(__dirname, "../.."));
    const { BufferOutline } = require("../../lib/buffer-outline");
    editor = lumine.workspace.buildTextEditor();
    const grammar = { scopeName: "source.js" };
    t.mock.method(editor, "getGrammar", () => grammar);
    outline = new BufferOutline(editor.getBuffer());
  });

  afterEach(() => {
    outline.destroy();
    editor.destroy();
  });

  const positions = (points) =>
    points.map(({ startPoint, revel }) => [startPoint.row, startPoint.column, revel]);

  it("keeps the last points through a title edit and seeds a late split only once", async () => {
    editor.setText("//$// First\nbody\n//$$// Child");
    let panel;
    outline.observePanel(editor, (result) => (panel = result.headers));
    const left = [];
    outline.observeMarkers(editor, (points) => left.push(points));
    await waitForFrames(() => panel?.[0]?.children[0]?.text === "Child");
    assert.deepEqual(positions(left[0]), [
      [0, 0, 1],
      [2, 0, 2],
    ]);

    editor.setText("//$// Renamed chapter\nchanged\n//$$// Child");
    outline.request();
    await waitForFrames(() => panel?.[0]?.text === "Renamed chapter");
    assert.equal(left.length, 1);
    const sibling = editor.copy();
    try {
      const right = [];
      outline.observeMarkers(sibling, (points) => right.push(points));
      assert.equal(right.length, 1);
      assert.ok(right[0] === left[0], "Replay the existing projection");
      editor.setText("//$// Renamed chapter\nchanged\n//$// Child");
      outline.request();
      await waitForFrames(() => panel?.length === 2);
      assert.equal(left.length, 2);
      assert.equal(right.length, 2);
      assert.ok(left[1] === right[1], "Splits share the updated positions");
      assert.deepEqual(positions(left[1]), [
        [0, 0, 1],
        [2, 0, 1],
      ]);
      assert.deepEqual(positions(left[0]), [
        [0, 0, 1],
        [2, 0, 2],
      ]);
    } finally {
      sibling.destroy();
    }
  });

  const header = (column) => ({ startPoint: { row: 1, column }, revel: 1, children: [] });

  function publish(headers) {
    outline.cache = { headers };
    outline.publish(outline.cache);
  }

  it("checks columns, order, duplicates and a shortened tail without mutating earlier points", () => {
    const seen = [];
    outline.observeMarkers(editor, (points) => seen.push(points));
    for (const columns of [[1, 5], [1, 5], [1, 6], [6, 1], [6, 1, 1], [6], [], []]) {
      publish(columns.map(header));
    }
    assert.deepEqual(
      seen.map((points) => points.map((point) => point.startPoint.column)),
      [[1, 5], [1, 6], [6, 1], [6, 1, 1], [6], []],
    );
  });

  it("does not adopt mutable adapter points when the scanner takes over", async () => {
    // Prime the scan before attaching a map. Its first projection will be
    // made while handing the buffer back from the external adapter.
    editor.setText("body\n//$// Heading");
    outline.observePanel(editor, () => {});
    await waitForFrames(() => outline.cache?.headers.length === 1);
    const external = outline.useAdapter(editor, {});
    const seen = [];
    outline.observeMarkers(editor, (points) => seen.push(points));
    const item = header(1);
    external.update([item]);
    item.startPoint.column = 0;
    external.update([item]);
    assert.equal(seen.length, 2);
    external.dispose();
    assert.equal(seen.length, 3);
    item.startPoint.column = 12;
    assert.deepEqual(positions(seen.at(-1)), [[1, 0, 1]]);
  });
});
