const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const HeaderSearch = require("../../lib/header-search");

const highlight = (text, indexes) => ({ text, indexes });
const create = (id, text = `Section ${id} • Łódź Ægir`) => ({
  id,
  text,
  startPoint: { row: id, column: 0 },
  children: [],
});

function checkSearch(search, results, byItem, items) {
  const expected = lumine.tools.fuzzyMatcher
    .setCandidates(
      items.map((item) => item.text),
      { ignoreDiacritics: true },
    )
    .match(search.query, { recordMatchIndexes: true })
    .sort((a, b) => b.score - a.score || a.id - b.id);
  assert.equal(results.length, expected.length);
  assert.equal(byItem.size, expected.length);
  for (const [rank, { id, score, matchIndexes }] of expected.entries()) {
    const row = results[rank];
    assert.ok(row.sourceItem === items[id], "Original item in document order for ties");
    assert.ok(byItem.get(items[id]) === row, "Lookup points to the ranked row");
    assert.equal(row.index, id);
    assert.equal(row.score, score);
    assert.deepEqual(row.renderMatch(row), { text: items[id].text, indexes: matchIndexes });
  }
}

describe("filtered structural edits", () => {
  it("reuses the order, matchers and highlights when a branch changes level", (t) => {
    const items = Array.from({ length: 5000 }, (_, i) => create(i));
    const search = new HeaderSearch(items, null, highlight);
    const { results, byItem } = search.results("sec");
    const retained = byItem.get(items[4300]);
    const prepare = t.mock.method(search, "prepare");
    const score = t.mock.method(lumine.tools.fuzzyMatcher, "score");
    const rank = t.mock.method(search, "rank");
    const roots = items.slice(0, 1000);
    roots.at(-1).children = items.slice(1000);
    Object.assign(items[4300], { currentCount: 1, stackCount: 2, visibility: 1 });
    items[4300].startPoint.row++;
    assert.ok(search.restructure(roots, byItem));
    assert.ok(search.headers === roots && search.matches === results, "Keep the committed array");
    assert.ok(retained === byItem.get(items[4300]), "Retain the selected match");
    assert.deepEqual(
      [retained.filterRow, retained.currentCount, retained.stackCount, retained.visibility],
      [4301, 1, 2, 1],
    );
    assert.deepEqual(retained.renderMatch(retained), {
      text: items[4300].text,
      indexes: [0, 1, 2],
    });
    for (const spy of [rank, prepare, score]) assert.equal(spy.mock.callCount(), 0);
  });

  it("scores only new entries, preserves shifted matches, and reuses pages for the next search", (t) => {
    const headers = Array.from({ length: 1024 }, (_, i) => create(i));
    const search = new HeaderSearch(headers, null, highlight, 1);
    const { results, byItem } = search.results("ae");
    const retained = byItem.get(headers[701]);
    const prepare = t.mock.method(lumine.tools.fuzzyMatcher, "setCandidates");
    const score = t.mock.method(lumine.tools.fuzzyMatcher, "score");
    const added = create(2000, "Æ");
    const other = create(2001, "Other");
    const next = [added, other, ...headers];
    assert.ok(search.restructure(next, byItem));
    assert.equal(prepare.mock.callCount(), 0);
    assert.equal(score.mock.callCount(), 2);
    assert.ok(retained === byItem.get(headers[701]), "Reuse shifted match");
    assert.equal(retained.index, 703);
    assert.equal(byItem.has(other), false);
    const refined = search.results("lodz");
    assert.deepEqual(
      prepare.mock.calls.map((call) => call.arguments[0]),
      [["Æ", "Other"]],
    );
    prepare.mock.restore();
    checkSearch(search, refined.results, refined.byItem, next);
    assert.equal(results.length, 1025);
    assert.ok(search.restructure(headers, refined.byItem));
    assert.equal(score.mock.callCount(), 2);
    checkSearch(search, refined.results, refined.byItem, headers);
    const sibling = new HeaderSearch([create(5000, "Other")], search, highlight, 2);
    const restored = new HeaderSearch(headers, sibling, highlight, 3);
    const back = restored.results("ae");
    checkSearch(restored, back.results, back.byItem, headers);
  });

  it("handles numeric queries, duplicate titles, reparenting and a subsequent rename", () => {
    const headers = Array.from({ length: 700 }, (_, i) => create(i));
    const search = new HeaderSearch(headers, null, highlight);
    const { results, byItem } = search.results("20");
    const removed = headers[201];
    const inserted = create(900, headers[200].text);
    headers.splice(201, 1, inserted);
    const parent = create(901, "20");
    parent.children = headers.splice(200, 30);
    headers.splice(200, 0, parent);
    const flat = [...headers.slice(0, 201), ...parent.children, ...headers.slice(201)];
    assert.ok(search.restructure(headers, byItem));
    assert.equal(byItem.has(removed), false);
    assert.equal(search.positions.has(removed), false);
    checkSearch(search, results, byItem, flat);
    inserted.text = "No digits";
    search.rename(inserted, byItem);
    checkSearch(search, results, byItem, flat);
    const refined = search.results("201");
    checkSearch(search, refined.results, refined.byItem, flat);
  });

  it("falls back before altering the published result for unsupported changes", (t) => {
    const items = Array.from({ length: 80 }, (_, i) => create(i));
    const search = new HeaderSearch(items, null, highlight);
    const { results, byItem } = search.results("sec");
    const original = results.slice();
    const score = t.mock.method(lumine.tools.fuzzyMatcher, "score");
    const duplicate = create(90);
    for (const next of [
      items.slice(17),
      [...items, duplicate, duplicate],
      [items[1], items[0], ...items.slice(2)],
      [...items, ...Array.from({ length: 17 }, (_, i) => create(100 + i))],
    ]) {
      assert.equal(search.restructure(next, byItem), false);
      assert.ok(
        search.headers === items && search.matches === results,
        "Published source retained",
      );
      assert.ok(
        original.every((row, i) => row === results[i] && byItem.get(items[i]) === row),
        "Published rows retained",
      );
    }
    assert.equal(score.mock.callCount(), 0);
  });
});
