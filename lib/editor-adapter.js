const { CompositeDisposable, Disposable } = require("lumine");
const { OutlineRegistry } = require("./outline-registry");
const { presentHeaders, headingEdits } = require("./editor-snapshot");

class EditorAdapter {
  constructor({ traceVisible = () => false, liveQuery, markers = null } = {}) {
    this.traceVisible = traceVisible;
    this.liveQuery = liveQuery;
    this.outlines = new OutlineRegistry(markers);
  }

  handlesItem(item) {
    return lumine.workspace.isTextEditor(item);
  }

  observeHeaders(editor, callback) {
    const observation = {};
    this.observation = observation;
    this.activeObserver?.destroy();
    this.activeObserver = null;
    const initialPublications = [];
    let initializing = true;
    const publish = (headers, options) => {
      if (initializing) initialPublications.push([headers, options]);
      else if (this.observation === observation) callback(headers, options);
    };
    const observer = new EditorHeaderObserver(editor, publish, {
      traceVisible: this.traceVisible,
      liveQuery: this.liveQuery,
      outline: this.outlines.forEditor(editor),
    });
    // Finish installing cursor ownership before a synchronous cache hit can
    // reenter activation. A nested observation then tears this one down first.
    if (this.observation === observation) this.activeObserver = observer;
    else observer.destroy();
    initializing = false;
    for (const [headers, options] of initialPublications) {
      if (this.observation !== observation || observer.destroyed) break;
      callback(headers, options);
    }
    return new Disposable(() => {
      if (this.activeObserver === observer) {
        this.activeObserver = null;
      }
      if (this.observation === observation) this.observation = null;
      observer.destroy();
    });
  }

  destroy() {
    this.destroyed = true;
    this.cancelNavigation();
    this.activeObserver?.destroy();
    this.activeObserver = null;
    this.outlines.destroy();
  }

  refreshVisible() {
    if (this.activeObserver) {
      return this.activeObserver.handleVisibleChange();
    }
    return false;
  }

  clearVisible() {
    return this.activeObserver?.clearVisibleItems() ?? false;
  }

  async navigateTo(editor, header, options = {}) {
    if (this.destroyed || !editor || editor.isDestroyed() || !header?.startPoint) return;
    const position = [header.startPoint.row, 0];
    this.cancelNavigation();
    if (options.addCursor) {
      editor.addCursorAtBufferPosition(position);
      return;
    }
    if (options.focus === false) {
      this.revealHeader(editor, position);
      return;
    }
    return this.openHeader(editor, position);
  }

  cancelNavigation() {
    const request = this.pendingNavigation;
    if (!request) return;
    this.pendingNavigation = null;
    request.controller.abort();
    request.subscriptions.dispose();
  }

  async openHeader(editor, position) {
    const workspace = lumine.workspace;
    const pane = workspace.paneForItem(editor);
    const container = pane?.getContainer();
    const window = container?.getWindow();
    if (!window || pane.isDestroyed() || window.isDestroyed()) return;

    const controller = new AbortController();
    const subscriptions = new CompositeDisposable();
    const request = { controller, subscriptions };
    const focusedWindow = workspace.getFocusedWindow();
    this.pendingNavigation = request;
    const cancel = () => {
      if (this.pendingNavigation === request) this.cancelNavigation();
    };
    const current = () =>
      this.pendingNavigation === request &&
      !editor.isDestroyed() &&
      !pane.isDestroyed() &&
      !window.isDestroyed() &&
      pane.getContainer() === container &&
      container.getWindow() === window &&
      workspace.paneForItem(editor) === pane &&
      pane.isActive() &&
      pane.getActiveItem() === editor;
    try {
      subscriptions.add(
        editor.onDidDestroy(cancel),
        editor.onDidChangeGrammar(cancel),
        editor.getBuffer().onDidChangeText(cancel),
        pane.onDidRemoveItem(({ item }) => {
          if (item === editor) cancel();
        }),
        pane.onDidChangeWindow(cancel),
        pane.onWillDestroy(cancel),
        pane.onDidChangeActiveItem((item) => {
          if (item !== editor) cancel();
        }),
        container.onDidChangeActivePane((active) => {
          if (active !== pane) cancel();
        }),
        window.onWillDestroy(cancel),
      );
      if (focusedWindow === window) subscriptions.add(window.onDidBlur(cancel));
      const opened = await workspace.open(editor, {
        pane,
        searchAllPanes: true,
        signal: controller.signal,
      });
      if (opened !== editor || !current()) return;
      this.revealHeader(editor, position);
      if (current()) lumine.views.getView(editor).focus();
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      if (this.pendingNavigation === request) this.pendingNavigation = null;
      subscriptions.dispose();
    }
  }

