const { CompositeDisposable, Disposable } = require("lumine");
const { categoryIsVisible } = require("./categories");

let runtime;
let NavigationTree;

function ensureRuntime() {
  if (runtime) return runtime;

  runtime = {
    EditorFolds: require("./editor-folds"),
    markerLayer: require("./marker-layer"),
  };
  return runtime;
}

function ensureNavigationTree(main) {
  if (main.navigationTree) return main.navigationTree;
  if (!NavigationTree) {
    require("@lumine-code/etch").setScheduler(lumine.views);
    // Older runtimes can retain the extensionless lookup of the previous JSX view.
    ({ NavigationTree } = require("./navi-tree.js"));
  }
  const tree = new NavigationTree({
    headers: main.headers,
    initializing: main.adapterManager?.observation?.initializing === true,
  });
  main.navigationTree = tree;
  const resetVisibleHeaders = () => {
    main.currentHeaderIndex = -1;
    main.navigationOrder = null;
    main.navigationList.markDirty();
  };
  tree.onCategoriesChange = resetVisibleHeaders;
  tree.observeDockVisibility(() => main.builtinEditorAdapter.refreshVisible());
  tree.onDidDestroy(() => {
    tree.onCategoriesChange = null;
    if (main.navigationTree !== tree) return;
    main.navigationTree = null;
    if (main.headers) resetVisibleHeaders();
  });
  // The constructor already mounted this snapshot. Dock activation reveals
  // it after attachment. A standalone tree also needs an initial read, but
  // neither case should filter and patch the entire outline a second time.
  tree.instant = true;
  tree.scrollBoundary = main.scrollBoundary;
  const revision = tree.sourceRevision;
  lumine.views.readDocument(() => {
    if (!tree.destroyed && !tree.dockVisible && revision === tree.sourceRevision)
      tree.scrollToCurrent();
  });
  if (tree.initializing && main.adapterManager.observation.revision)
    main.adapterManager.trackInitialization(lumine.views.getNextUpdatePromise());
  return tree;
}

function applyVisibilityChanges(headers, changes) {
  const affectedItems = [];
  const seen = new Set();
  for (const change of changes) {
    let siblings = headers;
    let item = null;
    for (const index of change.path) {
      item = siblings?.[index];
      if (!item) break;
      if (!seen.has(item)) {
        seen.add(item);
        affectedItems.push(item);
      }
      siblings = item.children;
    }
    if (item) item.visibility = change.visibility;
  }
  return affectedItems;
}

function applyStateChanges(headers, changes) {
  const affectedItems = [];
  const seen = new Set();
  for (const change of changes) {
    let siblings = headers;
    let item = null;
    for (const index of change.path) {
      item = siblings?.[index];
      if (!item) break;
      if (!seen.has(item)) {
        seen.add(item);
        affectedItems.push(item);
      }
      siblings = item.children;
    }
    if (!item) continue;
    for (const field of ["currentCount", "stackCount", "visibility"]) {
      if (Object.hasOwn(change, field)) item[field] = change[field];
    }
  }
  return affectedItems;
}

function applyHeaderEdits(headers, edits) {
  const captions = [];
  let renamed = false;
  for (const change of edits) {
    let group = headers;
    let header;
    for (const index of change.path) {
      header = group[index];
      group = header.children;
    }
    const { item } = change;
    header.startPoint = item.startPoint;
    header.endPoint = item.endPoint;
    header.lastRow = item.lastRow;
    header.text = item.text;
    if (change.renamed || change.moved) captions.push(header);
    renamed ||= change.renamed;
  }
  return { captions, renamed };
}

