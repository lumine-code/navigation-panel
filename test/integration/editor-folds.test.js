const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("navigation-panel section folding", () => {
  let editor, folds;

  beforeEach(async () => {
    await lumine.packages.activatePackage(path.join(__dirname, "../.."));
    folds = require("../../lib/editor-folds");
    editor = lumine.workspace.buildTextEditor();
    editor.setText(Array.from({ length: 12 }, (_, i) => `row ${i}`).join("\n"));
  });

  afterEach(() => {
    editor.destroy();
  });

  function header(row, classList = [], children = []) {
    return { startPoint: { row, column: 0 }, classList, children, revel: 1 };
  }

  function ranges() {
    return editor.displayLayer.foldRangesSnapshot().map((range) => range.serialize());
  }

  it("applies a table in one display change without intermediate selections", (t) => {
    editor.setSelectedBufferRanges([
      [
        [2, 1],
        [2, 3],
      ],
      [
        [5, 0],
        [5, 2],
      ],
    ]);
    const selected = editor.getSelectedBufferRanges();
    const selection = t.mock.method(editor, "setSelectedBufferRange");
    const update = t.mock.fn();
    const subscription = editor.displayLayer.onDidChange(update);
    try {
      folds.foldAsTable(editor, [header(2, [], [header(5)]), header(6), header(9)]);
      assert.deepEqual(ranges(), [
        [
          [0, 0],
          [1, 5],
        ],
        [
          [2, 5],
          [4, 5],
        ],
        [
          [6, 5],
          [8, 5],
        ],
        [
          [9, 5],
          [11, 6],
        ],
      ]);
      assert.equal(update.mock.callCount(), 1);
      assert.equal(selection.mock.callCount(), 0);
      assert.deepEqual(editor.getSelectedBufferRanges(), selected);
    } finally {
      subscription.dispose();
    }
  });

  it("filters both ends of a table and coalesces duplicate adapter positions", () => {
    const headers = [
      { children: [header(2, ["info"]), header(2)] },
      header(5, ["error"]),
      header(7, ["info"]),
      header(9, ["warning"]),
      {},
    ];
    folds.foldAsTable(editor, headers, "info");
    assert.deepEqual(ranges(), [
      [
        [2, 5],
        [4, 5],
      ],
      [
        [7, 5],
        [8, 5],
      ],
    ]);
    folds.foldAsTable(editor, headers, "warning");
    assert.deepEqual(ranges(), [
      [
        [9, 5],
        [11, 6],
      ],
    ]);
    folds.foldAsTable(editor, headers, "success");
    assert.deepEqual(ranges(), []);
  });

  it("stops at the first unscanned section when the heading limit was reached", () => {
    const headers = [header(0), { ...header(3), lastRow: 6 }];
    headers.outlineStatus = { headingLimit: true };
    folds.foldAsTable(editor, headers);
    assert.deepEqual(ranges(), [
      [
        [0, 5],
        [2, 5],
      ],
      [
        [3, 5],
        [6, 5],
      ],
    ]);
    editor.unfoldAll();
    editor.setCursorBufferPosition([8, 0]);
    folds.foldSectionAt(editor, headers);
    assert.deepEqual(ranges(), []);
    editor.setCursorBufferPosition([4, 0]);
    folds.foldSectionAt(editor, headers);
    assert.deepEqual(ranges(), [
      [
        [3, 5],
        [6, 5],
      ],
    ]);
  });

  it("ignores positionless entries and never folds a previous branch at a requested depth", () => {
    const headers = [{}, header(0, [], [{ ...header(2), revel: 2 }]), header(6), {}];
    editor.setCursorBufferPosition([7, 0]);
    folds.foldSectionAt(editor, headers, 2);
    assert.deepEqual(ranges(), []);
    editor.setCursorBufferPosition([4, 0]);
    folds.foldSectionAt(editor, headers, 2);
    assert.deepEqual(ranges(), [
      [
        [2, 5],
        [5, 5],
      ],
    ]);
  });
});
