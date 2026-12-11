const { Disposable } = require("lumine");

// Each level has one marker layer on the buffer. Every editor displaying that
// buffer owns its own decorations, even when it joins after the last scan.
class EditorMarkers {
  constructor() {
    this.markerType = lumine.config.get("navigation-panel.editor.markerType");
    this.markLines = lumine.config.get("navigation-panel.editor.markLines");
    this.markerUserLevel = lumine.config.get("navigation-panel.editor.markerUserLevel");
    this.buffers = new Map();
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

  refresh(editor, headers) {
    if (this.destroyed || editor.isDestroyed()) return;
    if (!this.markLines || !headers) return this.clear(editor);
    this.observeEditor(editor);
    const buffer = editor.getBuffer();
    const state = this.buffers.get(buffer);
    editor.batchDecorations(() => {
      state.headers = null;
      for (const layer of state.layers.values()) layer.clear();
      this.refreshHeaders(buffer, state, headers);
      // User-assigned levels can vary arbitrarily across edits.
      for (const [level, layer] of state.layers) {
        if (!layer.getMarkerCount()) this.destroyLayer(state, level, layer);
      }
      // Only test identity here. Adapter headers can retain the old editor.
      state.headers = new WeakRef(headers);
    });
  }

  refreshHeaders(buffer, state, headers) {
    for (const item of headers) {
      if (item.startPoint) {
        const level = this.markerUserLevel ? item.level : item.revel;
        let layer = state.layers.get(level);
        if (!layer) {
          layer = buffer.addMarkerLayer({ role: `navigation-marker-${level}` });
          state.layers.set(level, layer);
          for (const [editor, view] of state.views) {
            view.decorations.set(level, this.decorateLayer(editor, layer, level));
          }
        }
        layer.markRange([item.startPoint, item.endPoint ?? item.startPoint], {
          exclusive: true,
          // Keep the decoration through edits until the next scan, but hide it
          // immediately when the entire heading is removed or replaced.
          invalidate: "surround",
        });
      }
      if (item.children?.length) this.refreshHeaders(buffer, state, item.children);
    }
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
