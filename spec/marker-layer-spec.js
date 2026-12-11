const path = require("path");
const { CompositeDisposable, Disposable } = require("lumine");

// Activate by path: resolving by name would need this checkout linked into
// ~/.lumine/packages-dev first.
const packageRoot = path.join(__dirname, "..");

describe("navigation-panel marker layer", () => {
  let editor, mainModule, markerLayer, attached, observeMarkers;

  beforeEach(async () => {
    jasmine.attachToDOM(lumine.views.getView(lumine.workspace));
    editor = await lumine.workspace.open();
    editor.setText(Array(30).fill("lorem ipsum").join("\n"));
    // The harness keeps one config for the whole window, so a depth another
    // spec set would leak into this one.
    lumine.config.unset("navigation-panel.marker.maxDepth");
    lumine.config.unset("navigation-panel.marker.threshold");
    const pack = await lumine.packages.activatePackage(packageRoot);
    mainModule = pack.mainModule;
    markerLayer = mainModule.markerLayer;
    observeMarkers = spyOn(markerLayer.outlines, "observeMarkers").and.callFake(
      () => new Disposable(),
    );
    attached = [];
  });

  afterEach(async () => {
    for (const layer of attached) {
      layer.disposables.dispose();
    }
    await lumine.packages.deactivatePackage("navigation-panel");
  });

  function createLayer(layerEditor, provider = mainModule.provideMarkerLayer()) {
    const layer = {
      editor: layerEditor,
      props: provider,
      cache: new Map(),
      items: [],
      disposables: new CompositeDisposable(),
      update: jasmine.createSpy("update"),
    };
    // Attach through the provider contract, exactly like a marker host does.
    provider.initialize(layer);
    attached.push(layer);
    return layer;
  }

  describe("activation", () => {
    it("activates and observes its configuration", () => {
      expect(lumine.packages.isPackageActive("navigation-panel")).toBe(true);
      expect(markerLayer.maxDepth).toBe(0);

      lumine.config.set("navigation-panel.marker.maxDepth", 3);
      expect(markerLayer.maxDepth).toBe(3);
    });
  });

  describe("marker layer provider", () => {
    let provider;

    beforeEach(() => {
      provider = mainModule.provideMarkerLayer();
    });

    it("describes the navigation layer", () => {
      expect(provider.name).toBe("navigation");
      expect(provider.enabled).toBe("navigation-panel.marker.enabled");
      expect(provider.threshold).toBe("navigation-panel.marker.threshold");
      expect(typeof provider.initialize).toBe("function");
      expect(typeof provider.getItems).toBe("function");
    });

    it("re-runs the layer when the max depth changes", () => {
      const layer = createLayer(editor, provider);

      lumine.config.set("navigation-panel.marker.maxDepth", 4);
      expect(layer.update).toHaveBeenCalled();
    });

    it("maps cached headers to marker items with level classes", () => {
      const layer = createLayer(editor, provider);
      layer.cache.set("data", [
        { revel: 1, startPoint: { row: 2, column: 0 } },
        { revel: 3, startPoint: { row: 10, column: 0 } },
      ]);

      const items = provider.getItems(layer);
      expect(items).toEqual([
        { row: 2, cls: "navigation-marker navigation-marker-1" },
        { row: 10, cls: "navigation-marker navigation-marker-3" },
      ]);
    });

    it("skips headers without a start point", () => {
      const layer = createLayer(editor, provider);
      layer.cache.set("data", [{ revel: 1 }, { revel: 2, startPoint: { row: 5, column: 0 } }]);

      const items = provider.getItems(layer);
      expect(items.length).toBe(1);
      expect(items[0].row).toBe(5);
    });

    it("filters headers deeper than maxDepth", () => {
      lumine.config.set("navigation-panel.marker.maxDepth", 2);
      const layer = createLayer(editor, provider);
      layer.cache.set("data", [
        { revel: 1, startPoint: { row: 1, column: 0 } },
        { revel: 2, startPoint: { row: 2, column: 0 } },
        { revel: 3, startPoint: { row: 3, column: 0 } },
      ]);

      const items = provider.getItems(layer);
      expect(items.map((item) => item.row)).toEqual([1, 2]);
    });

    it("returns no items without cached data", () => {
      const layer = createLayer(editor, provider);
      expect(provider.getItems(layer)).toEqual([]);
    });
  });

  describe("buffer outline subscriptions", () => {
    const headers = [{ revel: 2, startPoint: { row: 4, column: 0 } }];

    it("seeds an attached layer immediately from the last scan", () => {
      observeMarkers.and.callFake((_editor, publish) => {
        publish(headers);
        return new Disposable();
      });
      const layer = createLayer(editor);

      expect(observeMarkers).toHaveBeenCalledTimes(1);
      expect(observeMarkers.calls.first().args[0]).toBe(editor);
      expect(typeof observeMarkers.calls.first().args[1]).toBe("function");
      expect(layer.cache.get("data")).toBe(headers);
      expect(layer.update).toHaveBeenCalledTimes(1);
      expect(layer.props.getItems(layer)).toEqual([
        { row: 4, cls: "navigation-marker navigation-marker-2" },
      ]);
    });

    it("updates and clears the requested editor independently of the active editor", () => {
      const current = createLayer(editor);
      const publishCurrent = observeMarkers.calls.mostRecent().args[1];
      publishCurrent(headers);
      current.update.calls.reset();
      const other = lumine.workspace.buildTextEditor();
      try {
        const background = createLayer(other);
        const publishBackground = observeMarkers.calls.mostRecent().args[1];
        const changed = [{ revel: 1, startPoint: { row: 0, column: 0 } }];
        expect(lumine.workspace.getActiveTextEditor()).toBe(editor);
        publishBackground(changed);
        expect(background.cache.get("data")).toBe(changed);
        expect(background.update).toHaveBeenCalledTimes(1);
        publishBackground([]);
        expect(background.props.getItems(background)).toEqual([]);
        expect(background.update).toHaveBeenCalledTimes(2);
        expect(current.cache.get("data")).toBe(headers);
        expect(current.update).not.toHaveBeenCalled();
      } finally {
        other.destroy();
      }
    });

    it("maps shared buffer positions separately in each split", () => {
      const sibling = editor.copy();
      try {
        spyOn(sibling, "screenPositionForBufferPosition").and.returnValue({ row: 2 });
        observeMarkers.and.callFake((_editor, publish) => {
          publish(headers);
          return new Disposable();
        });
        const first = createLayer(editor);
        const second = createLayer(sibling);

        expect(first.props.getItems(first)[0].row).toBe(4);
        expect(second.props.getItems(second)[0].row).toBe(2);
        expect(sibling.screenPositionForBufferPosition).toHaveBeenCalledOnceWith(
          headers[0].startPoint,
        );
      } finally {
        sibling.destroy();
      }
    });

    it("ignores callbacks and late disposal from a replaced layer", () => {
      const releaseFirst = jasmine.createSpy("releaseFirst");
      const releaseSecond = jasmine.createSpy("releaseSecond");
      observeMarkers.and.returnValues(new Disposable(releaseFirst), new Disposable(releaseSecond));
      const first = createLayer(editor);
      const stale = observeMarkers.calls.mostRecent().args[1];
      const second = createLayer(editor);
      const publish = observeMarkers.calls.mostRecent().args[1];

      expect(releaseFirst).toHaveBeenCalledTimes(1);
      first.disposables.dispose();
      stale(headers);
      expect(first.cache.has("data")).toBeFalse();
      expect(first.update).not.toHaveBeenCalled();
      expect(releaseSecond).not.toHaveBeenCalled();
      publish(headers);
      expect(second.cache.get("data")).toBe(headers);
      expect(second.update).toHaveBeenCalledTimes(1);
      lumine.config.set("navigation-panel.marker.maxDepth", 4);
      expect(second.update).toHaveBeenCalledTimes(2);

      second.disposables.dispose();
      expect(releaseSecond).toHaveBeenCalledTimes(1);
      expect(markerLayer.layers.has(editor)).toBeFalse();
      publish([]);
      expect(second.update).toHaveBeenCalledTimes(2);
    });

    it("retires the subscription if the layer detaches during initial delivery", () => {
      const release = jasmine.createSpy("release");
      observeMarkers.and.callFake((_editor, publish) => {
        publish(headers);
        markerLayer.layers.get(editor).layer.disposables.dispose();
        return new Disposable(release);
      });
      const layer = createLayer(editor);
      expect(release).toHaveBeenCalledTimes(1);
      expect(markerLayer.layers.has(editor)).toBeFalse();
      expect(layer.cache.has("data")).toBeFalse();
    });

    it("releases all layers without painting during or after deactivation", async () => {
      const sibling = editor.copy();
      const release = jasmine.createSpy("release");
      let publishSibling;
      observeMarkers.and.returnValues(
        new Disposable(() => publishSibling(headers)),
        new Disposable(release),
      );
      const layer = createLayer(editor);
      const publish = observeMarkers.calls.mostRecent().args[1];
      publish(headers);
      layer.update.calls.reset();
      const second = createLayer(sibling);
      publishSibling = observeMarkers.calls.mostRecent().args[1];
      try {
        await lumine.packages.deactivatePackage("navigation-panel");
        expect(release).toHaveBeenCalledTimes(1);
        expect(markerLayer.layers.size).toBe(0);
        expect(layer.cache.has("data")).toBeFalse();
        publish(headers);
        lumine.config.set("navigation-panel.marker.maxDepth", 2);
        second.disposables.dispose();
        expect(layer.update).not.toHaveBeenCalled();
        expect(second.update).not.toHaveBeenCalled();
        expect(release).toHaveBeenCalledTimes(1);
      } finally {
        sibling.destroy();
      }
    });
  });
});