  revealHeader(editor, position) {
    const observer = this.activeObserver?.editor === editor ? this.activeObserver : null;
    if (observer) {
      observer.suppressCursorEmit = true;
    }
    try {
      editor.setCursorBufferPosition(position, {
        autoscroll: false,
      });
      editor.scrollToZone();
    } finally {
      if (observer) {
        observer.suppressCursorEmit = false;
        observer.updateVisibleItems.cancel();
        // Navigation updates both cursor and viewport state, including a
        // deliberate reveal when neither one's flags changed.
        observer.handleVisibleChange({ publishHeaders: true });
      }
    }
  }
}

class EditorHeaderObserver {
  constructor(editor, callback, { traceVisible, liveQuery, outline }) {
    this.editor = editor;
    this.callback = callback;
    this.traceVisible = traceVisible;
    this.editorView = lumine.views.getView(editor);
    this.outline = outline;
    this.disposables = new CompositeDisposable();
    this.headers = null;
    this.destroyed = false;
    this.lastScrollTop = undefined;
    this.scrollBoundary = null;
    this.pendingVisibilityChanges = [];
    this.updateVisibleItems = throttle(() => this.handleVisibleChange(), 50);
    this.suppressCursorEmit = false;
    this.cursorEmitPending = false;
    this.cursorEmitGeneration = 0;
    this.pendingCursorChanges = new Map();
    // Editing commands can be limited to a single active cursor. Follow
    // every cursor we subscribed to, including the ones left stationary.
    this.observedCursors = new Set();
    this.headerPaths = new WeakMap();
    this.indexedHeaders = null;

    this.subscribe();
    this.disposables.add(
      outline.observePanel(
        editor,
        (result, ranges, renamed, structure) => this.receive(result, ranges, renamed, structure),
        traceVisible,
        liveQuery,
      ),
      lumine.config.onDidChange("navigation-panel.sofistik.icons", () => {
        // The text cache can be empty during typing. Force fresh actions
        // on the next delivery even if the body edit reuses all headings.
        if (this.editorSnapshot?.scannerName === "sofistik") this.scannedHeaders = null;
        const result = outline.cache;
        if (result?.snapshot.scannerName === "sofistik") this.receive(result);
      }),
    );
  }

  get isUpdating() {
    return Boolean(this.outline.task);
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cursorEmitPending = false;
    this.scannedHeaders = null;
    this.cursorEmitGeneration++;
    this.pendingCursorChanges.clear();
    this.headerPaths = new WeakMap();
    this.indexedHeaders = null;
    this.updateVisibleItems.cancel();
    this.disposables.dispose();
    this.previewCursors = null;
    this.displacedCursors = null;
    this.disposeCursorState();
  }

  subscribe() {
    this.disposables.add(
      this.editor.observeCursors((cursor) => {
        this.observedCursors.add(cursor);
        cursor.navigationItems = [];
        if (this.headers) {
          this.findCursorItems(cursor, cursor.getBufferPosition().row);
          this.scheduleCursorEmit();
        }
        cursor.navigationDisposeODCP = cursor.onDidChangeBufferPosition((event) => {
          if (event.textChanged || event.oldBufferPosition.row === event.newBufferPosition.row) {
            return;
          }
          this.clearCursorItems(cursor);
          // An earlier cursor listener can move the cursor again reentrantly.
          // Read its live row so the resumed outer event cannot restore stale
          // navigation state from its snapshot.
          this.findCursorItems(cursor, cursor.getBufferPosition().row);
          if (this.suppressCursorEmit || this.headers === null) {
            return;
          }
          this.scheduleCursorEmit();
        });
        cursor.navigationDisposeODD = cursor.onDidDestroy(() => {
          this.observedCursors.delete(cursor);
          this.displacedCursors?.delete(cursor);
          this.clearCursorItems(cursor);
          cursor.navigationDisposeODCP.dispose();
          cursor.navigationDisposeODD.dispose();
          if (this.headers === null) {
            return;
          }
          this.scheduleCursorEmit();
        });
      }),
    );
    const onViewportChange = () => {
      if (this.traceVisible()) this.updateVisibleItems();
    };
    this.disposables.add(
      this.editor.onDidChangeSelectionPreview(() => {
        if (this.destroyed || !this.headers) return;
        this.updatePreview();
        this.scheduleCursorEmit();
      }),
      this.editorView.onDidChangeScrollTop(onViewportChange),
      this.editorView.onDidChangeScrollGeometry(onViewportChange),
    );
    this.disposables.add(this.editor.onDidDestroy(() => this.destroy()));
  }

