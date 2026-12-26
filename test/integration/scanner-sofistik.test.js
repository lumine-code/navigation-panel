const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const packageRoot = path.join(__dirname, "../..");

function flatten(headers) {
  return headers.flatMap((header) => [header, ...flatten(header.children)]);
}

describe("SOFiSTiK heading scans", () => {
  let editor, ScannerSofistik;

  beforeEach(async () => {
    await lumine.packages.activatePackage(packageRoot);
    ({ ScannerSofistik } = require("../../lib/scanner-sofistik"));
    lumine.config.set("navigation-panel.sofistik.icons", false);
    lumine.config.set("navigation-panel.sofistik.showInBlock", false);
    lumine.config.set("navigation-panel.editor.maxHeadingDepth", 9);
    editor = lumine.workspace.buildTextEditor();
  });

  afterEach(() => {
    editor.destroy();
    lumine.config.unset("navigation-panel.sofistik.icons");
    lumine.config.unset("navigation-panel.sofistik.showInBlock");
    lumine.config.unset("navigation-panel.editor.maxHeadingDepth");
  });

  it("searches sparse snapshots without eager full-result lists or legacy scans", async (t) => {
    const lines = Array(12000).fill("NODE 1 X 0 Y 0 Z 0");
    lines[0] = "!$! First";
    lines[11999] = "!$! Last";
    editor.setText(lines.join("\n"));
    const find = t.mock.method(editor.getBuffer(), "findAllInRange");
    const scan = t.mock.method(editor, "scanInBufferRange");
    t.mock.method(
      editor,
      "scan",
      ((value) => () => {
        throw typeof value === "string" ? new Error(value) : value;
      })("A full synchronous scan blocks input"),
    );

    const headers = flatten(await new ScannerSofistik(editor.getBuffer()).getHeaders());

    assert.deepEqual(
      headers.map(({ text }) => text),
      ["First", "Last"],
    );
    assert.deepEqual(
      headers.map(({ startPoint }) => startPoint.row),
      [0, 11999],
    );
    assert.equal(scan.mock.callCount(), 0);
    assert.equal(find.mock.callCount(), 0);
  });

  it("preserves define nesting, heading order and HEAD lookahead across windows", async () => {
    const lines = Array(6148).fill("NODE 1 X 0");
    lines[0] = "!$! Root";
    lines[2047] = "#DEFINE outer";
    lines[2048] = "!$$! Hidden outer";
    lines[2050] = "#define inner";
    lines[2051] = "!$$! Hidden inner";
    lines[2052] = "#enddef";
    lines[4095] = "!$$! Still hidden";
    lines[4096] = "#enddef";
    lines[6143] = "+prog aqua urs:1";
    lines[6144] = "head Real program title";
    lines[6145] = "! ! --- Program section ---";
    lines[6146] = "$ graphics 1 | picture 2 | layer 3 : Plot";
    lines[6147] = "!$! Last";
    editor.setText(lines.join("\n"));
    const scanner = new ScannerSofistik(editor.getBuffer());

    for (let iteration = 0; iteration < 2; iteration++) {
      const headers = flatten(await scanner.getHeaders());
      assert.deepEqual(
        headers.map(({ text }) => text),
        ["Root", "aqua: Real program title", "Program section", "1-2-3: Plot", "Last"],
      );
      assert.deepEqual(
        headers.map(({ startPoint }) => startPoint.row),
        [0, 6143, 6145, 6146, 6147],
      );
      assert.deepEqual(
        headers.map(({ lastRow }) => lastRow),
        [6142, 6144, 6145, 6146, 6148],
      );
    }

    lumine.config.set("navigation-panel.sofistik.showInBlock", true);
    const all = flatten(await new ScannerSofistik(editor.getBuffer()).getHeaders());
    assert.ok(all.map(({ text }) => text).includes("Hidden inner"));
    assert.ok(all.map(({ text }) => text).includes("Still hidden"));
  });

  it("reads HEAD from one immutable snapshot and returns shareable data without UI state", async (t) => {
    lumine.config.set("navigation-panel.sofistik.icons", true);
    editor.setText("!+!chapter First\r\n  -PROG aqua\r\nHEAD Title\r\n!-!chapter Last");
    const buffer = editor.getBuffer();
    const snapshot = t.mock.method(buffer, "getTextSnapshot");
    t.mock.method(
      buffer,
      "lineForRow",
      ((value) => () => {
        throw typeof value === "string" ? new Error(value) : value;
      })("A scan must only read the captured snapshot"),
    );
    const headers = flatten(await new ScannerSofistik(buffer).getHeaders());
    assert.equal(snapshot.mock.callCount(), 1);
    assert.deepEqual(
      headers.map(({ text }) => text),
      ["First", "aqua: Title", "Last"],
    );
    assert.deepEqual(
      headers.map(({ sofistik }) => sofistik),
      [
        { kind: "chapter", sign: "+", column: 1 },
        { kind: "program", sign: "-", column: 2 },
        { kind: "chapter", sign: "-", column: 1 },
      ],
    );
    for (const header of headers) {
      for (const property of [
        "editor",
        "display",
        "toggleProg",
        "iconClass",
        "currentCount",
        "stackCount",
        "visibility",
      ])
        assert.equal(Object.hasOwn(header, property), false);
    }
    assert.deepEqual(structuredClone(headers), headers);
  });

  it("stops an aborted search before parsing or queuing another window", async (t) => {
    editor.setText(Array(10000).fill("!$! Heading").join("\n"));
    const scanner = new ScannerSofistik(editor.getBuffer());
    const parse = t.mock.method(scanner, "parse");
    const controller = new AbortController();
    const pending = scanner.getHeaders({ signal: controller.signal });
    const before = parse.mock.callCount();
    controller.abort();

    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(parse.mock.callCount(), before);
    assert.ok(before < 5000);
  });

  it("rejects an edited snapshot even when called without an observer signal", async () => {
    editor.setText("!$! Before\n" + "body\n".repeat(20000));
    const pending = new ScannerSofistik(editor.getBuffer()).getHeaders();
    editor.insertText("changed");

    await assert.rejects(pending, { name: "AbortError" });
  });
});
