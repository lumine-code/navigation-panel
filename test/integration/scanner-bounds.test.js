const { beforeEach, describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { TextBuffer } = require("lumine");

describe("bounded heading scans", () => {
  let buffer;
  beforeEach(async (t) => {
    await lumine.packages.activatePackage(path.resolve(__dirname, "../.."));
    buffer = new TextBuffer();
    t.after(() => buffer.destroy());
  });

  it("reads only candidate rows and handles a marker split across several pieces", async (t) => {
    const { ScannerJavascript } = require("../../lib/scanner-javascript");
    const pieces = [
      "ordinary text\r\n".repeat(9000) + "let x = 1; /",
      "/%",
      "%$",
      "?",
      "// invalid\r\n//$// First\r",
      "\nlet y = 2; //",
      "%%$v//",
    ];
    buffer.setText(pieces.join(""));
    const source = buffer.getTextSnapshot();
    const rows = [];
    t.mock.method(buffer, "getTextSnapshot", () => ({
      length: source.length,
      lineCount: source.lineCount,
      maxLineSpan: source.maxLineSpan,
      chunks: () => pieces,
      positionAt: source.positionAt.bind(source),
      lineStart: source.lineStart.bind(source),
      *lines(first, end) {
        rows.push([first, end]);
        yield* source.lines(first, end);
      },
    }));
    const headers = await new ScannerJavascript(buffer).getHeaders();
    assert.deepEqual(rows, [
      [9000, 9001],
      [9001, 9002],
      [9002, 9003],
    ]);
    assert.deepEqual(
      headers.map((h) => [h.text, h.startPoint.row]),
      [
        ["First", 9001],
        ["y", 9002],
      ],
    );
    assert.deepEqual(headers[1].classList, ["cell"]);
  });

  it("keeps fence state, dense headings and their positions across sparse blocks", async () => {
    const { ScannerMarkdown } = require("../../lib/scanner-markdown");
    const rows = Array(18000).fill("uninteresting words");
    rows[0] = "~~~";
    rows[10000] = "# Hidden";
    rows[12000] = "~~~";
    for (let i = 0; i < 80; i++) rows[14000 + i] = "# Heading " + i;
    rows[17999] = "# Final";
    buffer.setText(rows.join("\r\n"));
    const headers = await new ScannerMarkdown(buffer).getHeaders();
    assert.equal(headers.length, 81);
    for (let i = 0; i < 80; i++) {
      assert.equal(headers[i].text, "Heading " + i);
      assert.equal(headers[i].startPoint.row, 14000 + i);
    }
    assert.equal(headers.at(-1).text, "Final");
  });

  it("does not charge hidden levels against the heading limit or cut off the parent", async () => {
    const { ScannerMarkdown } = require("../../lib/scanner-markdown");
    buffer.setText("# First\n" + "## Hidden\n".repeat(5100) + "# Last");
    const scanner = new ScannerMarkdown(buffer);
    scanner.maxDepth = 1;
    const headers = await scanner.getHeaders();
    assert.equal(headers.outlineStatus.complete, true);
    assert.deepEqual(
      headers.map((h) => [h.text, h.lastRow]),
      [
        ["First", 5100],
        ["Last", 5102],
      ],
    );
  });

  it("recognizes CRLF reStructuredText sections after an omitted two-line context", async () => {
    const { ScannerRest } = require("../../lib/scanner-rest");
    buffer.setText("x".repeat(70000) + "\r\n===\r\nNext\r\n---\r\nFinal\r\n===");
    const headers = await new ScannerRest(buffer).getHeaders();
    assert.equal(headers.outlineStatus.omittedRows, 1);
    assert.deepEqual(
      headers.map((h) => [h.text, h.level]),
      [
        ["Next", 2],
        ["Final", 1],
      ],
    );
    assert.deepEqual(headers[0].startPoint, { row: 2, column: 0 });
    assert.deepEqual(headers[0].endPoint, { row: 3, column: 3 });
  });

  it("preserves assignment labels and fallback text on heavily padded incomplete code", () => {
    const spaces = " ".repeat(12000);
    for (const [Scanner, marker, name] of [
      [require("../../lib/scanner-python").ScannerPython, "#$v#", "x"],
      [require("../../lib/scanner-clike").ScannerClike, "//$v//", "x"],
      [require("../../lib/scanner-javascript").ScannerJavascript, "//$v//", "const x"],
    ]) {
      buffer.setText(
        spaces + name + spaces + marker + " Title\n" + spaces + name + spaces + "= 1 " + marker,
      );
      const headers = new Scanner(buffer).getHeaders();
      assert.deepEqual(
        headers.map((h) => h.text),
        [name + " Title", "x"],
      );
    }
  });

  it("handles padded AsciiDoc and Tasklist headings without including closing delimiters", (t) => {
    const { ScannerAsciiDoc } = require("../../lib/scanner-asciidoc");
    const { ScannerTasklist } = require("../../lib/scanner-tasklist");
    const spaces = " ".repeat(12000);
    buffer.setText("== Title" + spaces + "==\n== Next" + spaces);
    assert.deepEqual(
      new ScannerAsciiDoc(buffer).getHeaders().map((h) => h.text),
      ["Title", "Next"],
    );
    lumine.config.set("navigation-panel.tasklist.useHeaders", true);
    t.after(() => lumine.config.unset("navigation-panel.tasklist.useHeaders"));
    buffer.setText("Ignored" + spaces + "\nTopic" + spaces + ":" + spaces);
    assert.deepEqual(
      new ScannerTasklist(buffer).getHeaders().map((h) => h.text),
      ["Topic"],
    );
  });

  it("keeps LaTeX marker precedence, custom levels, optional titles and exact boundaries", (t) => {
    const { ScannerLatex } = require("../../lib/scanner-latex");
    lumine.config.set("navigation-panel.latex.commands.4", "Part|part");
    t.after(() => lumine.config.unset("navigation-panel.latex.commands.4"));
    const title = "\\Part*[Short]{A longer title}";
    buffer.setText(
      [
        "x".repeat(12000),
        "\\section[".repeat(2000) + "]{".repeat(1000),
        title + " trailing",
        "text % discarded %$!% Marker",
        "\\section{Title} %$% Override",
        "\\chapter{A} \\section{B}",
      ].join("\n"),
    );
    const headers = new ScannerLatex(buffer).getHeaders();
    assert.deepEqual(
      headers.map((h) => [h.text, h.level]),
      [
        ["Short", 4],
        ["discarded Marker", 1],
        ["\\section{Title} Override", 1],
      ],
    );
    assert.deepEqual(headers[0].endPoint, { row: 2, column: title.length });
    assert.deepEqual(headers[1].startPoint, { row: 3, column: 6 });
    assert.deepEqual(headers[1].classList, ["error"]);
    assert.equal(headers[2].children[0].text, "B");
  });
});
