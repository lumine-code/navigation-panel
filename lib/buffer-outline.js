const { CompositeDisposable, Disposable, waitWithSignal } = require("lumine");
const { captureEditorSnapshot, sameEditorSnapshot, createScanner } = require("./editor-snapshot");
const { OutlineEdit, shiftHeadings, editHeadings } = require("./outline-edit");

function markerPositions(headers, previous) {
  // The marker hub handles changes to folds and wrapping in each split.
  // Only a new sequence of buffer positions or levels needs a notification.
  let points = previous ?? [];
  let index = 0;
  function visit(items) {
    for (const { startPoint, revel, children } of items) {
      if (startPoint) {
        if (points === previous) {
          const old = previous[index];
          if (
            !old ||
            old.revel !== revel ||
            old.startPoint.row !== startPoint.row ||
            old.startPoint.column !== startPoint.column
          )
            points = previous.slice(0, index);
        }
        if (points !== previous) points.push({ startPoint, revel });
        index++;
      }
      if (children?.length) visit(children);
    }
  }
  if (headers) visit(headers);
  return points.length === index ? points : points.slice(0, index);
}

// The buffer owns the text, grammar and scan. Views only express demand:
// the current panel needs the outline, visible editors need their markers.
// Keep a single result while the buffer is open, including across tab switches.
class BufferOutline {
  constructor(buffer, markers) {
    this.buffer = buffer;
    this.markers = markers;
    this.visible = new Set();
    this.maps = new Set();
    this.publication = 0;
    this.subscriptions = new CompositeDisposable(
      buffer.onDidChange((event) => {
        this.publication++;
        if (this.base && (!this.consumer() || !this.base.record(event, buffer.getTextRevision())))
          this.base = null;
        this.cache = null;
        // A queued document update will read the latest text when it runs.
        if (this.task?.started) this.cancel();
      }),
      buffer.onDidStopChanging((event) => this.request(event)),
      buffer.onDidChangeLanguageMode(() => {
        if (this.external) return;
        if (this.consumer()) this.request();
        else this.clearHidden();
      }),
    );
  }

  observePanel(editor, callback, traceVisible = () => true) {
    const panel = { editor, callback, traceVisible };
    this.panel = panel;
    // A scan shared with another split can outlive its original viewport.
    if (this.task) this.task.ranges = null;
    this.request();
    return new Disposable(() => {
      if (this.panel !== panel) return;
      this.panel = null;
      this.cancelIfIdle();
    });
  }

  // A text editor may be claimed by an external adapter. Its published
  // positions take precedence until that observation is retired.
  useAdapter(editor, adapter) {
    this.publication++;
    this.base = null;
    this.cancel();
    const external = { editor, ownsMarkers: adapter.managesEditorMarkers };
    this.external = external;
    if (external.ownsMarkers) this.markers?.clear(editor);
    return {
      update: (headers) => {
        if (this.external !== external) return;
        external.result = { headers };
        this.deliver(editor, external.result);
      },
      dispose: () => {
        if (this.external !== external) return;
        const publication = ++this.publication;
        this.external = null;
        this.request();
        // A cache hit already replaced the adapter's positions. Otherwise
        // a hidden buffer or a pending scan could retain them indefinitely.
        if (this.publication !== publication || !external.result?.headers?.length) return;
        if (!external.ownsMarkers) this.markers?.clearBuffer(this.buffer);
        if (this.publication === publication && this.maps.size) this.publish({ headers: null });
      },
    };
  }

  updateMarkers() {
    if (this.external) {
      this.paint(this.external.editor, this.external.result?.headers);
    } else if (this.markers.markLines) this.request();
    else this.cancelIfIdle();
  }

  observeMarkers(editor, callback) {
    const map = { editor, callback };
    this.maps.add(map);
    if (this.external?.result) this.publish(this.external.result);
    else this.request();
    return new Disposable(() => {
      this.maps.delete(map);
      this.cancelIfIdle();
    });
  }

  setVisible(editor, visible) {
    if (visible) {
      this.visible.add(editor);
      this.request();
    } else {
      this.visible.delete(editor);
      this.cancelIfIdle();
    }
  }

  consumer() {
    if (this.destroyed || this.external) return;
    if (this.panel) return this.panel.editor;
    if (this.markers?.markLines) return this.visible.values().next().value;
    for (const { editor } of this.maps) if (this.visible.has(editor)) return editor;
  }

  cancelIfIdle() {
    if (!this.consumer()) {
      if (!this.cache) this.base = null;
      this.cancel();
    }
  }

  cancel() {
    const task = this.task;
    this.task = null;
    task?.scheduled?.dispose();
    task?.controller.abort();
  }

  invalidate() {
    this.publication++;
    this.cancel();
    this.cache = null;
    this.base = null;
  }

  clearHidden() {
    this.invalidate();
    this.markers?.clearBuffer(this.buffer);
    if (this.maps.size) this.publish({ headers: null });
  }

  settingsChanged() {
    if (this.external) return;
    const editor = this.consumer();
    if (!editor) {
      if (
        this.scannerName &&
        lumine.config.get(`navigation-panel.scanners.${this.scannerName}`) === false
      ) {
        this.clearHidden();
        this.scannerName = null;
      }
      return;
    }
    this.request();
  }

