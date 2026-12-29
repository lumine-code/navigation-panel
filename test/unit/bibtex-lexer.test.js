const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { scanBibtex, scanBibtexSource } = require("../../lib/bibtex-lexer");

describe("BibTeX lexer", () => {
  it("keeps a marker prefix on the same line as its opening percent sign", () => {
    const entries = [];
    scanBibtex("Lead\n$$+% False marker\n%$% Real\n", ({ item, range }) => {
      entries.push([item.text, range.start.row]);
    });
    assert.deepEqual(entries, [["Real", 2]]);
  });

  it("balances quoted Unicode values and clears escapes before the closing quote", () => {
    const text = `@book{one, title="${"Łódź ".repeat(2000)}\\ó"}\n%$% Next\n@book{two,}`;
    const entries = [];
    scanBibtex(text, ({ item }) => entries.push(item.text));
    assert.deepEqual(entries, ["book: one", "Next", "book: two"]);
  });

  for (const first of ["@book{one,}", "%$% one"]) {
    it(`allows cancellation immediately after emitting ${first}`, () => {
      const entries = [];
      const steps = scanBibtexSource(`${first}\n@book{two,}`, ({ item }) =>
        entries.push(item.text),
      );
      for (const _step of steps) {
        if (entries.length) break;
      }
      assert.equal(entries.length, 1);
    });
  }

  for (const entry of ["@article{unclosed,", "@article{balanced,}"]) {
    it(`bounds speculative reads when broken comments alternate with ${entry}`, () => {
      const text = `@comment{broken\n${entry}\n`.repeat(1200);
      const starts = [0, ...Array.from(text.matchAll(/\n/g), (match) => match.index + 1)];
      let unitsRead = 0;
      const source = {
        length: text.length,
        lineCount: starts.length,
        lineStart: (row) => starts[row],
        slice: (start, end) => text.slice(start, end),
        reader: (size) => (start) => {
          const piece = text.slice(start, start + size);
          unitsRead += piece.length;
          assert.ok(unitsRead <= 5 * text.length, "Repeatedly rescanned an ambiguous suffix");
          return piece;
        },
      };
      const entries = [];
      for (const _step of scanBibtexSource(source, ({ item }) => entries.push(item.text))) {
        // Consume all checkpoints, including recovery after reaching EOF.
      }
      assert.ok(entries.length > 0, "Expected recovery at the first new directive");
    });
  }
});
