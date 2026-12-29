const { Disposable } = require("lumine");

function lastUnwrappedRow(editor) {
  const display = editor.displayLayer;
  if (!display?.hasStableUnfoldedRows?.()) return -1;
  if (display.softWrapColumn === Infinity) return editor.getLastBufferRow();
  // Even with soft wrap turned off the editor can wrap unusually long
  // lines. Trust only rows it has already projected without a wrap.
  return display.spatialIndex?.getChangeCount() === 0 ? display.indexedBufferRowCount - 1 : -1;
}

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
        const headers = cache.get("data") || [];
        // Check the current projection in this split on every request.
        // A stale point beyond EOF still needs the editor's normal clipping.
        const lastRow = headers.length > 1 ? lastUnwrappedRow(editor) : -1;
        const classes = new Map();
        for (const header of headers) {
          if (this.maxDepth && header.revel > this.maxDepth) {
            continue;
          }
          if (!header.startPoint) {
            continue;
          }
          let cls = classes.get(header.revel);
          if (!cls) {
            cls = `navigation-marker navigation-marker-${header.revel}`;
            classes.set(header.revel, cls);
          }
          const point = header.startPoint;
          const row =
            point.row >= 0 && point.row <= lastRow
              ? point.row
              : editor.screenPositionForBufferPosition(point).row;
          items.push({ row, cls });
        }
        return items;
      },
    };
  },
};
