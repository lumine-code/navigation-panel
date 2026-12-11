const { Disposable } = require("lumine");

// The hub provides one layer per editor. Splits share the buffer outline
// while folds and soft wrapping give each view its own screen coordinates.
module.exports = {
  activate(outlines) {
    this.outlines = outlines;
    this.layers = new Map();
    this.depthSubscription = lumine.config.observe("navigation-panel.marker.maxDepth", (value) => {
      this.maxDepth = value;
      for (const { layer } of this.layers.values()) layer.update();
    });
  },

  deactivate() {
    this.outlines = null;
    this.depthSubscription.dispose();
    for (const { release } of this.layers.values()) release.dispose();
  },

  attach(layer) {
    const { outlines, layers } = this;
    if (!outlines) return;
    const { editor } = layer;
    const previous = layers.get(editor);
    let subscription;
    const release = new Disposable(() => {
      if (layers.get(editor)?.release === release) layers.delete(editor);
      layer.cache.delete("data");
      subscription?.dispose();
    });
    layers.set(editor, { layer, release });
    layer.disposables.add(release);
    previous?.release.dispose();
    if (release.disposed) return;

    // The first delivery can be synchronous and retire this layer before
    // observeMarkers returns its subscription.
    subscription = outlines.observeMarkers(editor, (headers) => {
      if (release.disposed || outlines !== this.outlines) return;
      layer.cache.set("data", headers);
      layer.update();
    });
    if (release.disposed) subscription.dispose();
  },

  provideMarkerLayer() {
    return {
      name: "navigation",
      description: "Navigation-panel header markers",
      enabled: "navigation-panel.marker.enabled",
      threshold: "navigation-panel.marker.threshold",
      initialize: (layer) => this.attach(layer),
      getItems: ({ editor, cache }) => {
        const items = [];
        for (const header of cache.get("data") || []) {
          if (this.maxDepth && header.revel > this.maxDepth) {
            continue;
          }
          if (!header.startPoint) {
            continue;
          }
          items.push({
            row: editor.screenPositionForBufferPosition(header.startPoint).row,
            cls: `navigation-marker navigation-marker-${header.revel}`,
          });
        }
        return items;
      },
    };
  },
};
