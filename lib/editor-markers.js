const { Disposable } = require("lumine");

function groupByLevel(headers, userLevel, groups = new Map()) {
  for (const item of headers) {
    if (item.startPoint) {
      const level = userLevel ? item.level : item.revel;
      let group = groups.get(level);
      if (!group) groups.set(level, (group = []));
      group.push(item);
    }
    if (item.children?.length) groupByLevel(item.children, userLevel, groups);
  }
  return groups;
}

function rangeKey(start, end) {
  return `${start.row},${start.column},${end.row},${end.column}`;
}

function markHeading(layer, { startPoint, endPoint }) {
  layer.markRange([startPoint, endPoint ?? startPoint], {
    exclusive: true,
    // Keep the decoration through edits until the next scan, but hide it
    // immediately when the entire heading is removed or replaced.
    invalidate: "surround",
  });
}

// The buffer already tracks shifts through edits. Compare the live ranges,
// including both columns, and match duplicate adapter positions one at a time.
function reconcileMarkers(layer, headers) {
  let additions = headers;
  if (layer.getMarkerCount()) {
    // Most scanners emit a single range per row. Only index full range
    // keys for extras, even after an insertion changes marker order.
    const byRow = new Map();
    const extras = new Map();
    for (const item of headers) {
      const { startPoint, endPoint } = item;
      if (!byRow.has(startPoint.row)) byRow.set(startPoint.row, item);
      else {
        const key = rangeKey(startPoint, endPoint ?? startPoint);
        const matches = extras.get(key);
        if (matches) matches.push(item);
        else extras.set(key, [item]);
      }
    }

    const removals = [];
    for (const marker of layer.getMarkers()) {
      if (marker.isValid()) {
        const { start, end } = marker.getRange();
        const item = byRow.get(start.row);
        if (item && start.column === item.startPoint.column) {
          const to = item.endPoint ?? item.startPoint;
          if (end.row === to.row && end.column === to.column) {
            byRow.delete(start.row);
            continue;
          }
        }
        if (extras.size && extras.get(rangeKey(start, end))?.pop()) continue;
      }
      removals.push(marker);
    }
    if (removals.length === layer.getMarkerCount()) layer.clear();
    else {
      for (const marker of removals) marker.destroy();
      additions = [...byRow.values()];
      for (const matches of extras.values()) {
        for (const item of matches) additions.push(item);
      }
    }
  }
  for (const heading of additions) markHeading(layer, heading);
}

// Each level has one marker layer on the buffer. Every editor displaying that
// buffer owns its own decorations, even when it joins after the last scan.
class EditorMarkers {
  constructor() {
    this.markerType = lumine.config.get("navigation-panel.editor.markerType");
    this.markLines = lumine.config.get("navigation-panel.editor.markLines");
    this.markerUserLevel = lumine.config.get("navigation-panel.editor.markerUserLevel");
    this.buffers = new Map();
    this.layerSizes = new WeakMap();
  }

  observeEditor(editor) {
    if (this.destroyed || editor.isDestroyed()) return new Disposable();
    const buffer = editor.getBuffer();
    let state = this.buffers.get(buffer);
    if (!state) {
      state = { layers: new Map(), views: new Map(), headers: null };
      this.buffers.set(buffer, state);
    }
    const existing = state.views.get(editor);
    if (existing) return existing.lease;

    const decorations = new Map();
    const lease = new Disposable(() => {
      subscription.dispose();
      state.views.delete(editor);
      for (const group of decorations.values()) {
        for (const decoration of group) decoration.destroy();
      }
      if (!state.views.size) {
        this.buffers.delete(buffer);
        for (const layer of state.layers.values()) layer.destroy();
      }
    });
    const subscription = editor.onDidDestroy(() => lease.dispose());
    state.views.set(editor, { decorations, lease });
    if (state.layers.size) {
      editor.batchDecorations(() => {
        for (const [level, layer] of state.layers) {
          decorations.set(level, this.decorateLayer(editor, layer, level));
        }
      });
    }
    return lease;
  }

  getLayer(editor, level) {
    return this.buffers.get(editor.getBuffer())?.layers.get(level);
  }