  reconcile(headers, snapshot, ranges, renamed) {
    const previous = this.editorSnapshot;
    if (
      !this.headers ||
      !headers ||
      !previous ||
      previous.revision === snapshot.revision ||
      previous.buffer !== snapshot.buffer ||
      previous.grammar !== snapshot.grammar ||
      previous.config !== snapshot.config
    )
      return null;
    // BufferOutline already proved that none of the scanner inputs changed.
    if (headers === this.scannedHeaders) return [];
    // The local parser proved this is the only heading at that row and
    // its hierarchy is unchanged. Check that we saw the same base scan:
    // a marker listener may have interrupted an earlier delivery.
    if (renamed && renamed.previous === this.scannedHeaders && this.sections) {
      const raw = renamed.heading;
      const item = headerAtOrBefore(this.sections, raw.startPoint.row);
      if (item?.startPoint.row !== raw.startPoint.row) return null;
      const changed = item.text !== raw.text;
      if (!changed && item.endPoint.column === raw.endPoint.column) return [];
      item.text = raw.text;
      item.endPoint = { ...raw.endPoint };
      return [{ item, path: this.headerPaths.get(item), moved: false, renamed: changed }];
    }
    // SOFiSTiK actions capture the full directive, including hidden fields.
    if (!ranges || !snapshot.reusable || !this.sections) return null;
    const edits = headingEdits(this.headers, headers);
    if (!edits) return null;
    let rowsChanged = false;
    for (const change of edits) {
      const { item, raw, moved } = change;
      change.path = this.headerPaths.get(item);
      rowsChanged ||= moved || raw.lastRow !== item.lastRow;
      item.text = raw.text;
      if (moved) item.startPoint = { ...raw.startPoint };
      item.endPoint = { ...raw.endPoint };
      item.lastRow = raw.lastRow;
    }
    if (rowsChanged) {
      this.visibleRows = this.visibleSections = null;
      this.sectionStarts = [];
      for (const section of this.sections) {
        const row = section.startPoint.row;
        if (row !== this.sectionStarts.at(-1)) this.sectionStarts.push(row);
      }
    }
    return edits;
  }

  receive({ headers, snapshot }, ranges, renamed, structure) {
    if (this.destroyed) return;
    // A structural publication needs fresh paths and cursor ancestry. Only
    // carry the row correspondence if this observer saw the base scan.
    const reuse = structure && snapshot.reusable && structure.previous === this.scannedHeaders;
    const edits = structure ? null : this.reconcile(headers, snapshot, ranges, renamed);
    if (edits) {
      // Reusing the nodes also retains preview contributions. Remove them
      // before counting the live selection against the new boundaries.
      for (const cursor of this.previewCursors ?? []) this.clearCursorItems(cursor, cursor.count);
    } else {
      this.headers = headers ? presentHeaders(headers, this.editor) : null;
      this.scrollBoundary = null;
    }
    this.scannedHeaders = headers;
    this.editorSnapshot = snapshot;
    this.ensureHeaderPaths();
    for (const cursor of this.observedCursors) {
      this.clearCursorItems(cursor);
      this.findCursorItems(cursor, cursor.getBufferPosition().row);
    }
    this.previewCursors = null;
    this.displacedCursors = null;
    this.updatePreview();
    const viewport = this.visibleBufferRows();
    this.markVisibleItems(viewport);
    this.lastScrollTop = viewport ? this.editorView.getScrollTop() : undefined;
    const instant =
      !ranges ||
      (viewport &&
        ranges.some((range) => range.start.row <= viewport[1] && range.end.row >= viewport[0]));
    const props = { instant: instant ? true : null };
    if (reuse) {
      const { first, last, delta, retained } = structure;
      const rows = new Map();
      for (const [before, after] of retained) rows.set(before.startPoint.row, after.startPoint.row);
      props.structure = { first, last, delta, rows };
    }
    if (edits) {
      props.editorSnapshot = snapshot;
      props.headerEdits = edits;
      props.stateChanges = this.pendingVisibilityChanges;
    }
    this.emit(props);
  }

