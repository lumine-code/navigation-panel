const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("bounded document outlines", () => {
  let editor, Markdown, Bibtex;
  beforeEach(async () => {
    await lumine.packages.activatePackage(path.join(__dirname, "../.."));
    editor = lumine.workspace.buildTextEditor();
    Markdown = require("../../lib/scanner-markdown").ScannerMarkdown;
    Bibtex = require("../../lib/scanner-bibtex").ScannerBibtex;
  });
  afterEach(() => {
    editor?.destroy();
    lumine.config.unset("navigation-panel.sofistik.showInBlock");
  });

  function guardedSnapshot(t) {
    const buffer = editor.getBuffer(),
      source = buffer.getTextSnapshot();
    const read = t.mock.fn((start, end) => {
      if (end - start > 65536) throw new Error("unbounded source slice");
      return source.slice(start, end);
    });
    const wrapped = { length: source.length, lineCount: source.lineCount, slice: read };
    for (const name of ["reader", "lineStart", "positionAt", "charCodeAt", "subtext"])
      wrapped[name] = source[name].bind(source);
    t.mock.method(
      buffer,
      "getTextSnapshot",
      ((value) => () => {
        return value;
      })(wrapped),
    );
    t.mock.method(
      editor,
      "getText",
      ((value) => () => {
        throw typeof value === "string" ? new Error(value) : value;
      })("whole document read"),
    );
    return read;
  }

  it("omits an oversized regex context without matching its prefix and scans later headings", async (t) => {
    editor.setText("# " + "x".repeat(70000) + "\n# Complete\n");
    const read = guardedSnapshot(t);
    const headers = await new Markdown(editor.getBuffer()).getHeaders();
    assert.deepEqual(
      headers.map((header) => header.text),
      ["Complete"],
    );
    assert.deepEqual(headers[0].startPoint, { row: 1, column: 0 });
    assert.deepEqual(headers.outlineStatus, {
      complete: false,
      omittedRows: 1,
      headingLimit: false,
      labelPreviews: 0,
    });
    assert.ok(read.mock.callCount() > 0);
  });

  it("retains a bounded dense outline with an explicit incomplete state", async () => {
    editor.setText("# Heading\n".repeat(7000));
    const headers = await new Markdown(editor.getBuffer()).getHeaders();
    assert.equal(headers.length, 5000);
    assert.equal(headers.at(-1).startPoint.row, 4999);
    assert.equal(headers.at(-1).lastRow, 4999);
    assert.equal(headers.outlineStatus.complete, false);
    assert.equal(headers.outlineStatus.headingLimit, true);
  });

  it("retains reStructuredText style order after a giant omitted heading", async () => {
    const Rest = require("../../lib/scanner-rest").ScannerRest;
    editor.setText("a".repeat(70000) + "\n===\nSecond\n---\nSame\n===");
    const headers = await new Rest(editor.getBuffer()).getHeaders();
    assert.deepEqual(
      headers.map((header) => [header.text, header.level]),
      [
        ["Second", 2],
        ["Same", 1],
      ],
    );
    assert.equal(headers.outlineStatus.omittedRows, 1);
  });

  it("elides labels at complete UTF-16 boundaries without changing navigation ranges", () => {
    editor.setText("# " + "a".repeat(1023) + "😀" + "z".repeat(20));
    const [header] = new Markdown(editor.getBuffer()).getHeaders();
    assert.equal(header.text, "a".repeat(1023) + "…");
    assert.equal(header.endPoint.column, 1047);
  });

  it("does not invent a logical row boundary at lone CR or Unicode separators", () => {
    editor.setText("before\r# not a heading\ntext\u2028# also not a heading\n# Real");
    assert.deepEqual(
      new Markdown(editor.getBuffer()).getHeaders().map((header) => header.text),
      ["Real"],
    );
  });

  it("retains fence state when an oversized Markdown or Typst fence row is omitted", async () => {
    const Typst = require("../../lib/scanner-typst").ScannerTypst;
    for (const [Scanner, marker] of [
      [Markdown, "#"],
      [Typst, "="],
    ]) {
      editor.setText("```" + "x".repeat(70000) + `\n${marker} Hidden\n\`\`\`\n${marker} Visible`);
      const headers = await new Scanner(editor.getBuffer()).getHeaders();
      assert.deepEqual(
        headers.map((header) => header.text),
        ["Visible"],
      );
      assert.equal(headers.outlineStatus.omittedRows, 1);
    }
  });

  it("retains SOFiSTiK define nesting across an oversized declaration", async () => {
    const Sofistik = require("../../lib/scanner-sofistik").ScannerSofistik;
    lumine.config.set("navigation-panel.sofistik.showInBlock", false);
    editor.setText("#define " + "x".repeat(70000) + "\n!$! Hidden\n#enddef\n!$! Visible");
    const headers = await new Sofistik(editor.getBuffer()).getHeaders();
    assert.deepEqual(
      headers.map((header) => header.text),
      ["Visible"],
    );
    assert.equal(headers.outlineStatus.omittedRows, 1);
  });

  it("bounds SOFiSTiK HEAD lookahead even when the next row is oversized", async (t) => {
    const Sofistik = require("../../lib/scanner-sofistik").ScannerSofistik;
    editor.setText("+PROG aqua\nHEAD " + "x".repeat(70000) + "\n+PROG ase\nHEAD Real title");
    guardedSnapshot(t);
    const headers = await new Sofistik(editor.getBuffer()).getHeaders();
    assert.deepEqual(
      headers.map((header) => header.text),
      ["aqua", "ase: Real title"],
    );
    assert.equal(headers.outlineStatus.omittedRows, 1);
  });

  it("balances giant BibTeX bodies without flattening their rows or mistaking nested entries", async (t) => {
    editor.setText(
      "@article{first, title={" +
        "x".repeat(1024 * 1024) +
        "\n@book{nested, title={Hidden}}\n}}\n@book{last, title={Last}}",
    );
    guardedSnapshot(t);
    const headers = await new Bibtex(editor.getBuffer()).getHeaders();
    assert.deepEqual(
      headers.map((header) => header.text),
      ["article: first", "book: last"],
    );
    assert.deepEqual(
      headers.map((header) => header.startPoint.row),
      [0, 3],
    );
    assert.equal(headers.outlineStatus.complete, true);
  });

  it("cancels while scanning a giant BibTeX token or unfinished body", async () => {
    for (const source of [
      "@" + "a".repeat(1024 * 1024),
      "@book{key, title={" + "x".repeat(1024 * 1024),
    ]) {
      editor.setText(source);
      const controller = new AbortController();
      const pending = new Bibtex(editor.getBuffer()).getHeaders({ signal: controller.signal });
      controller.abort();
      await assert.rejects(pending, { name: "AbortError" });
    }
  });

  it("preserves incomplete metadata through the adapter and renders its counts", async () => {
    editor.setText("# " + "x".repeat(70000) + "\n# Complete");
    const raw = await new Markdown(editor.getBuffer()).getHeaders();
    const Manager = require("../../lib/adapter-manager").AdapterManager;
    const manager = new Manager();
    manager.active = { navigateTo() {} };
    const headers = manager.buildHeaders(raw, editor);
    assert.equal(headers.outlineStatus, raw.outlineStatus);
    const Tree = require("../../lib/navi-tree").NavigationTree;
    const tree = new Tree();
    try {
      tree.update(headers, { instant: true });
      await require("@lumine-code/etch").getScheduler().getNextUpdatePromise();
      const status = tree.element.querySelector(".navigation-outline-status");
      assert.ok(status.textContent.includes("Incomplete outline"));
      assert.ok(status.textContent.includes("1 oversized row"));
    } finally {
      tree.destroy();
    }
  });
});
