const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const HeaderSearch = require("../../lib/header-search");

const highlight = (text, indexes) => ({ text, indexes });
const headings = (titles) => titles.map((text, id) => ({ id, text, children: [] }));

describe("prepared navigation searches", () => {
  it("reranks just the edited title without changing its numbered siblings", () => {
    const items = headings(Array.from({ length: 1100 }, (_, i) => `Section ${i} • Łódź Ægir`));
    const search = new HeaderSearch(items, null, highlight, 1);
    const check = (query, results, byItem) => {
      const expected = lumine.tools.fuzzyMatcher
        .setCandidates(
          items.map((item) => item.text),
          { ignoreDiacritics: true },
        )
        .match(query, { recordMatchIndexes: true })
        .sort((a, b) => b.score - a.score || a.id - b.id);
      assert.equal(results.length, expected.length, query);
      assert.equal(byItem.size, expected.length);
      for (let i = 0; i < expected.length; i++) {
        const { id, score, matchIndexes } = expected[i];
        const row = results[i];
        assert.equal(row.index, id, query);
        assert.equal(row.score, score, query);
        assert.ok(byItem.get(items[id]) === row, "Keep result lookup in sync");
        assert.deepEqual(row.renderMatch(row), { text: items[id].text, indexes: matchIndexes });
      }
    };
    for (const query of ["sec", "20", "ae", "missing", "Łódź"]) {
      const { results, byItem } = search.results(query);
      const sibling = byItem.get(items[201]);
      for (const text of [
        "Missing 20",
        "Section 020 Łódź",
        "Ægir / Śection 20",
        "Section 200 • Łódź Ægir",
      ]) {
        items[200].text = text;
        search.rename(items[200], byItem);
        check(query, results, byItem);
        assert.ok(byItem.get(items[201]) === sibling, "Untouched result object");
      }
    }
  });

  it("invalidates both prepared matchers and the return cache when the title changes", () => {
    const items = headings(Array.from({ length: 600 }, (_, i) => "Same title " + i));
    const search = new HeaderSearch(items, null, highlight, 1);
    search.results("5");
    const { byItem } = search.results("same");
    items[500].text = "Very long ".repeat(100) + "7654";
    search.rename(items[500], byItem);
    assert.ok(search.pages.every((page) => page.units <= 8192));
    assert.equal(search.results("500").results.length, 0);
    assert.equal(search.results("7654").results[0].id, 500);
    assert.equal(search.results("same").results.length, 599);
    const other = new HeaderSearch(headings(["Other"]), search, highlight, 2);
    const back = new HeaderSearch(items, other, highlight, 3);
    assert.equal(back.results("7654").results[0].id, 500);
  });

  it("preserves scores, source order and original offsets across numbered runs and refinements", () => {
    const titles = Array.from(
      { length: 720 },
      (_, i) => `§ ${String(i).padStart(3, "0")} • Łódź Ægir 2/Źródło ${i % 10} 😀`,
    );
    titles.splice(220, 0, "Część 1", "Część 01", "Część 10", "Część 10", "Część 11");
    titles.splice(510, 0, "A12B", "A13B", "a13B", "A1B3", "A١B٣", "Ａ１Ｂ３", "A1B3");
    const headers = headings(titles);
    const reference = lumine.tools.fuzzyMatcher.setCandidates(titles, { ignoreDiacritics: true });
    const queries = [
      "lodz",
      "ae",
      "ŁÓ",
      "😀",
      "1",
      "10",
      "100",
      "10",
      "11",
      "2/ź",
      "A1b3",
      "AB",
      "١",
      "13",
      "A",
      "A-1",
      "№",
      "00",
      "99999",
      "99",
      "2 1",
    ];
    // Both the numeric and non-numeric path can prepare the first page.
    for (const order of [queries, [...queries].reverse()]) {
      const search = new HeaderSearch(headers, null, highlight);
      for (const query of order) {
        const expected = reference
          .match(query, { recordMatchIndexes: true })
          .sort((a, b) => b.score - a.score || a.id - b.id);
        const { results, byItem } = search.results(query);
        assert.equal(results.length, expected.length, query);
        for (const [position, match] of results.entries()) {
          const { id, score, matchIndexes } = expected[position];
          assert.equal(match.id, id, query);
          assert.equal(match.score, score, query);
          assert.ok(byItem.get(headers[id]) === match, "Each title owns a distinct result");
          assert.deepEqual(match.renderMatch(match), { text: titles[id], indexes: matchIndexes });
        }
      }
    }
  });

  it("uses only validated text from one previous document and binds fresh actions", (t) => {
    const make = (name) => headings(Array.from({ length: 600 }, (_, i) => name + " " + i));
    const first = make("Report");
    const second = make("Sheet");
    const original = new HeaderSearch(first, null, highlight, 1);
    original.results("rep");
    const other = new HeaderSearch(second, original, highlight, 2);
    other.results("sheet");
    const build = t.mock.method(lumine.tools.fuzzyMatcher, "setCandidates");
    const restored = make("Report");
    const action = t.mock.fn();
    restored[458].navigate = action;
    restored[458].currentCount = 1;
    const returning = new HeaderSearch(restored, other, highlight, 3);
    const hit = returning.results("rep").byItem.get(restored[458]);
    assert.equal(build.mock.callCount(), 0);
    assert.ok(hit.sourceItem === restored[458], "The new row owns its action");
    assert.equal(hit.currentCount, 1);
    hit.navigate();
    assert.equal(action.mock.callCount(), 1);

    const changed = make("Sheet");
    changed[450].text = "Updated";
    const update = new HeaderSearch(changed, returning, highlight, 4);
    assert.deepEqual(
      update.results("updated").results.map((r) => r.id),
      [450],
    );
    assert.ok(build.mock.callCount() > 0);
    const third = new HeaderSearch(make("Third"), update, highlight, 5);
    third.results("third");
    build.mock.resetCalls();
    new HeaderSearch(first, third, highlight, 6).results("rep");
    assert.ok(build.mock.callCount() > 0, "An older document has been evicted");
  });
});
