const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { TextBuffer } = require("lumine");

describe("streaming BibTeX entries", () => {
  function scan(text, pieceSize) {
    const { scanBibtexSource } = require("../../lib/bibtex-lexer");
    const buffer = new TextBuffer({ text });
    try {
      const source = buffer.getTextSnapshot();
      const reader = source.reader(pieceSize);
      let reads = 0;
      const input = {
        length: source.length,
        lineCount: source.lineCount,
        lineStart: source.lineStart.bind(source),
        slice: source.slice.bind(source),
        reader: () => (index) => {
          reads++;
          return reader(index);
        },
      };
      const entries = [];
      for (const _step of scanBibtexSource(input, ({ item, range }) => {
        entries.push([item.text, range.start.row, range.end.column]);
      })) {
        // Consume every bounded step synchronously for this short fixture.
      }
      return { entries, reads };
    } finally {
      buffer.destroy();
    }
  }

  it("preserves escape, nesting and recovery state across piece boundaries", () => {
    const text = [
      "@book\f{first,",
      "  title = {escaped \\}",
      "  @article{nested,}",
      "  },",
      '  note = "escaped \\" and \\',
      '  @misc{quoted,}"',
      "}",
      "@misc\v(last,)",
    ].join("\r\n");
    for (const size of [1, 7, 4096]) {
      assert.deepEqual(scan(text, size).entries, [
        ["book: first", 0, 13],
        ["misc: last", 7, 13],
      ]);
    }
  });

  it("shares one snapshot read across adjacent short directives", () => {
    const { entries, reads } = scan("@book{key, title={Text}}\n".repeat(100), 4096);
    assert.equal(entries.length, 100);
    assert.equal(reads, 1);
  });
});
