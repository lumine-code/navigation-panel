const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const packageRoot = path.join(__dirname, "../..");
const heading = "//$// Heading";

describe("navigation-panel editor markers", () => {
  let editor, markers, scanner;

  beforeEach(async () => {
    const workspaceElement = lumine.views.getView(lumine.workspace);
    workspaceElement.style.cssText = "width:1000px;height:500px";
    globalThis.attachToDOM(workspaceElement);
    await lumine.packages.activatePackage(packageRoot);
    lumine.config.set("navigation-panel.editor.markLines", true);
    lumine.config.set("navigation-panel.editor.markerType", "line");
    lumine.config.set("navigation-panel.editor.markerUserLevel", false);
    lumine.config.set("navigation-panel.editor.maxHeadingDepth", 9);
    // Package unload tears down its module cache. Use this generation's
    // constructors rather than retaining them at the top of the spec.
    const { EditorMarkers } = require("../../lib/editor-markers");
    const { ScannerJavascript } = require("../../lib/scanner-javascript");
    editor = await lumine.workspace.open();
    markers = new EditorMarkers();
    scanner = new ScannerJavascript(editor.getBuffer());
    setText(`${heading}\nbody`);
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("navigation-panel");
    markers.destroy();
    editor.destroy();
    lumine.config.unset("navigation-panel.editor.markLines");
    lumine.config.unset("navigation-panel.editor.markerType");
    lumine.config.unset("navigation-panel.editor.markerUserLevel");
    lumine.config.unset("navigation-panel.editor.maxHeadingDepth");
  });

  function refresh() {
    markers.refresh(editor, scanner.getHeaders());
  }

  function setText(text) {
    editor.setText(text);
    refresh();
  }

  function layerMarkers(level) {
    return markers.getLayer(editor, level)?.getMarkers() ?? [];
  }

  function decorations(view = editor) {
    return Object.entries(
      view.decorationsStateForScreenRowRange(0, view.getScreenLineCount()),
    ).filter(([, state]) => state.properties.class?.split(" ").includes("navigation-marker"));
  }

  function expectVisible(marker, row) {
    assert.equal(marker.isDestroyed(), false);
    assert.equal(marker.isValid(), true);
    assert.equal(marker.getStartPosition().row, row);
    const decoration = decorations().find(([id]) => id.endsWith(`-${marker.id}`))?.[1];
    assert.notEqual(decoration, undefined);
    assert.equal(decoration?.properties.type, "line");
    assert.deepEqual(decoration?.bufferRange, marker.getRange());
  }

  function expectHidden(marker) {
    assert.equal(marker.isValid(), false);
    assert.equal(
      decorations().some(([id]) => id.endsWith(`-${marker.id}`)),
      false,
    );
  }

  async function observeWithPackage() {
    markers.destroy();
    const language = await lumine.packages.activatePackage("language-javascript");
    await language.resourceLoadPromise;
    const grammar = lumine.grammars.grammarForScopeName("source.js");
    const main = lumine.packages.getActivePackage("navigation-panel").mainModule;
    main.getNavigationTree();
    markers = main.markers;
    lumine.grammars.assignGrammar(editor, grammar);
    await conditionPromise(() => main.headers?.length === 1 && layerMarkers(1).length === 1);
    return { main, grammar };
  }

  it("clears headers and markers without scanning while None is selected, then resumes", async (t) => {
    const { main, grammar } = await observeWithPackage();
    const { ScannerJavascript } = require("../../lib/scanner-javascript");
    const scan = t.mock.method(ScannerJavascript.prototype, "getHeaders");
    const read = t.mock.method(editor, "getText");

    lumine.grammars.assignGrammar(editor, lumine.grammars.nullGrammar);
    assert.equal(main.headers, null);
    assert.deepEqual(layerMarkers(1), []);
    assert.deepEqual(editor.getLastCursor().navigationItems, []);
    editor.buffer.emitDidStopChangingEvent();
    await new Promise((resolve) => lumine.views.updateDocument(resolve));
    assert.equal(scan.mock.callCount(), 0);
    assert.equal(read.mock.callCount(), 0);

    lumine.grammars.assignGrammar(editor, grammar);
    await conditionPromise(() => main.headers?.length === 1);
    assert.equal(layerMarkers(1).length, 1);
  });

  it("clears and resumes markers when a visible inactive document changes grammar", async () => {
    const { grammar } = await observeWithPackage();
    const active = await lumine.workspace.open(null, { split: "right" });
    try {
      await conditionPromise(
        () => editor.getElement().isVisible() && active.getElement().isVisible(),
      );
      lumine.grammars.assignGrammar(editor, lumine.grammars.nullGrammar);
      assert.deepEqual(layerMarkers(1), []);
      lumine.grammars.assignGrammar(editor, grammar);
      await conditionPromise(() => layerMarkers(1).length === 1);
      assert.equal(lumine.workspace.getActiveTextEditor(), active);
    } finally {
      active.destroy();
    }
  });

  it("shares layers with later splits and releases each view's decorations once", () => {
    const first = markers.observeEditor(editor);
    assert.equal(markers.observeEditor(editor), first);
    const layer = markers.getLayer(editor, 1);
    const sibling = editor.copy();
    try {
      const second = markers.observeEditor(sibling);
      assert.equal(markers.getLayer(sibling, 1), layer);
      assert.equal(decorations(sibling).length, 1);
      assert.equal(decorations().length, 1);
      setText("//$// Root\n//$$// Child");
      const childLayer = markers.getLayer(editor, 2);
      assert.equal(decorations(sibling).length, 2);
      assert.equal(decorations().length, 2);
      first.dispose();
      assert.deepEqual(decorations(), []);
      assert.equal(layer.isDestroyed(), false);
      assert.equal(decorations(sibling).length, 2);
      second.dispose();
      assert.equal(layer.isDestroyed(), true);
      assert.equal(childLayer.isDestroyed(), true);
      assert.deepEqual(decorations(sibling), []);
    } finally {
      sibling.destroy();
    }
  });

  it("keeps layers private to each owner and invalidates only the cleared result", () => {
    const { EditorMarkers } = require("../../lib/editor-markers");
    const other = new EditorMarkers();
    const headers = scanner.getHeaders();
    try {
      markers.refresh(editor, headers);
      other.refresh(editor, headers);
      assert.notEqual(other.getLayer(editor, 1), markers.getLayer(editor, 1));
      assert.equal(decorations().length, 2);
      markers.clear(editor);
      assert.equal(markers.isCurrent(editor, headers), false);
      assert.equal(other.isCurrent(editor, headers), true);
      assert.equal(decorations().length, 1);
    } finally {
      other.destroy();
    }
    assert.deepEqual(decorations(), []);
  });

  it("publishes one decoration update for a whole outline refresh", (t) => {
    editor.setText(Array(100).fill("//$// Heading\n//$$// Child").join("\n"));
    const updated = t.mock.fn();
    const subscription = editor.onDidUpdateDecorations(updated);
    try {
      refresh();
      assert.equal(updated.mock.callCount(), 1);
      assert.equal(layerMarkers(1).length, 100);
      assert.equal(layerMarkers(2).length, 100);
    } finally {
      subscription.dispose();
    }
  });

  it("keeps the shifted markers in both splits and adds only the new heading", (t) => {
    setText(Array(200).fill(`${heading}\nbody`).join("\n"));
    const sibling = editor.copy();
    try {
      markers.observeEditor(sibling);
      const layer = markers.getLayer(editor, 1);
      const before = layer.getMarkers();
      const clear = t.mock.method(layer, "clear");
      const mark = t.mock.method(layer, "markRange");
      editor.getBuffer().insert([1, 0], "extra line\n");
      const update = t.mock.fn();
      const subscription = layer.onDidUpdate(update);
      try {
        refresh();
        assert.equal(update.mock.callCount(), 0);
        assert.equal(mark.mock.callCount(), 0);
        editor.getBuffer().insert([0, 0], `${heading}\n`);
        update.mock.resetCalls();
        refresh();
        assert.equal(update.mock.callCount(), 1);
        assert.equal(mark.mock.callCount(), 1);
        assert.equal(clear.mock.callCount(), 0);
        assert.ok(
          before.every((marker) => marker.isValid()),
          "All previous headings stay marked",
        );
        expectVisible(before[0], 1);
        expectVisible(before.at(-1), 400);
        assert.equal(decorations(sibling).length, 201);
      } finally {
        subscription.dispose();
      }
    } finally {
      sibling.destroy();
    }
  });

  it("matches duplicate adapter positions once and checks both endpoints", () => {
    const point = (column) => ({ row: 0, column });
    const entry = (from, to) => ({ revel: 1, startPoint: point(from), endPoint: point(to) });
    markers.refresh(editor, [entry(0, 4), entry(0, 4), entry(1, 5), entry(4, 9)]);
    const before = layerMarkers(1);
    markers.refresh(editor, [entry(4, 9), entry(0, 5), entry(0, 4), entry(4, 8)]);
    assert.equal(before[2].isDestroyed(), true);
    expectVisible(before[3], 0);
    assert.equal(before.slice(0, 2).filter((marker) => marker.isValid()).length, 1);
    assert.deepEqual(
      layerMarkers(1)
        .map((marker) => {
          const { start, end } = marker.getRange();
          return [start.column, end.column];
        })
        .sort(),
      [
        [0, 4],
        [0, 5],
        [4, 8],
        [4, 9],
      ],
    );
  });

  it("replaces a fully invalidated range even when the new title has the same length", () => {
    setText(`${heading}\nbody\n${heading}`);
    const [first, second] = layerMarkers(1);
    editor.getBuffer().setTextInRange(first.getRange(), "//$// Updated");
    expectHidden(first);
    refresh();
    assert.equal(first.isDestroyed(), true);
    expectVisible(second, 2);
    expectVisible(
      layerMarkers(1).find((marker) => marker !== second),
      0,
    );
  });

  it("clears one hidden buffer or every buffer without detaching their editors", () => {
    const other = lumine.workspace.buildTextEditor();
    try {
      other.setText(heading);
      const { ScannerJavascript } = require("../../lib/scanner-javascript");
      const headers = new ScannerJavascript(other.getBuffer()).getHeaders();
      markers.refresh(other, headers);
      const layer = markers.getLayer(other, 1);
      markers.clearBuffer(other.getBuffer());
      assert.equal(layer.isDestroyed(), true);
      assert.equal(markers.isCurrent(other, headers), false);
      assert.deepEqual(decorations(other), []);
      assert.equal(decorations().length, 1);
      markers.refresh(other, headers);
      assert.equal(decorations(other).length, 1);
      markers.clearAll();
      assert.deepEqual(decorations(other), []);
      assert.deepEqual(decorations(), []);
    } finally {
      other.destroy();
    }
  });

  it("destroys layers at deactivation and recreates one decoration after reactivation", async () => {
    await observeWithPackage();
    const buffer = editor.getBuffer();
    const layer = markers.getLayer(editor, 1);
    assert.equal(decorations().length, 1);
    await lumine.packages.deactivatePackage("navigation-panel");
    assert.equal(layer.isDestroyed(), true);
    assert.equal(buffer.getMarkerLayer(layer.id), undefined);
    assert.deepEqual(decorations(), []);

    const main = (await lumine.packages.activatePackage(packageRoot)).mainModule;
    main.getNavigationTree();
    markers = main.markers;
    await conditionPromise(() => layerMarkers(1).length === 1);
    assert.notEqual(markers.getLayer(editor, 1), layer);
    assert.equal(decorations().length, 1);
  });

  it("keeps the background through title insertion, deletion, and replacement before scanning", (t) => {
    const marker = layerMarkers(1)[0];
    const rescan = t.mock.method(markers, "refresh");
    const buffer = editor.getBuffer();

    buffer.insert([0, 9], "new ");
    expectVisible(marker, 0);
    buffer.delete([
      [0, 9],
      [0, 13],
    ]);
    expectVisible(marker, 0);
    buffer.setTextInRange(
      [
        [0, 6],
        [0, heading.length],
      ],
      "Renamed",
    );
    expectVisible(marker, 0);
    buffer.setTextInRange(
      [
        [0, heading.length - 1],
        [0, heading.length],
      ],
      "D",
    );
    expectVisible(marker, 0);

    assert.equal(rescan.mock.callCount(), 0);
    assert.deepEqual(layerMarkers(1), [marker]);
  });

  it("hides the background when the complete heading range is replaced until the next scan", () => {
    const marker = layerMarkers(1)[0];
    const replacement = "//$// Replacement";

    editor.getBuffer().setTextInRange(marker.getRange(), replacement);
    expectHidden(marker);
    assert.deepEqual(layerMarkers(1), [marker]);

    refresh();
    const updated = layerMarkers(1)[0];
    expectVisible(updated, 0);
    assert.deepEqual(updated.getRange().serialize(), [
      [0, 0],
      [0, replacement.length],
    ]);
    assert.equal(decorations().length, 1);
  });

  it("follows line shifts and keeps Enter at either boundary outside the heading", () => {
    const marker = layerMarkers(1)[0];
    const buffer = editor.getBuffer();

    buffer.insert([0, 0], "\n");
    expectVisible(marker, 1);
    buffer.insert(marker.getEndPosition(), "\n");
    expectVisible(marker, 1);
    assert.deepEqual(marker.getRange().serialize(), [
      [1, 0],
      [1, heading.length],
    ]);
    buffer.insert(marker.getStartPosition(), "\n");
    expectVisible(marker, 2);
    assert.deepEqual(marker.getRange().serialize(), [
      [2, 0],
      [2, heading.length],
    ]);
    buffer.delete([
      [0, 0],
      [1, 0],
    ]);
    expectVisible(marker, 1);
    assert.deepEqual(marker.getRange().serialize(), [
      [1, 0],
      [1, heading.length],
    ]);
  });

  it("removes stale backgrounds on the next scan after a heading loses its annotation or line", () => {
    const buffer = editor.getBuffer();
    const annotationMarker = layerMarkers(1)[0];

    buffer.delete([
      [0, 0],
      [0, 6],
    ]);
    expectVisible(annotationMarker, 0);
    refresh();
    assert.deepEqual(layerMarkers(1), []);
    assert.deepEqual(decorations(), []);

    setText(`${heading}\nbody`);
    const deletedMarker = layerMarkers(1)[0];
    buffer.delete([
      [0, 0],
      [1, 0],
    ]);
    expectHidden(deletedMarker);
    refresh();
    assert.deepEqual(layerMarkers(1), []);
    assert.deepEqual(decorations(), []);
  });

  it("updates the background level on the next scan", () => {
    setText("//$// Root\n//$$// Child\nbody");
    const childMarker = layerMarkers(2)[0];
    const childLayer = markers.getLayer(editor, 2);

    editor.getBuffer().delete([
      [1, 3],
      [1, 4],
    ]);
    expectVisible(childMarker, 1);
    const oldDecoration = decorations().find(([id]) => id.endsWith(`-${childMarker.id}`))?.[1];
    assert.ok(oldDecoration?.properties.class.includes("navigation-marker-2"));

    refresh();
    assert.deepEqual(layerMarkers(2), []);
    assert.equal(childLayer.isDestroyed(), true);
    assert.deepEqual(
      layerMarkers(1).map((marker) => marker.getStartPosition().row),
      [0, 1],
    );
    const updated = layerMarkers(1).find((marker) => marker.getStartPosition().row === 1);
    expectVisible(updated, 1);
    assert.equal(
      decorations().every(([, state]) => state.properties.class.includes("navigation-marker-1")),
      true,
    );
  });
});
