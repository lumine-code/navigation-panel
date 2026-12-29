const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { CompositeDisposable, Disposable } = require("lumine");

// Activate by path: resolving by name would need this checkout linked into
// ~/.lumine/packages-dev first.
const packageRoot = path.join(__dirname, "../..");

describe("navigation-panel marker layer", () => {
  let editor, mainModule, markerLayer, attached, observeMarkers;

  beforeEach(async (t) => {
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    editor = await lumine.workspace.open();
    editor.setText(Array(30).fill("lorem ipsum").join("\n"));
    // The harness keeps one config for the whole window, so a depth another
    // spec set would leak into this one.
    lumine.config.unset("navigation-panel.marker.maxDepth");
    lumine.config.unset("navigation-panel.marker.threshold");
    const pack = await lumine.packages.activatePackage(packageRoot);
    mainModule = pack.mainModule;
    markerLayer = mainModule.markerLayer;
    observeMarkers = t.mock.method(markerLayer.outlines, "observeMarkers", () => new Disposable());
    attached = [];
  });

  afterEach(async () => {
    for (const layer of attached) {
      layer.disposables.dispose();
    }
    await lumine.packages.deactivatePackage("navigation-panel");
  });

  function createLayer(t, layerEditor, provider = mainModule.provideMarkerLayer()) {
    const layer = {
      editor: layerEditor,
      props: provider,
      cache: new Map(),
      items: [],
      disposables: new CompositeDisposable(),
      update: t.mock.fn(),
    };
    // Attach through the provider contract, exactly like a marker host does.
    provider.initialize(layer);
    attached.push(layer);
    return layer;
  }

  describe("activation", () => {
    it("activates and observes its configuration", () => {
      assert.equal(lumine.packages.isPackageActive("navigation-panel"), true);
      assert.equal(markerLayer.maxDepth, 0);

      lumine.config.set("navigation-panel.marker.maxDepth", 3);
      assert.equal(markerLayer.maxDepth, 3);
    });
  });

  describe("marker layer provider", () => {
    let provider;

    beforeEach(() => {
      provider = mainModule.provideMarkerLayer();
    });

    it("describes the navigation layer", () => {
      assert.equal(provider.name, "navigation");
      assert.equal(provider.enabled, "navigation-panel.marker.enabled");
      assert.equal(provider.threshold, "navigation-panel.marker.threshold");
      assert.equal(typeof provider.initialize, "function");
      assert.equal(typeof provider.getItems, "function");
    });

    it("re-runs the layer when the max depth changes", (t) => {
      const layer = createLayer(t, editor, provider);

      lumine.config.set("navigation-panel.marker.maxDepth", 4);
      assert.ok(layer.update.mock.callCount() > 0);
    });

    it("maps cached headers to marker items with level classes", (t) => {
      const layer = createLayer(t, editor, provider);
      layer.cache.set("data", [
        { revel: 1, startPoint: { row: 2, column: 0 } },
        { revel: 3, startPoint: { row: 10, column: 0 } },
      ]);

      const items = provider.getItems(layer);
      assert.deepEqual(items, [
        { row: 2, cls: "navigation-marker navigation-marker-1" },
        { row: 10, cls: "navigation-marker navigation-marker-3" },
      ]);
    });

    it("skips headers without a start point", (t) => {
      const layer = createLayer(t, editor, provider);
      layer.cache.set("data", [{ revel: 1 }, { revel: 2, startPoint: { row: 5, column: 0 } }]);

      const items = provider.getItems(layer);
      assert.equal(items.length, 1);
      assert.equal(items[0].row, 5);
    });

    it("filters headers deeper than maxDepth", (t) => {
      lumine.config.set("navigation-panel.marker.maxDepth", 2);
      const layer = createLayer(t, editor, provider);
      layer.cache.set("data", [
        { revel: 1, startPoint: { row: 1, column: 0 } },
        { revel: 2, startPoint: { row: 2, column: 0 } },
        { revel: 3, startPoint: { row: 3, column: 0 } },
      ]);

      const items = provider.getItems(layer);
      assert.deepEqual(
        items.map((item) => item.row),
        [1, 2],
      );
    });

    it("reads unwrapped rows directly and remaps folds, wraps and stale positions", (t) => {
      editor.setSoftWrapped(false);
      editor.setText("abcdefghijklmnop\n".repeat(100));
      assert.equal(editor.getScreenLineCount(), editor.getLineCount());
      const layer = createLayer(t, editor, provider);
      const headers = Array.from({ length: 100 }, (_, row) => ({
        revel: 1,
        startPoint: { row, column: 10 },
      }));
      layer.cache.set("data", headers);
      const translate = t.mock.method(editor, "screenPositionForBufferPosition");
      const rows = () => provider.getItems(layer).map((item) => item.row);
      const expected = () =>
        headers.map(({ startPoint }) => editor.screenPositionForBufferPosition(startPoint).row);
      assert.deepEqual(
        rows(),
        headers.map(({ startPoint }) => startPoint.row),
      );
      assert.equal(translate.mock.callCount(), 0);

      editor.foldBufferRange([
        [2, 0],
        [8, 0],
      ]);
      assert.deepEqual(rows(), expected());
      editor.unfoldAll();
      editor.displayLayer.reset({ softWrapColumn: 8 });
      assert.deepEqual(rows(), expected());
      assert.ok(editor.getScreenLineCount() > editor.getLineCount());
      assert.deepEqual(rows(), expected());

      editor.displayLayer.reset({ softWrapColumn: Infinity });
      editor.setText("short");
      assert.deepEqual(rows(), expected());
    });

    it("returns no items without cached data", (t) => {
      const layer = createLayer(t, editor, provider);
      assert.deepEqual(provider.getItems(layer), []);
    });
  });

  describe("buffer outline subscriptions", () => {
    const headers = [{ revel: 2, startPoint: { row: 4, column: 0 } }];

    it("seeds an attached layer immediately from the last scan", (t) => {
      observeMarkers.mock.mockImplementation((_editor, publish) => {
        publish(headers);
        return new Disposable();
      });
      const layer = createLayer(t, editor);

      assert.equal(observeMarkers.mock.callCount(), 1);
      assert.equal(observeMarkers.mock.calls.at(0).arguments[0], editor);
      assert.equal(typeof observeMarkers.mock.calls.at(0).arguments[1], "function");
      assert.equal(layer.cache.get("data"), headers);
      assert.equal(layer.update.mock.callCount(), 1);
      assert.deepEqual(layer.props.getItems(layer), [
        { row: 4, cls: "navigation-marker navigation-marker-2" },
      ]);
    });

    it("updates and clears the requested editor independently of the active editor", (t) => {
      const current = createLayer(t, editor);
      const publishCurrent = observeMarkers.mock.calls.at(-1).arguments[1];
      publishCurrent(headers);
      current.update.mock.resetCalls();
      const other = lumine.workspace.buildTextEditor();
      try {
        const background = createLayer(t, other);
        const publishBackground = observeMarkers.mock.calls.at(-1).arguments[1];
        const changed = [{ revel: 1, startPoint: { row: 0, column: 0 } }];
        assert.equal(lumine.workspace.getActiveTextEditor(), editor);
        publishBackground(changed);
        assert.equal(background.cache.get("data"), changed);
        assert.equal(background.update.mock.callCount(), 1);
        publishBackground([]);
        assert.deepEqual(background.props.getItems(background), []);
        assert.equal(background.update.mock.callCount(), 2);
        assert.equal(current.cache.get("data"), headers);
        assert.equal(current.update.mock.callCount(), 0);
      } finally {
        other.destroy();
      }
    });

    it("maps shared buffer positions separately in each split", (t) => {
      const sibling = editor.copy();
      try {
        t.mock.method(
          sibling,
          "screenPositionForBufferPosition",
          globalThis.mockResult.value({ row: 2 }),
        );
        observeMarkers.mock.mockImplementation((_editor, publish) => {
          publish(headers);
          return new Disposable();
        });
        const first = createLayer(t, editor);
        const second = createLayer(t, sibling);

        assert.equal(first.props.getItems(first)[0].row, 4);
        assert.equal(second.props.getItems(second)[0].row, 2);
        assert.deepEqual(globalThis.callArgs(sibling.screenPositionForBufferPosition), [
          [headers[0].startPoint],
        ]);
      } finally {
        sibling.destroy();
      }
    });

    it("ignores callbacks and late disposal from a replaced layer", (t) => {
      const releaseFirst = t.mock.fn();
      const releaseSecond = t.mock.fn();
      observeMarkers.mock.mockImplementation(
        globalThis.mockResult.sequence([
          new Disposable(releaseFirst),
          new Disposable(releaseSecond),
        ]),
      );
      const first = createLayer(t, editor);
      const stale = observeMarkers.mock.calls.at(-1).arguments[1];
      const second = createLayer(t, editor);
      const publish = observeMarkers.mock.calls.at(-1).arguments[1];

      assert.equal(releaseFirst.mock.callCount(), 1);
      first.disposables.dispose();
      stale(headers);
      assert.equal(first.cache.has("data"), false);
      assert.equal(first.update.mock.callCount(), 0);
      assert.equal(releaseSecond.mock.callCount(), 0);
      publish(headers);
      assert.equal(second.cache.get("data"), headers);
      assert.equal(second.update.mock.callCount(), 1);
      lumine.config.set("navigation-panel.marker.maxDepth", 4);
      assert.equal(second.update.mock.callCount(), 2);

      second.disposables.dispose();
      assert.equal(releaseSecond.mock.callCount(), 1);
      assert.equal(markerLayer.layers.has(editor), false);
      publish([]);
      assert.equal(second.update.mock.callCount(), 2);
    });

    it("retires the subscription if the layer detaches during initial delivery", (t) => {
      const release = t.mock.fn();
      observeMarkers.mock.mockImplementation((_editor, publish) => {
        publish(headers);
        markerLayer.layers.get(editor).layer.disposables.dispose();
        return new Disposable(release);
      });
      const layer = createLayer(t, editor);
      assert.equal(release.mock.callCount(), 1);
      assert.equal(markerLayer.layers.has(editor), false);
      assert.equal(layer.cache.has("data"), false);
    });

    it("releases all layers without painting during or after deactivation", async (t) => {
      const sibling = editor.copy();
      const release = t.mock.fn();
      let publishSibling;
      observeMarkers.mock.mockImplementation(
        globalThis.mockResult.sequence([
          new Disposable(() => publishSibling(headers)),
          new Disposable(release),
        ]),
      );
      const layer = createLayer(t, editor);
      const publish = observeMarkers.mock.calls.at(-1).arguments[1];
      publish(headers);
      layer.update.mock.resetCalls();
      const second = createLayer(t, sibling);
      publishSibling = observeMarkers.mock.calls.at(-1).arguments[1];
      try {
        await lumine.packages.deactivatePackage("navigation-panel");
        assert.equal(release.mock.callCount(), 1);
        assert.equal(markerLayer.layers.size, 0);
        assert.equal(layer.cache.has("data"), false);
        publish(headers);
        lumine.config.set("navigation-panel.marker.maxDepth", 2);
        second.disposables.dispose();
        assert.equal(layer.update.mock.callCount(), 0);
        assert.equal(second.update.mock.callCount(), 0);
        assert.equal(release.mock.callCount(), 1);
      } finally {
        sibling.destroy();
      }
    });
  });
});