  emit(props = {}) {
    if (this.destroyed) {
      return;
    }
    // An immediate publish supersedes a cursor publish queued earlier in this
    // turn. Its microtask sees the cleared flag and becomes a no-op.
    this.cursorEmitPending = false;
    this.cursorEmitGeneration = (this.cursorEmitGeneration ?? 0) + 1;
    if (props.stateChanges || props.visibilityChanges) {
      const cursorChanges = this.takeCursorChanges();
      if (props.stateChanges || cursorChanges.length) {
        const { visibilityChanges, ...options } = props;
        props = {
          ...options,
          stateChanges: mergeStateChanges(
            cursorChanges,
            options.stateChanges || visibilityChanges || [],
          ),
        };
      }
    } else {
      this.pendingCursorChanges?.clear();
      if (this.editorSnapshot) props = { ...props, editorSnapshot: this.editorSnapshot };
    }
    this.callback(props.stateChanges || props.visibilityChanges ? null : this.headers, {
      ...props,
      scrollBoundary: this.traceVisible() ? this.scrollBoundary : null,
    });
  }

  scheduleCursorEmit() {
    if (this.cursorEmitPending || this.destroyed) return;
    this.cursorEmitPending = true;
    const generation = (this.cursorEmitGeneration = (this.cursorEmitGeneration ?? 0) + 1);
    queueMicrotask(() => {
      if (!this.cursorEmitPending || this.cursorEmitGeneration !== generation) return;
      this.cursorEmitPending = false;
      if (this.destroyed || this.suppressCursorEmit || this.headers === null) return;
      const stateChanges = this.takeCursorChanges();
      if (stateChanges.length) this.emit({ stateChanges });
    });
  }

  ensureHeaderPaths() {
    if (this.indexedHeaders === this.headers && this.headerPaths) return;
    this.indexedHeaders = this.headers;
    this.headerPaths = new WeakMap();
    this.orderedGroups = new WeakSet();
    this.visibleRows = null;
    this.visibleSections = null;
    this.sections = [];
    this.pendingCursorChanges = new Map();
    const boundaries = [];
    const indexItems = (items, parentPath) => {
      if (!items?.length) return;
      let previousRow = -1;
      let ordered = true;
      for (let index = 0; index < items.length; index++) {
        const item = items[index];
        const row = item.startPoint?.row;
        // The built-in scanners close a section at the next heading, even
        // for nested headings. Keep a flat source index only when both
        // endpoints are ordered. Custom overlapping trees retain the walk.
        if (this.sections) {
          const previous = this.sections.at(-1);
          if (
            !Number.isFinite(row) ||
            !Number.isFinite(item.lastRow) ||
            item.lastRow < row - 1 ||
            (previous && (row < boundaries.at(-1) || item.lastRow < previous.lastRow))
          )
            this.sections = null;
          else this.sections.push(item);
        }
        if (Number.isFinite(row) && row !== boundaries.at(-1)) boundaries.push(row);
        if (!(row >= previousRow)) ordered = false;
        previousRow = row;
        const path = [...parentPath, index];
        this.headerPaths.set(item, path);
        indexItems(item.children, path);
      }
      if (ordered) this.orderedGroups.add(items);
    };
    indexItems(this.headers, []);
    this.sectionStarts = this.sections
      ? boundaries
      : [...new Set(boundaries)].sort((a, b) => a - b);
  }

  trackCursorState(item) {
    this.ensureHeaderPaths();
    if (!this.headerPaths.has(item) || this.pendingCursorChanges.has(item)) return;
    this.pendingCursorChanges.set(item, {
      currentCount: item.currentCount,
      stackCount: item.stackCount,
    });
  }

  takeCursorChanges() {
    this.ensureHeaderPaths();
    const changes = [];
    for (const [item, previous] of this.pendingCursorChanges) {
      if (item.currentCount !== previous.currentCount || item.stackCount !== previous.stackCount) {
        changes.push({
          path: this.headerPaths.get(item),
          currentCount: item.currentCount,
          stackCount: item.stackCount,
        });
      }
    }
    this.pendingCursorChanges.clear();
    return changes;
  }