  isCurrent(editor, headers) {
    return this.buffers.get(editor.getBuffer())?.headers?.deref() === headers;
  }

  // Only an isolated one-row rename can take this path. Its scanner has
  // already checked the hierarchy, level and start column. A shared layer
  // moves with the text, so only this one marker may need repair.
  refreshTitle(editor, { previous, headers, heading }, signal) {
    const buffer = editor.getBuffer();
    const state = this.buffers.get(buffer);
    if (!state?.views.has(editor) || state.headers?.deref() !== previous) return false;
    for (const layer of state.layers.values()) {
      if (layer.isDestroyed() || layer.getMarkerCount() !== this.layerSizes.get(layer))
        return false;
    }
    const layer = state.layers.get(this.markerUserLevel ? heading.level : heading.revel);
    if (!layer) return false;
    const matches = layer.findMarkers({ startRow: heading.startPoint.row });
    if (matches.length !== 1) return false;
    const marker = matches[0];
    const revision = buffer.getTextRevision();
    state.headers = null;
    const current = () =>
      !signal.aborted &&
      !state.headers &&
      !layer.isDestroyed() &&
      revision === buffer.getTextRevision();
    if (marker.isValid()) {
      const range = [heading.startPoint, heading.endPoint];
      if (!marker.getRange().isEqual(range)) marker.setRange(range);
    } else {
      editor.batchDecorations(() => {
        marker.destroy();
        // A destruction listener can edit the buffer or install new markers.
        if (current()) markHeading(layer, heading);
      });
    }
    if (current()) state.headers = new WeakRef(headers);
    return true;
  }

  refresh(editor, headers) {
    if (this.destroyed || editor.isDestroyed()) return;
    if (!this.markLines || !headers) return this.clear(editor);
    this.observeEditor(editor);
    const buffer = editor.getBuffer();
    const state = this.buffers.get(buffer);
    editor.batchDecorations(() => {
      state.headers = null;
      const groups = groupByLevel(headers, this.markerUserLevel);
      // User-assigned levels can vary arbitrarily across edits.
      for (const [level, layer] of state.layers) {
        if (layer.isDestroyed() || !groups.has(level)) this.destroyLayer(state, level, layer);
      }
      for (const [level, group] of groups) {
        let layer = state.layers.get(level);
        if (!layer) {
          layer = buffer.addMarkerLayer({ role: `navigation-marker-${level}` });
          state.layers.set(level, layer);
          for (const [editor, view] of state.views) {
            view.decorations.set(level, this.decorateLayer(editor, layer, level));
          }
        }
        reconcileMarkers(layer, group);
        this.layerSizes.set(layer, group.length);
      }
      // Only test identity here. Adapter headers can retain the old editor.
      state.headers = new WeakRef(headers);
    });
  }

  decorateLayer(editor, layer, level) {
    return this.markerType.split("&").map((type) =>
      editor.decorateMarkerLayer(layer, {
        type,
        class: `navigation-marker-${level} navigation-marker ${type}-decoration`,
      }),
    );
  }

  destroyLayer(state, level, layer) {
    // Destroying the buffer layer also destroys its per-view decorations.
    state.layers.delete(level);
    for (const view of state.views.values()) view.decorations.delete(level);
    layer.destroy();
  }

  clear(editor) {
    this.clearBuffer(editor.getBuffer());
  }

  clearBuffer(buffer) {
    const state = this.buffers.get(buffer);
    if (!state) return;
    state.headers = null;
    if (!state.layers.size) return;
    const clear = () => {
      for (const [level, layer] of state.layers) this.destroyLayer(state, level, layer);
    };
    const editor = [...state.views.keys()].find((view) => !view.isDestroyed());
    if (editor) editor.batchDecorations(clear);
    else clear();
  }

  clearAll() {
    for (const buffer of this.buffers.keys()) this.clearBuffer(buffer);
  }

  destroy() {
    this.destroyed = true;
    for (const state of this.buffers.values()) {
      for (const view of state.views.values()) view.lease.dispose();
    }
  }
}

module.exports = { EditorMarkers };
