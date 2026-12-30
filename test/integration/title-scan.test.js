const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("single heading edits", () => {
  let editor, buffer, outline, markers, createScanner, scan;

  beforeEach(async (t) => {
    await lumine.packages.activatePackage(path.resolve(__dirname, "../.."));
    const { BufferOutline } = require("../../lib/buffer-outline");
    const { EditorMarkers } = require("../../lib/editor-markers");
    const { ScannerAbstract } = require("../../lib/scanner-abstract");
    ({ createScanner } = require("../../lib/editor-snapshot"));
    editor = lumine.workspace.buildTextEditor();
    buffer = editor.getBuffer();
    markers = new EditorMarkers();
    outline = new BufferOutline(buffer, markers);
    scan = t.mock.method(ScannerAbstract.prototype, "getHeaders");
  });

  afterEach(() => {
    outline.destroy();
    markers.destroy();
    editor.destroy();
  });

  async function start(t, scopeName, text) {
    const grammar = { scopeName };
    t.mock.method(editor, "getGrammar", () => grammar);
    editor.setText(text);
    outline.observePanel(editor, () => {});
    await settled();
    scan.mock.resetCalls();
    return outline.cache.headers;
  }

  function settled() {
    return waitForFrames(() => outline.cache?.snapshot.revision === buffer.getTextRevision(), {
      description: "outline for the edited revision",
    });
  }

  function replace(row, title) {
    buffer.setTextInRange(
      [
        [row, 0],
        [row, Infinity],
      ],
      title,
    );
  }

  async function compare(fullScans) {
    outline.request();
    await settled();
    assert.equal(scan.mock.callCount(), fullScans);
    const { headers, snapshot } = outline.cache;
    const expected = await createScanner(snapshot).getHeaders();
    assert.deepEqual(headers, expected);
    assert.deepEqual(headers.outlineStatus, expected.outlineStatus);
    scan.mock.resetCalls();
    return headers;
  }

  for (const [scope, prefix, replacement] of [
    ["source.js", "//$//", "const value = 2; //$v// Another"],
    ["source.python", "#$#", "def calculate(): #$p# Value"],
    ["source.python.ipy", "#%%$#", "#%%$# Łódź • α😀"],
    ["source.gfm", "#", "# First renamed"],
    ["source.typst", "=", "= First renamed"],
    ["source.cpp", "//$//", "//$// First renamed"],
    ["source.asciidoc", "=", "= First renamed ="],
    ["source.sinumerik", ";;", ";; First renamed"],
    ["source.sofistik", "!$!", "!$! First renamed"],
    ["text.tasklist", "#", "# First renamed"],
  ]) {
    it(`reparses one ${scope} heading and preserves the remaining scan`, async (t) => {
      const before = await start(t, scope, `${prefix} First\r\nbody\r\n${prefix} Last`);
      assert.equal(before.length, 2);
      replace(0, replacement);
      const updated = await compare(0);
      assert.ok(updated[1] === before[1], "Retain the unaffected sibling");
      assert.equal(before[0].text, "First");
      assert.equal(updated[0].endPoint.column, replacement.length);
    });
  }

  it("copies only the changed branch and reconciles fully invalidated markers", async (t) => {
    markers.markLines = true;
    const before = await start(
      t,
      "source.js",
      "//$// Parent\n//$$// First\n//$$$// Leaf\n//$$// Next",
    );
    const layer = markers.getLayer(editor, 2);
    const [old, other] = layer.getMarkers();
    const refresh = t.mock.method(markers, "refresh");
    const publish = t.mock.fn();
    outline.observeMarkers(editor, publish);
    const points = outline.cache.points;
    replace(1, "//$$// Other");
    assert.ok(!old.isValid());
    const after = await compare(0);
    assert.equal(publish.mock.callCount(), 1);
    assert.ok(outline.cache.points === points, "Keep the original overview projection");
    assert.ok(old.isDestroyed());
    assert.ok(layer.getMarkers().includes(other), "Retain the unaffected marker");
    assert.ok(layer.getMarkers().every((marker) => marker.isValid()));
    assert.equal(before[0].children[0].text, "First");
    assert.equal(after[0].children[0].text, "Other");
    assert.ok(before[0] !== after[0], "Copy the ancestor");
    assert.ok(before[0].children[0].children === after[0].children[0].children, "Keep descendants");
    assert.ok(before[0].children[1] === after[0].children[1], "Keep the sibling");
    buffer.undo();
    await compare(0);
    assert.equal(refresh.mock.callCount(), 0);
  });

  it("only reconciles the edited row in a layer shared by splits", async (t) => {
    markers.markLines = true;
    markers.markerUserLevel = true;
    const text = "//$$$// Title";
    await start(t, "source.js", Array(500).fill(text).join("\n"));
    const sibling = editor.copy();
    try {
      markers.observeEditor(sibling);
      const layer = markers.getLayer(editor, 3);
      const marker = layer.findMarkers({ startRow: 430 })[0];
      const all = t.mock.method(layer, "getMarkers");
      const refresh = t.mock.method(markers, "refresh");
      const move = t.mock.method(marker, "setRange");
      buffer.insert([430, text.length], "x");
      await compare(0);
      assert.equal(marker.getEndPosition().column, text.length + 1);
      assert.equal(move.mock.callCount(), 1);
      buffer.insert([430, 10], "y");
      await compare(0);
      assert.equal(marker.getEndPosition().column, text.length + 2);
      assert.equal(move.mock.callCount(), 1, "The buffer already moved the end");
      assert.equal(all.mock.callCount(), 0);
      assert.equal(refresh.mock.callCount(), 0);
      assert.ok(markers.getLayer(sibling, 3) === layer, "Both splits share the edited layer");
      assert.ok(markers.isCurrent(sibling, outline.cache.headers));
    } finally {
      sibling.destroy();
    }
  });

  it("repairs a missing marker with full reconciliation", async (t) => {
    markers.markLines = true;
    await start(t, "source.js", "//$// First\n//$// Next");
    const layer = markers.getLayer(editor, 1);
    layer.getMarkers()[0].destroy();
    const refresh = t.mock.method(markers, "refresh");
    buffer.insert([1, 10], "!");
    await compare(0);
    assert.equal(refresh.mock.callCount(), 1);
    assert.equal(layer.getMarkerCount(), 2);
    assert.equal(layer.findMarkers({ startRow: 0 }).length, 1);
  });

  it("abandons a replacement if marker destruction synchronously changes the source", async (t) => {
    markers.markLines = true;
    await start(t, "source.js", "//$// Title");
    const layer = markers.getLayer(editor, 1);
    const old = layer.getMarkers()[0];
    old.onDidDestroy(() => buffer.insert([0, 0], "\n"));
    replace(0, "//$// Other");
    outline.request();
    await waitForFrames(() => old.isDestroyed() && !outline.task, {
      description: "retired marker after the nested edit",
    });
    assert.equal(layer.getMarkerCount(), 0);
    assert.ok(!outline.cache, "A retired scan cannot become current");
    await compare(1);
    assert.equal(layer.getMarkerCount(), 1);
    assert.equal(layer.getMarkers()[0].getStartPosition().row, 1);
  });

  it("rescans structural changes and a queued edit superseded by another row", async (t) => {
    await start(t, "source.js", "//$// Parent\n//$$// Child\nbody");
    replace(1, "//$$!// Error");
    await compare(1);
    replace(1, "//$!// Top");
    await compare(1);
    replace(1, "//$!// Queued");
    outline.request();
    replace(2, "//$// Another");
    await settled();
    assert.equal(scan.mock.callCount(), 1);
    assert.deepEqual(
      outline.cache.headers.map((h) => h.text),
      ["Parent", "Queued", "Another"],
    );
  });

  it("rescans Markdown fence changes and ignores headings inside fences", async (t) => {
    await start(t, "source.gfm", "# Title\n# Hidden\n~~~\n# After");
    replace(0, "~~~");
    await compare(1);
    replace(1, "# Still hidden");
    await compare(1);
    replace(3, "# Visible");
    await compare(0);
  });

  it("rescans when a SOFiSTiK comment becomes a chapter or supplies the program's HEAD", async (t) => {
    await start(t, "source.sofistik", "+prog aqua\n!$$$$! First\nend");
    replace(1, "!$!chapter Next");
    const chapter = await compare(1);
    assert.equal(chapter.at(-1).sofistik.kind, "chapter");
    replace(1, "!$$$$! Another");
    await compare(1);
    replace(1, "head Example !$$$$! Other");
    const updated = await compare(1);
    assert.match(updated[0].text, /Example/);
  });

  it("recomputes omission and preview status when a row crosses the limits", async (t) => {
    await start(t, "source.gfm", "# Title\n# End");
    replace(0, "# " + "x".repeat(1025));
    await compare(1);
    replace(0, "# Original");
    await compare(1);
    replace(0, "# " + "x".repeat(65537));
    await compare(1);
    replace(1, "# New end");
    await compare(1);
  });

  it("uses a full scan for a truncated outline and at the first unretained heading", async (t) => {
    markers.markLines = false;
    await start(t, "source.js", "//$// Section\n".repeat(5001));
    assert.equal(outline.cache.headers.outlineStatus.headingLimit, true);
    replace(0, "//$// New title");
    await compare(1);
    replace(5000, "body");
    const complete = await compare(1);
    assert.equal(complete.outlineStatus.complete, true);
    replace(4999, "//$// New last title");
    const updated = await compare(0);
    assert.equal(updated.at(-1).text, "New last title");
  });
});