  // A run has one header path until it crosses a section boundary. Count
  // all its cursors at once, including the contribution to each ancestor.
  updatePreview() {
    const rows = this.editor.getSelectionPreviewRows()?.bufferRows;
    for (const cursor of this.previewCursors ?? []) this.clearCursorItems(cursor, cursor.count);
    if (!rows) {
      this.previewCursors = null;
      // Publication may have moved or removed some of the original cursors.
      for (const cursor of this.displacedCursors ?? []) {
        if (!cursor.navigationItems.length)
          this.findCursorItems(cursor, cursor.getBufferPosition().row);
      }
      this.displacedCursors = null;
      return;
    }
    if (!this.previewCursors) {
      this.displacedCursors = new Set(this.observedCursors);
      for (const cursor of this.displacedCursors) this.clearCursorItems(cursor);
    }
    this.previewCursors = [];
    for (const { first, last } of rows) {
      let row = first;
      let boundary = firstSectionAfter(this.sectionStarts, row);
      while (row <= last) {
        const next = Math.min(last + 1, this.sectionStarts[boundary++] ?? Infinity);
        const cursor = { navigationItems: [], count: next - row };
        this.lookupState(cursor.navigationItems, row, this.headers, cursor.count);
        this.previewCursors.push(cursor);
        row = next;
      }
    }
  }

  clearCursorItems(cursor, count = 1) {
    if (!cursor.navigationItems) {
      cursor.navigationItems = [];
    }
    if (cursor.navigationItems.length > 0) {
      this.trackCursorState(cursor.navigationItems[0]);
      cursor.navigationItems[0].currentCount -= count;
      for (let item of cursor.navigationItems) {
        this.trackCursorState(item);
        item.stackCount -= count;
      }
    }
    cursor.navigationItems = [];
  }

  findCursorItems(cursor, cursorRow) {
    if (this.headers === null) {
      return;
    }
    this.lookupState(cursor.navigationItems, cursorRow, this.headers);
  }

  lookupState(navigationItems, cursorRow, headers, count = 1) {
    if (!headers.length) return;
    const item = this.orderedGroups?.has(headers)
      ? headerAtOrBefore(headers, cursorRow)
      : headers.findLast((header) => header.startPoint?.row <= cursorRow);
    if (!item) return;
    this.lookupState(navigationItems, cursorRow, item.children, count);
    this.trackCursorState(item);
    if (navigationItems.length === 0) item.currentCount += count;
    item.stackCount += count;
    navigationItems.push(item);
  }

  handleVisibleChange({ publishHeaders = false } = {}) {
    if (this.destroyed) return false;
    // This method is also called directly after navigation and when the panel
    // opens. Keep the visibility gate here rather than only in the scroll
    // subscription so a hidden panel never pays for viewport translation.
    if (!this.traceVisible() || !this.headers) {
      if (publishHeaders) this.emit({ stateChanges: [] });
      return publishHeaders;
    }
    const scrollTop = this.editorView.getScrollTop();
    let direction = 0;
    if (this.lastScrollTop !== undefined) {
      direction = scrollTop - this.lastScrollTop;
    }
    this.lastScrollTop = scrollTop;
    const changed = this.markVisibleItems();
    // The viewport can move throughout the preamble without changing a single
    // header flag. Keep following its boundary after a manual panel scroll too.
    if (!changed && this.scrollBoundary !== "start" && !publishHeaders) return false;
    const props = { scrollDirection: direction };
    if (publishHeaders) props.stateChanges = this.pendingVisibilityChanges;
    else props.visibilityChanges = this.pendingVisibilityChanges;
    this.emit(props);
    return true;
  }

  visibleBufferRows() {
    if (!this.traceVisible() || !this.headers) return null;
    try {
      const rows = getVisibleBufferRowRange(this.editor);
      return rows.every(Number.isFinite) ? rows : null;
    } catch {
      return null;
    }
  }

