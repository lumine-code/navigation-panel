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
        // The emitter walks a snapshot. A listener earlier in that snapshot
        // can activate a different item, even while we release the old view.
        if (tracked.disposed || item !== pane.getActiveItem()) return;
        const previous = view;
        const current = new CompositeDisposable();
        view = current;
        previous?.dispose();
        if (current.disposed || !lumine.workspace.isTextEditor(item) || item.isDestroyed()) return;
        const element = item.getElement();
        if (current.disposed) return;
        let visible = false;
        const sync = (value) => {
          if (current.disposed || visible === value) return;
          visible = value;
          setVisible(item, visible);
        };
        current.add(
          element.onDidAttach(() => sync(element.isVisible())),
          element.onDidDetach(() => sync(false)),
          element.onDidChangeVisibility(sync),
          new Disposable(() => {
            if (visible) setVisible(item, false);
          }),
        );
        sync(element.isVisible());
      };
      const tracked = new CompositeDisposable(
        pane.onDidChangeActiveItem(watch),
        new Disposable(() => view?.dispose()),
        pane.onDidDestroy(() => {
          subscriptions.remove(tracked);
          tracked.dispose();
        }),
      );
      subscriptions.add(tracked);
      watch(pane.getActiveItem());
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

  // The shared observer must not capture the first buffer and its outline.
  observeSettings() {
    const subscription = lumine.config.onDidChange("navigation-panel", () => {
      for (const outline of this.outlines.values()) {
        if (subscription !== this.configSubscription) return;
        outline.settingsChanged();
      }
    });
    this.subscriptions.add(subscription);
    this.configSubscription = subscription;
  }

  forEditor(editor) {
    if (!this.configSubscription) this.observeSettings();
    const buffer = editor.getBuffer();
    let outline = this.outlines.get(buffer);
    if (!outline) {
      outline = new BufferOutline(buffer, this.markers);
      this.outlines.set(buffer, outline);
      outline.subscriptions.add(
        buffer.onDidDestroy(() => {
          outline.destroy();
          this.outlines.delete(buffer);
          if (!this.outlines.size && this.configSubscription) {
            const previous = this.configSubscription;
            this.configSubscription = null;
            this.subscriptions.remove(previous);
            previous.dispose();
          }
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
    this.configSubscription = null;
    this.subscriptions.dispose();
    for (const outline of this.outlines.values()) outline.destroy();
    this.outlines.clear();
    this.markers?.destroy();
  }
}

module.exports = { OutlineRegistry };