function collectEditorStateChanges(headers, rawHeaders, path = [], changes = []) {
  if (!Array.isArray(rawHeaders) || headers.length !== rawHeaders.length) return null;
  for (let index = 0; index < headers.length; index++) {
    const header = headers[index];
    const raw = rawHeaders[index];
    if (!raw) return null;
    const { currentCount = 0, stackCount = 0, visibility = 0 } = raw;
    if (
      header.currentCount !== currentCount ||
      header.stackCount !== stackCount ||
      header.visibility !== visibility
    ) {
      changes.push({ path: [...path, index], currentCount, stackCount, visibility });
    }
    if (header.children.length || raw.children?.length) {
      path.push(index);
      if (collectEditorStateChanges(header.children, raw.children, path, changes) === null)
        return null;
      path.pop();
    }
  }
  return changes;
}

function ensurePanelObjects(main) {
  if (main._objectsReady) return;
  const AdapterManager = require("./adapter-manager").AdapterManager;
  const EditorAdapter = require("./editor-adapter").EditorAdapter;
  const NavigationList = require("./navi-list").NavigationList;
  const EditorMarkers = require("./editor-markers").EditorMarkers;

  main.onDidUpdateCallbacks = new Set();
  main.navigationList = new NavigationList({
    getItems: (project) => main.getVisibleHeaderListItems(project),
    hasHeaders: () => Boolean(main.headers),
    didConfirmSelection: (item) => main.navigateToHeader(item),
    didScrollSelection: (item) => main.navigateToHeader(item, { focus: false }),
  });
  main.adapterManager = new AdapterManager();
  for (const adapter of main.navigationAdapters || []) main.adapterManager.consume(adapter);
  main.markers = new EditorMarkers();
  main.builtinEditorAdapter = new EditorAdapter({
    traceVisible: () => main.traceVisible && main.navigationTree?.dockVisible === true,
    liveQuery: () => {
      const tree = main.navigationTree;
      return tree?.dockVisible && tree.canPatchRows ? tree.searchQuery : null;
    },
    markers: main.markers,
  });
  main.outlines = main.builtinEditorAdapter.outlines;
  main._objectsReady = true;
}

// Markers, header consumers and navigation commands need the document model
// even when the user has never opened the outline.
function ensurePanelRuntime(main) {
  if (main._runtimeReady) return ensureRuntime();

  ensurePanelObjects(main);

  const { markerLayer } = ensureRuntime();
  main.editor = null;
  main.editorSnapshot = null;
  main.scrollBoundary = null;
  main.currentHeaderIndex = -1;
  main._runtimeReady = true;
  markerLayer.activate(main.outlines);
  main.outlines.observeWorkspace();
  let grammarSubscription;

  main.disposables.add(
    lumine.config.observe("navigation-panel.panel.traceVisible", (value) => {
      main.traceVisible = value;
      if (!value) {
        main.builtinEditorAdapter.clearVisible();
        if (main.adapterManager.active === main.builtinEditorAdapter) {
          main.scrollBoundary = null;
        }
        main.setVisibleItemByPredicate(main.headers, () => false);
        main.navigationTree?.update(main.headers, { scrollBoundary: main.scrollBoundary });
      } else {
        main.builtinEditorAdapter.refreshVisible();
      }
    }),
    lumine.workspace.getCenter().observeActivePaneItem((item) => {
      grammarSubscription?.dispose();
      grammarSubscription = null;
      if (lumine.workspace.isTextEditor(item)) {
        // A grammar-specific external adapter may become available (or stop
        // matching) without the pane item changing.
        grammarSubscription = item.onDidChangeGrammar(() => {
          if (main.editor === item) main.subscribeToItem(item);
        });
      }
      if (main.editor !== item) main.subscribeToItem(item);
    }),
    new Disposable(() => grammarSubscription?.dispose()),
  );

  return ensureRuntime();
}