  markVisibleItems(viewport = this.visibleBufferRows()) {
    this.pendingVisibilityChanges = [];
    if (!viewport) return false;
    this.ensureHeaderPaths();
    const [firstBufferRow, lastBufferRow] = viewport;
    if (this.visibleRows?.[0] === firstBufferRow && this.visibleRows[1] === lastBufferRow)
      return false;
    this.visibleRows = [firstBufferRow, lastBufferRow];
    const boundary = lastBufferRow < this.headers[0]?.startPoint?.row ? "start" : null;
    const boundaryChanged = this.scrollBoundary !== boundary;
    this.scrollBoundary = boundary;
    const previous = this.visibleSections;
    if (this.sections) {
      const start = firstSectionAfter(
        this.sections,
        firstBufferRow - 1,
        (header) => header.lastRow,
      );
      const end = firstSectionAfter(
        this.sections,
        lastBufferRow,
        (header) => header.startPoint.row,
      );
      this.visibleSections = { start, end };
    }
    if (previous) {
      const { start, end } = this.visibleSections;
      // Emit the two changed edges in source order. A jump across the file
      // touches neither the gap between the windows nor their common rows.
      if (start < previous.start)
        this.setSectionVisibility(start, Math.min(end, previous.start), 1);
      else this.setSectionVisibility(previous.start, Math.min(previous.end, start), 0);
      if (end > previous.end) this.setSectionVisibility(Math.max(start, previous.end), end, 1);
      else this.setSectionVisibility(Math.max(previous.start, end), previous.end, 0);
    } else {
      setVisibleItems(
        this.headers,
        firstBufferRow,
        lastBufferRow,
        this.headerPaths,
        this.pendingVisibilityChanges,
      );
    }
    return this.pendingVisibilityChanges.length > 0 || boundaryChanged;
  }

  setSectionVisibility(start, end, visibility) {
    for (let index = start; index < end; index++) {
      const header = this.sections[index];
      header.visibility = visibility;
      this.pendingVisibilityChanges.push({ path: this.headerPaths.get(header), visibility });
    }
  }

  clearVisibleItems() {
    this.scrollBoundary = null;
    this.visibleRows = null;
    this.visibleSections = null;
    this.pendingVisibilityChanges = [];
    return clearVisibleItems(this.headers);
  }

  disposeCursorState() {
    for (const cursor of this.observedCursors) {
      if (cursor.navigationDisposeODCP) {
        cursor.navigationDisposeODCP.dispose();
      }
      if (cursor.navigationDisposeODD) {
        cursor.navigationDisposeODD.dispose();
      }
      delete cursor.navigationItems;
    }
    this.observedCursors.clear();
  }
}

function mergeStateChanges(...groups) {
  const changes = new Map();
  for (const group of groups) {
    for (const change of group) {
      const key = change.path.join(",");
      changes.set(key, { ...changes.get(key), ...change });
    }
  }
  return [...changes.values()];
}

function getVisibleBufferRowRange(editor) {
  const [firstScreenRow, lastScreenRow] = editor.getVisibleRowRange();
  const firstBufferRow = editor.bufferPositionForScreenPosition([firstScreenRow, 0]).row;
  // Infinity includes the continuation of a soft-wrapped final row and the
  // far edge of a fold placeholder without converting every header.
  const lastBufferRow = editor.bufferPositionForScreenPosition([lastScreenRow, Infinity]).row;
  return [firstBufferRow, lastBufferRow];
}

// Scanner output is ordered by source row. Find the last heading on an
// equal row too, matching the reverse walk used for unordered adapter data.
function headerAtOrBefore(headers, row) {
  return headers[firstSectionAfter(headers, row, (header) => header.startPoint.row) - 1];
}

function firstSectionAfter(headers, row, getRow = (value) => value) {
  let low = 0;
  let high = headers.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (getRow(headers[middle]) <= row) low = middle + 1;
    else high = middle;
  }
  return low;
}

function setVisibleItems(headers, firstBufferRow, lastBufferRow, paths, changes) {
  for (const header of headers) {
    if (header.startPoint) {
      const visible =
        header.startPoint.row <= lastBufferRow && header.lastRow >= firstBufferRow ? 1 : 0;
      if (header.visibility !== visible) {
        header.visibility = visible;
        changes.push({ path: paths.get(header), visibility: visible });
      }
    }
    if (header.children?.length)
      setVisibleItems(header.children, firstBufferRow, lastBufferRow, paths, changes);
  }
}

function clearVisibleItems(headers) {
  if (!headers) return false;
  let changed = false;
  for (const header of headers) {
    if (header.visibility !== 0) {
      header.visibility = 0;
      changed = true;
    }
    if (clearVisibleItems(header.children)) changed = true;
  }
  return changed;
}

function throttle(func, timeout) {
  let timer = null;
  const wrapped = function (...args) {
    if (timer) {
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      func.apply(this, args);
    }, timeout);
  };
  wrapped.cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
  return wrapped;
}

module.exports = {
  EditorAdapter,
  EditorHeaderObserver,
};
