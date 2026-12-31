const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  applyStateChanges,
  applyHeaderEdits,
  collectEditorStateChanges,
  mergeStateChanges,
  flatten,
  headerAtOrBefore,
  firstSectionAfter,
} = require("../../lib/header-tree");

function heading(row, children = []) {
  return { startPoint: { row }, children, currentCount: 0, stackCount: 0, visibility: 0 };
}

describe("navigation header tree", () => {
  it("finds tied rows in scanner order and keeps the existing nodes when flattening", () => {
    const child = heading(3);
    const parent = heading(1, [child]);
    const next = heading(3);
    const flat = flatten([parent, next]);
    assert.ok(
      flat[0] === parent && flat[1] === child && flat[2] === next,
      "Preserve document order",
    );
    assert.equal(headerAtOrBefore(flat, 0), undefined);
    assert.ok(headerAtOrBefore(flat, 2) === parent, "Before the next heading");
    assert.ok(headerAtOrBefore(flat, 3) === next, "Last tied heading wins");
    assert.equal(firstSectionAfter([1, 3, 3, 5], 3), 3);
  });

  it("merges cursor and viewport changes while visiting each ancestor once", () => {
    const child = heading(2);
    const sibling = heading(4);
    const parent = heading(1, [child, sibling]);
    const changes = mergeStateChanges(
      [
        { path: [0, 0], currentCount: 1 },
        { path: [0], stackCount: 1 },
      ],
      [
        { path: [0, 0], visibility: 1 },
        { path: [0, 1], visibility: 1 },
      ],
    );
    const affected = applyStateChanges([parent], { stateChanges: changes });
    assert.equal(affected.length, 3);
    assert.ok(
      affected[0] === parent && affected[1] === child && affected[2] === sibling,
      "Publish parent first",
    );
    assert.equal(parent.stackCount, 1);
    assert.equal(child.currentCount, 1);
    assert.equal(child.visibility, 1);
    applyStateChanges([parent], {
      visibilityChanges: [
        { path: [0, 0], currentCount: 0, visibility: 0 },
        { path: [0, 3], visibility: 1 },
      ],
    });
    assert.equal(child.visibility, 0);
    assert.equal(child.currentCount, 1, "Visibility cannot overwrite a cursor");
    assert.equal(parent.visibility, 0, "A missing child cannot update its parent");
  });

  it("collects split changes without accepting a mismatched tree or mutating the source", () => {
    const saved = [heading(0, [heading(2)])];
    const current = [heading(0, [heading(2)])];
    const entry = current[0].children[0];
    entry.currentCount = 1;
    assert.equal(collectEditorStateChanges(saved, [heading(0)]), null);
    const changes = collectEditorStateChanges(saved, current);
    assert.equal(saved[0].children[0].currentCount, 0);
    applyStateChanges(saved, { stateChanges: changes });
    assert.deepEqual(saved, current);
    const { captions, renamed } = applyHeaderEdits(saved, [
      { path: [0, 0], item: { ...entry, text: "Edited" }, renamed: true },
    ]);
    assert.ok(
      renamed && captions[0] === saved[0].children[0],
      "Return the edited presentation node",
    );
    assert.equal(entry.text, undefined);
  });
});
