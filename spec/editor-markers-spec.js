const path = require("path");

const packageRoot = path.join(__dirname, "..");
const heading = "//$// Heading";

describe("navigation-panel editor markers", () => {
  let editor, markers, scanner;

  beforeEach(async () => {
    const workspaceElement = lumine.views.getView(lumine.workspace);
    workspaceElement.style.cssText = "width:1000px;height:500px";
    jasmine.attachToDOM(workspaceElement);
    await lumine.packages.activatePackage(packageRoot);
    lumine.config.set("navigation-panel.editor.markLines", true);
    lumine.config.set("navigation-panel.editor.markerType", "line");
    lumine.config.set("navigation-panel.editor.markerUserLevel", false);
    lumine.config.set("navigation-panel.editor.maxHeadingDepth", 9);
    // Package unload tears down its module cache. Use this generation's
    // constructors rather than retaining them at the top of the spec.
    const { EditorMarkers } = require("../lib/editor-markers");
    const { ScannerJavascript } = require("../lib/scanner-javascript");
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
    expect(marker.isDestroyed()).toBe(false);
    expect(marker.isValid()).toBe(true);
    expect(marker.getStartPosition().row).toBe(row);
    const decoration = decorations().find(([id]) => id.endsWith(`-${marker.id}`))?.[1];
    expect(decoration).toBeDefined();
    expect(decoration?.properties.type).toBe("line");
    expect(decoration?.bufferRange).toEqual(marker.getRange());
  }

  function expectHidden(marker) {
    expect(marker.isValid()).toBe(false);
    expect(decorations().some(([id]) => id.endsWith(`-${marker.id}`))).toBe(false);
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

  it("clears headers and markers without scanning while None is selected, then resumes", async () => {
    const { main, grammar } = await observeWithPackage();
    const { ScannerJavascript } = require("../lib/scanner-javascript");
    const scan = spyOn(ScannerJavascript.prototype, "getHeaders").and.callThrough();
    const read = spyOn(editor, "getText").and.callThrough();

    lumine.grammars.assignGrammar(editor, lumine.grammars.nullGrammar);
    expect(main.headers).toBeNull();
    expect(layerMarkers(1)).toEqual([]);
    expect(editor.getLastCursor().navigationItems).toEqual([]);
    editor.buffer.emitDidStopChangingEvent();
    await new Promise((resolve) => lumine.views.updateDocument(resolve));
    expect(scan).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();

    lumine.grammars.assignGrammar(editor, grammar);
    await conditionPromise(() => main.headers?.length === 1);
    expect(layerMarkers(1).length).toBe(1);
  });

  it("clears and resumes markers when a visible inactive document changes grammar", async () => {
    const { grammar } = await observeWithPackage();
    const active = await lumine.workspace.open(null, { split: "right" });
    try {
      await conditionPromise(
        () => editor.getElement().isVisible() && active.getElement().isVisible(),
      );
      lumine.grammars.assignGrammar(editor, lumine.grammars.nullGrammar);
      expect(layerMarkers(1)).toEqual([]);
      lumine.grammars.assignGrammar(editor, grammar);
      await conditionPromise(() => layerMarkers(1).length === 1);
      expect(lumine.workspace.getActiveTextEditor()).toBe(active);
    } finally {
      active.destroy();
    }
  });

  it("shares layers with later splits and releases each view's decorations once", () => {
    const first = markers.observeEditor(editor);
    expect(markers.observeEditor(editor)).toBe(first);
    const layer = markers.getLayer(editor, 1);
    const sibling = editor.copy();
    try {
      const second = markers.observeEditor(sibling);
      expect(markers.getLayer(sibling, 1)).toBe(layer);
      expect(decorations(sibling).length).toBe(1);
      expect(decorations().length).toBe(1);
      setText("//$// Root\n//$$// Child");
      const childLayer = markers.getLayer(editor, 2);
      expect(decorations(sibling).length).toBe(2);
      expect(decorations().length).toBe(2);
      first.dispose();
      expect(decorations()).toEqual([]);
      expect(layer.isDestroyed()).toBeFalse();
      expect(decorations(sibling).length).toBe(2);
      second.dispose();
      expect(layer.isDestroyed()).toBeTrue();
      expect(childLayer.isDestroyed()).toBeTrue();
      expect(decorations(sibling)).toEqual([]);
    } finally {
      sibling.destroy();
    }
  });

  it("keeps layers private to each owner and invalidates only the cleared result", () => {
    const { EditorMarkers } = require("../lib/editor-markers");
    const other = new EditorMarkers();
    const headers = scanner.getHeaders();
    try {
      markers.refresh(editor, headers);
      other.refresh(editor, headers);
      expect(other.getLayer(editor, 1)).not.toBe(markers.getLayer(editor, 1));
      expect(decorations().length).toBe(2);
      markers.clear(editor);
      expect(markers.isCurrent(editor, headers)).toBeFalse();
      expect(other.isCurrent(editor, headers)).toBeTrue();
      expect(decorations().length).toBe(1);
    } finally {
      other.destroy();
    }
    expect(decorations()).toEqual([]);
  });

  it("publishes one decoration update for a whole outline refresh", () => {
    editor.setText(Array(100).fill("//$// Heading\n//$$// Child").join("\n"));
    const updated = jasmine.createSpy("decoration update");
    const subscription = editor.onDidUpdateDecorations(updated);
    try {
      refresh();
      expect(updated).toHaveBeenCalledTimes(1);
      expect(layerMarkers(1).length).toBe(100);
      expect(layerMarkers(2).length).toBe(100);
    } finally {
      subscription.dispose();
    }
  });

  it("clears one hidden buffer or every buffer without detaching their editors", () => {
    const other = lumine.workspace.buildTextEditor();
    try {
      other.setText(heading);
      const { ScannerJavascript } = require("../lib/scanner-javascript");
      const headers = new ScannerJavascript(other.getBuffer()).getHeaders();
      markers.refresh(other, headers);
      const layer = markers.getLayer(other, 1);
      markers.clearBuffer(other.getBuffer());
      expect(layer.isDestroyed()).toBeTrue();
      expect(markers.isCurrent(other, headers)).toBeFalse();
      expect(decorations(other)).toEqual([]);
      expect(decorations().length).toBe(1);
      markers.refresh(other, headers);
      expect(decorations(other).length).toBe(1);
      markers.clearAll();
      expect(decorations(other)).toEqual([]);
      expect(decorations()).toEqual([]);
    } finally {
      other.destroy();
    }
  });

  it("destroys layers at deactivation and recreates one decoration after reactivation", async () => {
    await observeWithPackage();
    const buffer = editor.getBuffer();
    const layer = markers.getLayer(editor, 1);
    expect(decorations().length).toBe(1);
    await lumine.packages.deactivatePackage("navigation-panel");
    expect(layer.isDestroyed()).toBeTrue();
    expect(buffer.getMarkerLayer(layer.id)).toBeUndefined();
    expect(decorations()).toEqual([]);

    const main = (await lumine.packages.activatePackage(packageRoot)).mainModule;
    main.getNavigationTree();
    markers = main.markers;
    await conditionPromise(() => layerMarkers(1).length === 1);
    expect(markers.getLayer(editor, 1)).not.toBe(layer);
    expect(decorations().length).toBe(1);
  });

  it("keeps the background through title insertion, deletion, and replacement before scanning", () => {
    const marker = layerMarkers(1)[0];
    const rescan = spyOn(markers, "refresh").and.callThrough();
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

    expect(rescan).not.toHaveBeenCalled();
    expect(layerMarkers(1)).toEqual([marker]);
  });

  it("hides the background when the complete heading range is replaced until the next scan", () => {
    const marker = layerMarkers(1)[0];
    const replacement = "//$// Replacement";

    editor.getBuffer().setTextInRange(marker.getRange(), replacement);
    expectHidden(marker);
    expect(layerMarkers(1)).toEqual([marker]);

    refresh();
    const updated = layerMarkers(1)[0];
    expectVisible(updated, 0);
    expect(updated.getRange().serialize()).toEqual([
      [0, 0],
      [0, replacement.length],
    ]);
    expect(decorations().length).toBe(1);
  });

  it("follows line shifts and keeps Enter at either boundary outside the heading", () => {
    const marker = layerMarkers(1)[0];
    const buffer = editor.getBuffer();

    buffer.insert([0, 0], "\n");
    expectVisible(marker, 1);
    buffer.insert(marker.getEndPosition(), "\n");
    expectVisible(marker, 1);
    expect(marker.getRange().serialize()).toEqual([
      [1, 0],
      [1, heading.length],
    ]);
    buffer.insert(marker.getStartPosition(), "\n");
    expectVisible(marker, 2);
    expect(marker.getRange().serialize()).toEqual([
      [2, 0],
      [2, heading.length],
    ]);
    buffer.delete([
      [0, 0],
      [1, 0],
    ]);
    expectVisible(marker, 1);
    expect(marker.getRange().serialize()).toEqual([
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
    expect(layerMarkers(1)).toEqual([]);
    expect(decorations()).toEqual([]);

    setText(`${heading}\nbody`);
    const deletedMarker = layerMarkers(1)[0];
    buffer.delete([
      [0, 0],
      [1, 0],
    ]);
    expectHidden(deletedMarker);
    refresh();
    expect(layerMarkers(1)).toEqual([]);
    expect(decorations()).toEqual([]);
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
    expect(oldDecoration?.properties.class).toContain("navigation-marker-2");

    refresh();
    expect(layerMarkers(2)).toEqual([]);
    expect(childLayer.isDestroyed()).toBeTrue();
    expect(layerMarkers(1).map((marker) => marker.getStartPosition().row)).toEqual([0, 1]);
    const updated = layerMarkers(1).find((marker) => marker.getStartPosition().row === 1);
    expectVisible(updated, 1);
    expect(
      decorations().every(([, state]) => state.properties.class.includes("navigation-marker-1")),
    ).toBe(true);
  });
});