module.exports = {
  provideBackgroundTips() {
    return {
      packageName: "navigation-panel",
      tips: [
        "You can jump between the sections of the current document with {{ 'navigation-panel:toggle-focus' | keystroke }}",
      ],
    };
  },

  initialize() {
    // Deserializers run after initialize(), but may run before activate(). Keep
    // the singleton slot and the data its constructor reads available for that
    // startup path; activate() must then wire the same restored tree.
    this.disposables ||= new CompositeDisposable();
    this._runtimeReady = false;
    this.editor = null;
    this.currentHeaderIndex = -1;
    this.navigationTree = null;
    this.headers = null;
    this.editorSnapshot = null;
    this.scrollBoundary = null;
  },

  activate() {
    this.disposables ||= new CompositeDisposable();
    this.navigationAdapters = new Set();
    const foldSection = (level) => {
      const { EditorFolds } = ensureRuntime();
      ensurePanelRuntime(this);
      return EditorFolds.foldSectionAt(this.editor, this.headers, level);
    };
    const foldAsTable = (className) => {
      const { EditorFolds } = ensureRuntime();
      ensurePanelRuntime(this);
      return EditorFolds.foldAsTable(this.editor, this.headers, className);
    };

    this.disposables.add(
      lumine.commands.add("lumine-workspace", {
        "navigation-panel:open": {
          description: "Show the panel for the active editor.",
          didDispatch: () => this.open(),
        },
        "navigation-panel:open-and-split-down": {
          description: "Show the panel in a pane split below the editor.",
          didDispatch: () => this.open({ split: "down" }),
        },
        "navigation-panel:hide": () => this.hide(),
        "navigation-panel:toggle": () => this.toggle(),
        "navigation-panel:toggle-focus": () => this.toggleFocus(),
        "navigation-panel:list": {
          description: "Jump to a header through a filterable list.",
          didDispatch: () => this.list(),
        },
        "navigation-panel:next-header": {
          description: "Move the cursor to the next header in the file.",
          isAvailable: () => this.canUseHeaders(),
          didDispatch: () => this.navigateHeader(1),
        },
        "navigation-panel:previous-header": {
          description: "Move the cursor to the previous header in the file.",
          isAvailable: () => this.canUseHeaders(),
          didDispatch: () => this.navigateHeader(-1),
        },
        "navigation-panel:fold-toggle": {
          description: "Fold or unfold the section holding the cursor.",
          isAvailable: () => this.canUseHeaders({ folding: true, allowEmpty: true }),
          didDispatch: () => {
            ensurePanelRuntime(this);
            return ensureRuntime().EditorFolds.toggleSection(this.editor, this.headers);
          },
        },
        "navigation-panel:fold-section": {
          description: "Fold the section holding the cursor.",
          isAvailable: () => this.canUseHeaders({ folding: true, allowEmpty: false }),
          didDispatch: () => foldSection(),
        },
        // Written out rather than generated over 1..9: a loop would keep the
        // nine parallel by construction, but it would also put every one of
        // them past what the command check can read.
        "navigation-panel:fold-section-at-1": {
          description: "Fold the section holding the cursor at heading level 1.",
          isAvailable: () => this.canUseHeaders({ folding: true, allowEmpty: false }),
          didDispatch: () => foldSection(1),
        },
        "navigation-panel:fold-section-at-2": {
          description: "Fold the section holding the cursor at heading level 2.",
          isAvailable: () => this.canUseHeaders({ folding: true, allowEmpty: false }),
          didDispatch: () => foldSection(2),
        },
        "navigation-panel:fold-section-at-3": {
          description: "Fold the section holding the cursor at heading level 3.",
          isAvailable: () => this.canUseHeaders({ folding: true, allowEmpty: false }),
          didDispatch: () => foldSection(3),
        },
        "navigation-panel:fold-section-at-4": {
          description: "Fold the section holding the cursor at heading level 4.",
          isAvailable: () => this.canUseHeaders({ folding: true, allowEmpty: false }),
          didDispatch: () => foldSection(4),
        },
        "navigation-panel:fold-section-at-5": {
          description: "Fold the section holding the cursor at heading level 5.",
          isAvailable: () => this.canUseHeaders({ folding: true, allowEmpty: false }),
          didDispatch: () => foldSection(5),
        },
        "navigation-panel:fold-section-at-6": {
          description: "Fold the section holding the cursor at heading level 6.",
          isAvailable: () => this.canUseHeaders({ folding: true, allowEmpty: false }),
          didDispatch: () => foldSection(6),
        },
        "navigation-panel:fold-section-at-7": {
          description: "Fold the section holding the cursor at heading level 7.",
          isAvailable: () => this.canUseHeaders({ folding: true, allowEmpty: false }),
          didDispatch: () => foldSection(7),
        },
        "navigation-panel:fold-section-at-8": {
          description: "Fold the section holding the cursor at heading level 8.",
          isAvailable: () => this.canUseHeaders({ folding: true, allowEmpty: false }),
          didDispatch: () => foldSection(8),
        },
        "navigation-panel:fold-section-at-9": {
          description: "Fold the section holding the cursor at heading level 9.",
          isAvailable: () => this.canUseHeaders({ folding: true, allowEmpty: false }),
          didDispatch: () => foldSection(9),
        },
        "navigation-panel:fold-as-table": {
          description: "Fold everything so the file reads as a list of its headings.",
          isAvailable: () => this.canUseHeaders({ folding: true, allowEmpty: true }),
          didDispatch: () => foldAsTable(),
        },
        "navigation-panel:fold-all-infos": {
          description: "Fold sections marked as information.",
          isAvailable: () => this.canUseHeaders({ folding: true, allowEmpty: true }),
          didDispatch: () => foldAsTable("info"),
        },
        "navigation-panel:fold-all-successes": {
          description: "Fold sections marked as successes.",
          isAvailable: () => this.canUseHeaders({ folding: true, allowEmpty: true }),
          didDispatch: () => foldAsTable("success"),
        },
        "navigation-panel:fold-all-warnings": {
          description: "Fold sections marked as warnings.",
          isAvailable: () => this.canUseHeaders({ folding: true, allowEmpty: true }),
          didDispatch: () => foldAsTable("warning"),
        },
        "navigation-panel:fold-all-errors": {
          description: "Fold sections marked as errors.",
          isAvailable: () => this.canUseHeaders({ folding: true, allowEmpty: true }),
          didDispatch: () => foldAsTable("error"),
        },
        "navigation-panel:unfold": {
          description: "Unfold the section holding the cursor.",
          isAvailable: () => this.canUseHeaders({ folding: true, allowEmpty: true }),
          didDispatch: () => {
            ensurePanelRuntime(this);
            return ensureRuntime().EditorFolds.unfold(this.editor, this.headers);
          },
        },
        "navigation-panel:unfold-all": {
          description: "Unfold every section in the file.",
          isAvailable: () => this.canUseHeaders({ folding: true, allowEmpty: true }),
          didDispatch: () => {
            ensurePanelRuntime(this);
            return ensureRuntime().EditorFolds.unfoldAll(this.editor, this.headers);
          },
        },
        "navigation-panel:markers-toggle": {
          description: "Show or hide the header markers in every open editor.",
          didDispatch: () => {
            ensurePanelRuntime(this);
            return this.outlines.toggleMarkers();
          },
        },
      }),
    );

    // Keep the model available to consumers after activation.
    queueMicrotask(() => {
      if (!this.disposables) return;
      ensurePanelObjects(this);
    });

    // Only an open or a saved pane needs the outline view and its search editor.
    // ensureNavigationTree picks up the latest headers and any pending scan.
    if (lumine.hooks?.on) {
      this.disposables.add(
        lumine.hooks.on("core:text-editor-used", () => {
          ensurePanelRuntime(this);
        }),
      );
    }
  },

  deactivate() {
    if (!this.disposables) {
      this.navigationTree?.destroy();
      this.navigationTree = null;
      return;
    }
    if (this._runtimeReady) {
      const { markerLayer } = ensureRuntime();
      markerLayer.deactivate();
      this.unsubscribe();
    }
    this.builtinEditorAdapter?.destroy();
    this.navigationList?.destroy();
    this.navigationTree?.destroy();
    this.navigationTree = null;
    this._runtimeReady = false;
    this._objectsReady = false;
    this.navigationAdapters?.clear();
    this.disposables.dispose();
    this.disposables = null;
  },

  getNavigationTree() {
    ensurePanelRuntime(this);
    return ensureNavigationTree(this);
  },

  deserializeNavigationTree() {
    return this.getNavigationTree();
  },

  canUseHeaders({ allowEmpty = false, folding = false } = {}) {
    const editor = this._runtimeReady
      ? this.editor
      : lumine.workspace.getCenter().getActivePaneItem();
    if (!editor || (folding && typeof editor.foldSelectedLines !== "function")) return false;
    return Boolean(!this._runtimeReady || (allowEmpty ? this.headers : this.headers?.length));
  },

  unsubscribe() {
    this.adapterManager.unsubscribe();
    this.adapterMarkers?.dispose();
    this.adapterMarkers = null;
    this.navigationTree?.resetSource();
    this.editor = null;
    this.headers = null;
    this.editorSnapshot = null;
    this.scrollBoundary = null;
    lumine.commands.invalidateAvailability();
    this.currentHeaderIndex = -1;
    this.navigationOrder = null;
    this.navigationTree?.resetSelectedHeader();
  },

  consumeNavigationAdapter(adapter) {
    const adapters = this.navigationAdapters;
    adapters.add(adapter);
    // The tree/list bootstrap may have created the manager while the scanner
    // runtime is still asleep. Keep its registry current in that interval too.
    if (this._objectsReady) this.adapterManager.consume(adapter);
    const lease = new Disposable(() => {
      if (this.navigationAdapters !== adapters || !adapters.delete(adapter)) return;
      if (this._objectsReady) this.adapterManager.registry.delete(adapter);
      if (!this._runtimeReady) return;
      if (this.adapterManager.active === adapter) this.subscribeToItem(this.editor);
    });
    // Service consumers are wired while the initial package batch is still on
    // the activation stack. Keep that bootstrap cheap: the adapter registry is
    // enough to publish the service, and the first-use hook below will build
    // the scanner/marker runtime after the batch has completed. If the panel
    // is already live, consume and subscribe immediately as before.
    if (this._runtimeReady) {
      const item = lumine.workspace.getCenter().getActivePaneItem();
      if (item && adapter.handlesItem?.(item)) this.subscribeToItem(item);
      return lease;
    }
    const main = this;
    queueMicrotask(() => {
      if (!main.navigationAdapters?.has(adapter)) return;
      if (!main._runtimeReady) ensurePanelRuntime(main);
      if (!main.navigationAdapters.has(adapter)) return;
      const item = lumine.workspace.getCenter().getActivePaneItem();
      if (item && adapter.handlesItem?.(item)) main.subscribeToItem(item);
    });
    return lease;
  },

  subscribeToItem(item) {
    const adapter = item && this.adapterManager.getForItem(item);
    if (adapter) this.adapterSubscribe(adapter, item);
    else if (lumine.workspace.isTextEditor(item))
      this.adapterSubscribe(this.builtinEditorAdapter, item);
    else {
      const hadSource = this.editor != null;
      this.unsubscribe();
      this.navigationList.markDirty();
      this.navigationTree?.update(null, { instant: true });
      if (hadSource) {
        for (const callback of this.onDidUpdateCallbacks) callback(this.editor, this.headers);
      }
    }
  },

  adapterSubscribe(adapter, item) {
    if (
      this.editor === item &&
      this.adapterManager.active === adapter &&
      this.adapterManager.observation
    )
      return;
    // Copies of the same buffer can retain the tree and its navigation
    // bindings when the registry returns the very same structural snapshot.
    let previous =
      adapter === this.builtinEditorAdapter &&
      this.adapterManager.active === adapter &&
      this.editorSnapshot?.reusable === true &&
      this.editorSnapshot.buffer === item.getBuffer() &&
      this.outlines.forEditor(item).cache?.snapshot === this.editorSnapshot &&
      Array.isArray(this.headers)
        ? {
            headers: this.headers,
            snapshot: this.editorSnapshot,
            sourceRevision: this.navigationTree?.sourceRevision,
          }
        : null;
    this.unsubscribe();
    this.editor = item;
    const pendingHeaders = previous ? null : [];
    this.headers = previous?.headers ?? pendingHeaders;
    lumine.commands.invalidateAvailability();
    if (adapter !== this.builtinEditorAdapter && lumine.workspace.isTextEditor(item)) {
      this.adapterMarkers = this.outlines.forEditor(item).useAdapter(item, adapter);
    }
    this.adapterManager.subscribe(adapter, item, {
      onWillInitialize: () => this.navigationTree?.beginInitialization(this.headers),
      onDidInitialize: () => this.navigationTree?.endInitialization(),
      onHeaders: (headers, options) => {
        if (this.editor !== item || this.adapterManager.active !== adapter) return;
        if (previous && !options?.stateChanges && !options?.visibilityChanges) {
          const candidate = previous;
          previous = null;
          if (Array.isArray(headers) && candidate.snapshot === options?.editorSnapshot) {
            const stateChanges = collectEditorStateChanges(candidate.headers, headers);
            if (stateChanges !== null) {
              this.headers = candidate.headers;
              this.editorSnapshot = options.editorSnapshot;
              this.adapterManager.retargetHeaders(this.headers, item);
              // Reset still retires pending work from the outgoing split.
              // Carry only its measured rows into the new observation.
              const tree = this.navigationTree;
              if (
                tree?.headerWindow &&
                tree.headers === candidate.headers &&
                tree.headerWindow.sourceRevision === candidate.sourceRevision
              ) {
                tree.headerWindow.sourceRevision = tree.sourceRevision;
              }
              return this.updateAdapterHeaders(
                null,
                { ...options, stateChanges },
                { sourceChanged: true },
              );
            }
          }
        }
        return this.updateAdapterHeaders(headers, options);
      },
    });
    // A synchronous publication has already refreshed the list. Only clear
    // the previous source if the new one still has no result.
    if (pendingHeaders && this.headers === pendingHeaders) this.navigationList.markDirty();
  },

  updateAdapterHeaders(rawHeaders, props = {}, { sourceChanged = false } = {}) {
    const previousBoundary = this.scrollBoundary;
    if (Object.hasOwn(props, "scrollBoundary")) {
      this.scrollBoundary = props.scrollBoundary;
    } else if (!props.stateChanges && !props.visibilityChanges) {
      this.scrollBoundary = null;
    }
    props = { ...props, scrollBoundary: this.scrollBoundary };
    if (props.stateChanges && this.headers) {
      const affectedItems = applyStateChanges(this.headers, props.stateChanges);
      let update;
      const edits = this.adapterManager.active === this.builtinEditorAdapter && props.headerEdits;
      if (edits) {
        // A body edit advances the revision even when it changes no UI.
        // Keep the IDs on the new snapshot for subsequent split/tab returns.
        this.adapterManager.retainSnapshotIds(this.editorSnapshot, props.editorSnapshot);
        this.editorSnapshot = props.editorSnapshot;
        if (!edits.length && !affectedItems.length && previousBoundary === this.scrollBoundary)
          return;
        const { captions, renamed } = applyHeaderEdits(this.headers, edits);
        if (captions.length) this.navigationList.markDirty();
        update = this.navigationTree?.updateEditedHeaders(
          this.headers,
          captions,
          renamed,
          affectedItems,
          {
            instant: props.instant,
            scrollBoundary: this.scrollBoundary,
          },
        );
      } else {
        update = this.navigationTree?.updateState(affectedItems, props);
      }
      if (affectedItems.length > 0 || sourceChanged || edits?.length) {
        this.currentHeaderIndex = -1;
        for (const callback of this.onDidUpdateCallbacks) callback(this.editor, this.headers);
      }
      return update;
    }
    if (props.visibilityChanges && this.headers) {
      const affectedItems = applyVisibilityChanges(this.headers, props.visibilityChanges);
      return this.navigationTree?.updateVisibility(affectedItems, props);
    }
    this.editorSnapshot =
      this.adapterManager.active === this.builtinEditorAdapter
        ? props.editorSnapshot || null
        : null;
    const previous = this.headers;
    const structure = this.editorSnapshot?.reusable && props.structure;
    this.headers = this.adapterManager.buildHeaders(
      rawHeaders,
      this.editor,
      this.editorSnapshot,
      previous,
      structure,
    );
    this.navigationOrder = null;
    lumine.commands.invalidateAvailability();
    this.currentHeaderIndex = -1;
    this.navigationList.markDirty();
    const update = structure
      ? this.navigationTree?.updateStructure(previous, this.headers, props)
      : this.navigationTree?.update(this.headers, {
          ...props,
          loading: props.loading ?? this.adapterManager.observation?.loading,
        });

    this.adapterMarkers?.update(this.headers);

    for (let callback of this.onDidUpdateCallbacks) {
      callback(this.editor, this.headers);
    }
    return update;
  },

  open(options) {
    const tree = this.getNavigationTree();
    const item = lumine.workspace.showDockItem(tree, options);
    if (item === tree) {
      if (options?.focus && lumine.workspace.paneContainerForItem(tree)?.isContentVisible()) {
        tree.focusHeaderList();
      }
      tree.revealCurrent();
    }
    return item;
  },

  hide() {
    const tree = this.navigationTree;
    if (!tree) return;
    lumine.workspace.hide(tree);
  },

  toggle() {
    const tree = this.getNavigationTree();
    const item = lumine.workspace.toggleDockItem(tree);
    if (item === tree) tree.revealCurrent();
    return item;
  },

  async toggleFocus() {
    const windowFocused = document.hasFocus();
    const tree = this.getNavigationTree();
    if (windowFocused && tree.hasFocus()) {
      lumine.workspace.getCenter().activate();
      return;
    }
    const shown = this.open({ focus: true });
    if (shown && !windowFocused) {
      const workspace = lumine.workspace;
      const mainWindow = workspace.getMainWindow();
      await mainWindow.show();
      if (
        lumine.workspace === workspace &&
        !mainWindow.isDestroyed() &&
        this.navigationTree === shown &&
        // The visibility event can follow show(). Verify the actual pane
        // here so a still-hidden window can receive the requested focus.
        workspace.paneForItem(shown)?.getActiveItem() === shown &&
        workspace.paneContainerForItem(shown)?.isContentVisible()
      )
        await mainWindow.focus();
    }
  },

  list() {
    ensurePanelRuntime(this);
    this.navigationList.toggle();
  },

  onDidUpdateHeaders(callback) {
    ensurePanelRuntime(this);
    this.onDidUpdateCallbacks.add(callback);
    return new Disposable(() => {
      this.onDidUpdateCallbacks.delete(callback);
    });
  },

  observeHeaders(callback) {
    ensurePanelRuntime(this);
    callback(this.editor, this.headers);
    return this.onDidUpdateHeaders(callback);
  },

  setVisibleItemByPredicate(headers, isVisible) {
    if (!headers) return;
    for (const header of headers) {
      header.visibility = isVisible(header) ? 1 : 0;
      this.setVisibleItemByPredicate(header.children, isVisible);
    }
  },

  getFlattenHeaders() {
    let items = [];
    if (this.headers) {
      this._getFlattenHeaders(items, this.headers);
      if (this.headers.outlineStatus)
        Object.defineProperty(items, "outlineStatus", { value: this.headers.outlineStatus });
    }
    return items;
  },

  _getFlattenHeaders(items, headers) {
    for (let item of headers) {
      items.push(item);
      this._getFlattenHeaders(items, item.children);
    }
  },

  navigateHeader(direction) {
    // Cursor and viewport patches mutate the same entries in place. Only
    // a structural publication or a category change alters this order.
    const visibleHeaders = (this.navigationOrder ??= this.getVisibleHeadersFromTree());
    if (!visibleHeaders.length) return;

    const currentIndex =
      this.currentHeaderIndex === -1
        ? this.findCurrentHeaderIndex(visibleHeaders)
        : this.currentHeaderIndex;
    this.currentHeaderIndex =
      currentIndex === -1
        ? direction > 0
          ? 0
          : visibleHeaders.length - 1
        : (currentIndex + direction + visibleHeaders.length) % visibleHeaders.length;

    // Navigate to the selected header
    const header = visibleHeaders[this.currentHeaderIndex];
    if (header) {
      return this.navigateToHeader(header);
    }
  },

  getVisibleHeadersFromTree() {
    if (!this.headers) return [];
    const items = [];
    this._collectVisibleHeaders(items, this.headers);
    return items;
  },

  getVisibleHeaderListItems(project = (header, text) => ({ ...header, text, children: [] })) {
    if (!this.headers) return [];
    const items = [];
    this._collectVisibleHeaderListItems(items, this.headers, "", project);
    return items;
  },

  _collectVisibleHeaderListItems(items, headers, parent, project) {
    for (const header of headers) {
      const caption = header.text.trim();
      const path = parent && caption ? `${parent} > ${caption}` : parent || caption;
      if (this.isHeaderVisible(header)) items.push(project(header, path));

      if (header.children && header.children.length > 0) {
        this._collectVisibleHeaderListItems(items, header.children, path, project);
      }
    }
  },

  _collectVisibleHeaders(items, headers) {
    for (const header of headers) {
      const visible = this.isHeaderVisible(header);

      if (visible) {
        items.push(header);
        if (header.children && header.children.length > 0) {
          this._collectVisibleHeaders(items, header.children);
        }
      }
    }
  },

  isHeaderVisible(header) {
    // All categories start enabled. Searching or jumping to a header before
    // the first open must not construct the panel just to read those defaults.
    return !this.navigationTree || categoryIsVisible(header, this.navigationTree);
  },

  findCurrentHeaderIndex(visibleHeaders) {
    if (!this.editor) return -1;
    const currentIndex = visibleHeaders.findIndex((header) => header.currentCount > 0);
    if (currentIndex !== -1) return currentIndex;
    const activeIndex = visibleHeaders.findLastIndex((header) => header.stackCount > 0);
    if (activeIndex !== -1) return activeIndex;
    if (!lumine.workspace.isTextEditor(this.editor)) return -1;
    const currentRow = this.editor.getCursorBufferPosition().row;

    for (let i = 0; i < visibleHeaders.length; i++) {
      const item = visibleHeaders[i];
      if (item.startPoint && item.startPoint.row === currentRow) {
        return i;
      }
    }

    return -1;
  },

  navigateToHeader(item, options = {}) {
    if (!item || !item.navigate) return;
    return item.navigate(options);
  },

  provideNavigationHeaders() {
    const main = this;
    return {
      getEditor: () => {
        return main.editor || null;
      },
      getFlattenHeaders: () => {
        return main.getFlattenHeaders();
      },
      onDidUpdateHeaders: (callback) => {
        return main.onDidUpdateHeaders(callback);
      },
      observeHeaders: (callback) => {
        return main.observeHeaders(callback);
      },
    };
  },

  provideMarkerLayer() {
    if (!this._markerLayerProvider) {
      const main = this;
      this._markerLayerProvider = {
        name: "navigation",
        description: "Navigation-panel header markers",
        enabled: "navigation-panel.marker.enabled",
        threshold: "navigation-panel.marker.threshold",
        initialize(layer) {
          ensurePanelRuntime(main);
          return ensureRuntime().markerLayer.provideMarkerLayer().initialize(layer);
        },
        getItems(args) {
          ensurePanelRuntime(main);
          return ensureRuntime().markerLayer.provideMarkerLayer().getItems(args);
        },
      };
    }
    return this._markerLayerProvider;
  },

  get markerLayer() {
    ensurePanelRuntime(this);
    return ensureRuntime().markerLayer;
  },
};
