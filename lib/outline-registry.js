const { CompositeDisposable, Disposable } = require("lumine");
const { BufferOutline } = require("./buffer-outline");

// Observe just the selected tab in each pane, including other windows.
// Asking every restored tab for its element would construct hidden renderers.
function observeVisibleEditors(setVisible) {
  const subscriptions = new CompositeDisposable();
  subscriptions.add(
    lumine.workspace.getCenter().observePanes((pane) => {
      let view;
      const watch = (item) => {
        view?.dispose();
        if (!lumine.workspace.isTextEditor(item) || item.isDestroyed()) return;
        const element = item.getElement();
        let visible = false;
        const sync = (value) => {
          if (visible === value) return;
          visible = value;
          setVisible(item, visible);
        };
        view = new CompositeDisposable(
          element.onDidAttach(() => sync(element.isVisible())),
          element.onDidDetach(() => sync(false)),
          element.onDidChangeVisibility(sync),
          new Disposable(() => sync(false)),
        );
        sync(element.isVisible());
      };
      const tracked = new CompositeDisposable(
        pane.observeActiveItem(watch),
        new Disposable(() => view?.dispose()),
        pane.onDidDestroy(() => {
          subscriptions.remove(tracked);
          tracked.dispose();
        }),
      );
      subscriptions.add(tracked);
    }),
  );
  return subscriptions;
}

class OutlineRegistry {
  constructor(markers) {
    this.markers = markers;
    this.outlines = new Map();
    this.subscriptions = new CompositeDisposable();
  }

  observeWorkspace() {
    this.subscriptions.add(
      observeVisibleEditors((editor, visible) => this.setVisible(editor, visible)),
    );
  }

  forEditor(editor) {
    if (!this.configSubscription) {
      this.configSubscription = lumine.config.onDidChange("navigation-panel", () => {
        for (const outline of this.outlines.values()) outline.settingsChanged();
      });
      this.subscriptions.add(this.configSubscription);
    }
    const buffer = editor.getBuffer();
    let outline = this.outlines.get(buffer);
    if (!outline) {
      outline = new BufferOutline(buffer, this.markers);
      this.outlines.set(buffer, outline);
      outline.subscriptions.add(
        buffer.onDidDestroy(() => {
          outline.destroy();
          this.outlines.delete(buffer);
        }),
      );
    }
    this.markers?.observeEditor(editor);
    return outline;
  }

  setVisible(editor, visible) {
    if (visible) this.forEditor(editor).setVisible(editor, true);
    else this.outlines.get(editor.getBuffer())?.setVisible(editor, false);
  }

  observeMarkers(editor, callback) {
    return this.forEditor(editor).observeMarkers(editor, callback);
  }

  toggleMarkers() {
    this.markers.markLines = !this.markers.markLines;
    if (!this.markers.markLines) this.markers.clearAll();
    for (const outline of this.outlines.values()) outline.updateMarkers();
  }

  destroy() {
    this.subscriptions.dispose();
    for (const outline of this.outlines.values()) outline.destroy();
    this.outlines.clear();
    this.markers?.destroy();
  }
}

module.exports = { OutlineRegistry };