  request(event) {
    const editor = this.consumer();
    if (!editor || editor.isDestroyed()) return;
    const snapshot = captureEditorSnapshot(editor);
    this.scannerName = snapshot.scannerName;
    if (sameEditorSnapshot(this.cache?.snapshot, snapshot)) {
      this.cancel();
      this.deliver(editor, this.cache);
      return;
    }
    if (!snapshot.scannerPath) {
      this.invalidate();
      this.empty ??= { snapshot: { ...snapshot, reusable: false }, headers: null };
      this.deliver(editor, this.empty);
      return;
    }
    this.empty = null;
    if (sameEditorSnapshot(this.task?.snapshot, snapshot)) return;
    this.cancel();
    let shift, edit;
    // A settings change or a new observer can request the same edited
    // revision before the normal stop-changing notification.
    if (this.base) {
      const source = this.buffer.getTextSnapshot();
      const plan = this.base.plan(snapshot, source);
      if (plan === "title" || plan === "structure") {
        const { result, first, last, delta, keepLast } = this.base;
        edit = {
          previous: result.headers,
          first,
          last,
          delta,
          keepLast,
          scannerName: snapshot.scannerName,
          points: result.points,
        };
      } else if (plan === "body") {
        const { result, trigger, first, delta } = this.base;
        if (!delta) {
          snapshot.reusable = result.snapshot.reusable;
          const next = { ...result, snapshot };
          this.base = new OutlineEdit(next, source, trigger);
          this.cache = next;
          this.deliver(editor, next);
          return;
        }
        shift = { headers: result.headers, first, delta };
      }
    }
    this.base = null;
    // Reading event.changes compacts the entire edit batch. Only a tracing
    // panel needs the ranges. An untraced edit still suppresses the initial
    // reveal, and the task must not retain the old text via the event.
    let ranges = null;
    if (this.panel && event) {
      ranges = this.panel.traceVisible() ? event.changes.map((change) => change.newRange) : [];
    }
    const task = { snapshot, ranges, shift, edit, controller: new AbortController() };
    this.task = task;
    task.scheduled = lumine.views.updateDocument(() => this.scan(task));
  }

  async scan(task) {
    if (this.task !== task) return;
    task.scheduled = null;
    task.started = true;
    try {
      const editor = this.consumer();
      if (!editor) return;
      const snapshot = captureEditorSnapshot(editor);
      const sameRevision = sameEditorSnapshot(task.snapshot, snapshot);
      if (task.ranges?.length && task.snapshot.revision !== snapshot.revision) task.ranges = null;
      task.snapshot = snapshot;
      const scanner = createScanner(snapshot);
      if (!scanner) return;
      const local = sameRevision && task.edit && editHeadings(task.edit, scanner);
      const renamed = local?.renamed;
      const structure = local?.structure;
      let headers = local?.headers;
      if (sameRevision && task.shift) headers = shiftHeadings(task.shift);
      headers ??= scanner.getHeaders({ signal: task.controller.signal });
      if (headers?.then) headers = await waitWithSignal(headers, task.controller.signal);
      // The originating view may have closed while another split kept the
      // scan alive. Commit against the current owner and revision only.
      const owner = this.consumer();
      if (
        this.task !== task ||
        !owner ||
        !sameEditorSnapshot(snapshot, captureEditorSnapshot(owner))
      )
        return;
      // SOFiSTiK actions bind a concrete editor. Its scan still transfers
      // between splits, but the panel must build new action callbacks.
      snapshot.reusable = snapshot.scannerName !== "sofistik";
      const result = { snapshot, headers };
      if (renamed) result.points = task.edit.points;
      this.paint(owner, headers, renamed, task.controller.signal, structure);
      if (this.task !== task || this.buffer.getTextRevision() !== snapshot.revision) return;
      this.cache = result;
      if (scanner.trigger && !scanner.windowRows) {
        this.base = new OutlineEdit(
          result,
          this.buffer.getTextSnapshot(),
          scanner.editTrigger ?? scanner.trigger,
        );
      }
      this.task = null;
      this.publish(result, task.ranges, renamed, structure);
    } catch (error) {
      if (!task.controller.signal.aborted)
        console.warn("Could not update navigation outline", error);
    } finally {
      if (this.task === task) this.task = null;
    }
  }

  paint(editor, headers, renamed, signal, structure) {
    if (!this.markers || this.external?.ownsMarkers) return;
    if (!this.markers.markLines || !headers) return this.markers.clear(editor);
    if (renamed && this.markers.refreshTitle?.(editor, renamed, signal)) return;
    if (structure && this.markers.refreshStructure?.(editor, structure, headers, signal)) return;
    if (!this.markers.isCurrent(editor, headers)) this.markers.refresh(editor, headers);
  }

  deliver(editor, result) {
    const publication = this.publication;
    this.paint(editor, result.headers);
    if (publication === this.publication) this.publish(result);
  }

  publish(result, ranges, renamed, structure) {
    const publication = ++this.publication;
    const panel = this.panel;
    for (const map of this.maps) {
      // Reuse only scanner-owned positions. An adapter may mutate its
      // points between publications or after giving the buffer back.
      const scanned = result === this.cache;
      result.points ??= markerPositions(result.headers, scanned && map.scanned ? map.points : null);
      if (map.points === result.points) continue;
      map.points = result.points;
      map.scanned = scanned;
      map.callback(result.points);
      // A marker consumer can synchronously edit the shared document or
      // install a different adapter. Its successor owns the remaining views.
      if (publication !== this.publication) return;
    }
    if (panel && this.panel === panel && panel.result !== result) {
      panel.result = result;
      // The hint refers to the previous tree. Never keep it on a cached
      // result, which would retain every prior revision.
      panel.callback(result, ranges, renamed, structure);
    }
  }

  destroy() {
    this.destroyed = true;
    this.invalidate();
    this.subscriptions.dispose();
    this.panel = null;
    this.external = null;
    this.maps.clear();
    this.visible.clear();
  }
}

module.exports = { BufferOutline };
