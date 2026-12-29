const etch = require("@lumine-code/etch");
const { AnimationFrame, CompositeDisposable, Disposable, Emitter, TextEditor } = require("lumine");
const { NavigationItem, getNavigationItemView, categoryIsVisible } = require("./navi-item.js");

const FOLLOW_TIME_CONSTANT_MS = 120;
const FOLLOW_COMPLETION_THRESHOLD = 0.5;
const FOLLOW_MAX_ELAPSED_MS = 200;
const LOADING_DELAY_MS = 200;

const HeaderWindow = require("./header-window");

function clampScrollTop(container, value) {
  const scrollHeight = Number(container.scrollHeight);
  const clientHeight = Number(container.clientHeight);
  const maxScrollTop =
    Number.isFinite(scrollHeight) && Number.isFinite(clientHeight)
      ? Math.max(0, scrollHeight - clientHeight)
      : Infinity;
  return Math.max(0, Math.min(maxScrollTop, value));
}

class NavigationTree {
  constructor({ headers = null, initializing = false } = {}) {
    this.emitter = new Emitter();
    this.destroyed = false;
    this.headers = headers;
    this.searches = null;
    this.instant = false;
    this.initializing = initializing;
    this.loading = initializing && !headers?.length ? { headers } : null;
    this.sourceRevision = 0;
    this.skipScroll = 0;
    this.skipNextScroll = () => this.skipScroll++;
    this.scrollFrame = new AnimationFrame();
    this.revealFrame = new AnimationFrame();
    this.scrollTargetTop = null;
    this.scrollVirtualTop = null;
    this.scrollLastFrameTime = null;
    this.scrollDirection = 0;
    this.scrollBoundary = null;
    this.selectedNavigationIndex = null;
    this.navigationSelectionActive = false;
    this.resetSelectedHeaderTimer = null;
    this.searchQuery = "";
    this.searchUpdateTimer = null;
    this.animateScroll = this.animateScroll.bind(this);
    this.scrollToSelectedHeader = this.scrollToSelectedHeader.bind(this);

    this.searchBar = lumine.config.get("navigation-panel.panel.searchBar");
    this.categoryBar = lumine.config.get("navigation-panel.panel.categoryBar");
    this.visibility = lumine.config.get("navigation-panel.panel.visibility");
    this.collapseWork = null;
    this.textWrap = lumine.config.get("navigation-panel.panel.textWrap");
    this.info = true;
    this.success = true;
    this.warning = true;
    this.error = true;
    this.standard = true;

    this.disposables = new CompositeDisposable(
      this.scrollFrame,
      this.revealFrame,
      lumine.commands.add(".navigation-panel", {
        "navigation-panel:all-categories": {
          description: "Show the headers of every category in the panel.",
          didDispatch: () => {
            this.categoriesChange(["info", "success", "warning", "error", "standard"], true);
          },
        },
        "navigation-panel:none-categories": {
          description: "Hide the headers of every category from the panel.",
          didDispatch: () => {
            this.categoriesChange(["info", "success", "warning", "error", "standard"], false);
          },
        },
        "navigation-panel:categories-toggle": {
          description: "Flip every category at once between shown and hidden.",
          didDispatch: () => {
            this.categoriesChange(["info", "success", "warning", "error", "standard"]);
          },
        },
        "navigation-panel:info-toggle": {
          description: "Show or hide the headers marked as information.",
          checked: () => this.info,
          didDispatch: () => {
            this.categoriesChange(["info"]);
          },
        },
        "navigation-panel:success-toggle": {
          description: "Show or hide the headers marked as successes.",
          checked: () => this.success,
          didDispatch: () => {
            this.categoriesChange(["success"]);
          },
        },
        "navigation-panel:warning-toggle": {
          description: "Show or hide the headers marked as warnings.",
          checked: () => this.warning,
          didDispatch: () => {
            this.categoriesChange(["warning"]);
          },
        },
        "navigation-panel:error-toggle": {
          description: "Show or hide the headers marked as errors.",
          checked: () => this.error,
          didDispatch: () => {
            this.categoriesChange(["error"]);
          },
        },
        "navigation-panel:standard-toggle": {
          description: "Show or hide the headers carrying no category at all.",
          checked: () => this.standard,
          didDispatch: () => {
            this.categoriesChange(["standard"]);
          },
        },
        "navigation-panel:collapse-mode": {
          description: "Keep every section in the panel collapsed.",
          type: "radio",
          checked: () => this.visibility === 0,
          didDispatch: () => {
            this.visibility = this.collapseWork = 0;
            etch.update(this);
          },
        },
        "navigation-panel:expand-mode": {
          description: "Keep every section in the panel expanded.",
          type: "radio",
          checked: () => this.visibility === 1,
          didDispatch: () => {
            this.visibility = this.collapseWork = 1;
            etch.update(this);
          },
        },
        "navigation-panel:auto-collapse": {
          description: "Collapse the sections the cursor is not in.",
          type: "radio",
          checked: () => this.visibility === 2,
          didDispatch: () => {
            this.visibility = 2;
            etch.update(this);
          },
        },
        "navigation-panel:focus-current": {
          description: "Expand only the section the cursor is in.",
          didDispatch: () => {
            this.collapseWork = 2;
            etch.update(this);
          },
        },
        "navigation-panel:text-wrap-toggle": {
          description: "Wrap a long header in the panel rather than clipping it.",
          checked: () => this.textWrap,
          didDispatch: () => {
            this.textWrap = !this.textWrap;
            etch.update(this);
          },
        },
        "navigation-panel:search-bar-toggle": {
          description: "Show or hide the panel's search field.",
          didDispatch: () => {
            this.searchBar = !this.searchBar;
            etch.update(this);
          },
        },
        "navigation-panel:category-bar-toggle": {
          description: "Show or hide the panel's row of category filters.",
          didDispatch: () => {
            this.categoryBar = !this.categoryBar;
            etch.update(this);
          },
        },
        "navigation-panel:search": {
          description: "Put the cursor in the panel's search field.",
          didDispatch: () => {
            this.focusSearch();
          },
        },
        ...lumine.scrollbars.navigationCommands(() => this.refs.navigationScroller, {
          "navigation-panel:clear": {
            description: "Empty the search field and scroll back to the selection.",
            didDispatch: () => {
              this.clearQuery({ scrollToSelection: true });
            },
          },
        }),
        "navigation-panel:copy-header-text": {
          description: "Copy the text of the header under the pointer.",
          didDispatch: (event) => {
            this.copyHeaderText(event.target);
          },
        },
      }),
      lumine.commands.add(".navigation-panel", {
        ...lumine.scrollbars.navigationCommands(() => this.refs.navigationScroller, {
          "navigation-panel:select-previous-header": {
            description: "Move the panel's selection to the header above.",
            didDispatch: () => {
              this.selectAdjacentHeader(-1);
            },
          },
          "navigation-panel:select-next-header": {
            description: "Move the panel's selection to the header below.",
            didDispatch: () => {
              this.selectAdjacentHeader(1);
            },
          },
          "navigation-panel:open-selected-header": {
            description: "Scroll the editor to the selected header.",
            didDispatch: () => {
              this.openSelectedHeader({ clearSearch: false });
            },
          },
          "navigation-panel:open-selected-header-clear-search": {
            description: "Scroll to the selected header and empty the search field.",
            didDispatch: () => {
              this.openSelectedHeader({ clearSearch: true });
            },
          },
          "navigation-panel:open-selected-header-add-cursor": {
            description: "Add a cursor at the selected header, keeping the others.",
            didDispatch: () => {
              this.openSelectedHeader({ addCursor: true });
            },
          },
          "navigation-panel:collapse-selected-header": {
            description: "Collapse the selected section in the panel.",
            didDispatch: () => {
              this.setSelectedHeaderCollapsed(true);
            },
          },
          "navigation-panel:expand-selected-header": {
            description: "Expand the selected section in the panel.",
            didDispatch: () => {
              this.setSelectedHeaderCollapsed(false);
            },
          },
        }),
        "navigation-panel:toggle-selected-prog": {
          description: "Switch the selected SOFiSTiK program between +PROG and -PROG.",
          didDispatch: () => {
            this.toggleSelectedProg();
          },
        },
        "navigation-panel:toggle-search-focus": {
          description: "Move focus between the search field and the header tree.",
          didDispatch: () => {
            this.toggleSearchFocus();
          },
        },
      }),
    );
    etch.initialize(this);
    this.writeAfterUpdate();
    const navigationScroller = this.refs.navigationScroller;
    const stopFollowing = () => this.cancelPendingScroll();
    // inert blocks native input. Programmatic clicks from commands still
    // reach the capture phase before Etch replaces the previous rows.
    const blockStaleClick = (event) => {
      if (!this.rowsSuspended) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    navigationScroller.addEventListener("click", blockStaleClick, true);
    navigationScroller.addEventListener("wheel", stopFollowing, { passive: true });
    navigationScroller.addEventListener("pointerdown", stopFollowing, { passive: true });
    if (typeof lumine.scrollbars.createPageScroller === "function") {
      this.scrollNavigation = lumine.scrollbars.bindNavigation(navigationScroller, {
        wheel: true,
        onScroll: () => this.headerWindow?.viewport.update(),
        stepsOnly: true,
        onStart: stopFollowing,
      });
      this.disposables.add(this.scrollNavigation);
    }
    this.disposables.add(
      new Disposable(() => {
        navigationScroller.removeEventListener("click", blockStaleClick, true);
        navigationScroller.removeEventListener("wheel", stopFollowing);
        navigationScroller.removeEventListener("pointerdown", stopFollowing);
      }),
    );
    this.disposables.add(lumine.textEditors.add(this.refs.searchEditor, { role: "input" }));
    this.disposables.add(
      this.refs.searchEditor.onDidChange(() => {
        this.revealFrame.cancel();
        this.searchQuery = this.refs.searchEditor.getText();
        this.scheduleSearchUpdate();
      }),
    );
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.headerWindow?.dispose();
    this.cancelPendingScroll();
    this.deferredView = null;
    this.refreshVisible = null;
    clearTimeout(this.loading?.timer);
    clearTimeout(this.resetSelectedHeaderTimer);
    clearTimeout(this.searchUpdateTimer);
    this.disposables.dispose();
    this.emitter.emit("did-destroy");
    this.emitter.dispose();
    return etch.destroy(this);
  }

  observeDockVisibility(refreshVisible) {
    this.refreshVisible = refreshVisible;
    this.disposables.add(
      lumine.workspace.observeDockItemVisibility(this, (visible) => {
        if (!visible) {
          this.keepDockPosition = Boolean(
            this.dockVisible &&
            this.headers?.length &&
            !this.deferredView &&
            !this.initializing &&
            !this.loading,
          );
        }
        this.dockVisible = visible;
        if (!visible) {
          this.scrollNavigation?.interrupt();
          return this.cancelPendingScroll();
        }
        if (this.deferredView) {
          const { headers, props } = this.deferredView;
          this.update(headers, {
            ...props,
            instant: true,
            loading: this.initializing && props.loading,
          });
        }
        // A tab can become current before its pane finishes showing the DOM.
        // Explicit open commands can already reveal it in the same turn.
        this.dockReveal = lumine.views.readDocument(() => this.revealCurrent());
      }),
    );
  }

  revealCurrent() {
    const returning = this.dockReveal && this.keepDockPosition;
    this.cancelDockReveal();
    if (!this.dockVisible || this.destroyed) return;
    this.refreshVisible();
    if (returning && this.keepDockPosition) return;
    this.instant = true;
    this.scrollToCurrent();
  }

  get canFollowHeaders() {
    if (this.destroyed || !this.element?.isConnected) return false;
    // Keep an independently mounted tree usable outside a dock.
    return (
      this.dockVisible ||
      (this.element.ownerDocument.visibilityState !== "hidden" &&
        !lumine.workspace.paneForItem(this))
    );
  }

  didAttachToWindow() {
    const owner = this.element.ownerDocument.defaultView;
    if (this.scrollFrame.pending) {
      this.scrollLastFrameTime = null;
      this.scrollFrame.schedule(owner, this.animateScroll);
    }
    if (this.revealFrame.pending) this.revealFrame.schedule(owner, this.scrollToSelectedHeader);
  }

  onDidDestroy(callback) {
    return this.emitter.on("did-destroy", callback);
  }

  isDestroyed() {
    return this.destroyed;
  }

  writeAfterUpdate() {
    const list = this.refs?.navigationScroller?.firstElementChild;
    if (list) list.inert = !!this.loading?.timer;
    const body = this.refs?.windowBody;
    if (this.headerWindow && this.headerWindow.body !== body) {
      this.headerWindow.dispose();
      this.headerWindow = null;
    }
    if (!body || !this.windowSource || this.destroyed) return;
    this.headerWindow ??= new HeaderWindow(this, body);
    this.headerWindow.project(this.windowSource.items, this.windowSource.states);
  }

  render() {
    this.windowSource = null;
    this.revealCompleted = false;
    const states = {
      visibility: this.visibility,
      collapseWork: this.collapseWork,
      info: this.info,
      success: this.success,
      warning: this.warning,
      error: this.error,
      standard: this.standard,
    };

    const searchBar = etch.dom(
      "div",
      {
        class: "navigation-search close-icon-host",
        style: { display: this.searchBar ? "block" : "none" },
        on: { mousedown: this.didMouseDownSearch },
      },
      etch.dom(TextEditor, {
        ref: "searchEditor",
        mini: true,
        placeholderText: "Search...",
      }),
      etch.dom("button", {
        type: "button",
        class: "icon-remove-close close-icon native-key-bindings",
        attributes: { "aria-label": "Clear navigation search" },
        on: { mousedown: this.didMouseDownSearchAction, click: this.clearQuery },
      }),
    );
    const naviList = this.renderHeadings(states);
    const categoryBar = etch.dom(
      "div",
      { class: "navigation-desk" },
      this.categoryBar
        ? ["info", "success", "warning", "error", "standard"].map((category) =>
            etch.dom("input", {
              type: "checkbox",
              class: `navigation-switch input-toggle navigation-switch-${category}`,
              checked: this[category],
              onChange: () => this.categoriesChange([category]),
            }),
          )
        : null,
    );
    const status = this.headers?.outlineStatus;
    return etch.dom(
      "lumine-panel",
      {
        class: "navigation-panel",
        ref: "navigationPanel",
        tabIndex: -1,
        on: { focusout: this.resetSelectedHeaderOnFocusOut },
      },
      searchBar,
      status && !status.complete
        ? etch.dom(
            "div",
            { class: "navigation-outline-status text-warning", role: "status" },
            `Incomplete outline: ${status.omittedRows} oversized row context(s) omitted${status.headingLimit ? "; first 5000 headings shown" : ""}.`,
          )
        : null,
      etch.dom(
        "div",
        { key: "scroller", class: "navigation-scroller", ref: "navigationScroller", tabIndex: -1 },
        naviList,
      ),
      categoryBar,
    );
  }

  renderHeadings(states) {
    if (this.loading && !this.headers?.length) {
      return etch.dom(
        "div",
        {
          class: "navigation-list dock-loading",
          attributes: {
            role: "status",
            ...(this.loading.ready ? { "data-loading-ready": "" } : {}),
          },
        },
        etch.dom(
          "span",
          { class: "dock-loading-icon", attributes: { "aria-hidden": "true" } },
          etch.dom("span", { class: "icon icon-milestone" }),
        ),
        etch.dom("span", null, "Loading headings…"),
      );
    }
    const items = this.searches === null ? this.headers : this.searches;
    if (!items?.some((item) => categoryIsVisible(item, states))) {
      return etch.dom(
        "div",
        { class: "navigation-list panel-empty-state" },
        etch.dom(
          "background-tips",
          null,
          etch.dom(
            "ul",
            { class: "centered background-message" },
            etch.dom("li", null, items ? "No results" : "This grammar is not supported"),
          ),
        ),
      );
    }
    const style = { width: this.textWrap ? "unset" : "max-content" };
    if (HeaderWindow.needed(items)) {
      this.windowSource = { items, states };
      return etch.dom("div", {
        key: "windowed",
        ref: "windowBody",
        role: "tree",
        class: "navigation-list",
        style,
      });
    }
    const clearSearchAfterNavigate = this.clearSearchAfterNavigate.bind(this);
    return etch.dom(
      "div",
      { key: "ordinary", class: "navigation-list", style },
      items.map((item) =>
        etch.dom(NavigationItem, {
          item,
          key: item.id,
          skipNextScroll: this.skipNextScroll,
          clearSearchAfterNavigate,
          states,
        }),
      ),
    );
  }

  categoriesChange(classNames, value = null) {
    for (let className of classNames) {
      if (value === null) {
        this[className] = !this[className];
      } else {
        this[className] = value;
      }
    }
    lumine.commands.invalidateAvailability({ target: this.element });
    etch.update(this);
  }

  update(headers, props) {
    this.keepDockPosition = false;
    if (!props?.synchronous && this.isBackground()) return this.deferView(headers, props);
    this.deferredView = null;
    if (!headers?.length && props?.loading) return this.waitForOutline(headers);
    if (headers !== this.headers) this.suspendRows();
    clearTimeout(this.loading?.timer);
    this.loading = null;
    this.headers = headers;
    this.filter(); // .searches
    if (props) {
      if (Object.hasOwn(props, "instant")) {
        this.instant = props.instant;
      }
      if (Object.hasOwn(props, "scrollDirection")) {
        this.scrollDirection = props.scrollDirection;
      }
      if (Object.hasOwn(props, "scrollBoundary")) {
        this.scrollBoundary = props.scrollBoundary;
      }
      // Commit the outline and its reveal together when the provider also
      // replaces the document layout in this turn.
      if (props.synchronous) {
        etch.updateSync(this);
        this.readAfterUpdate();
        this.revealCompleted = true;
        return Promise.resolve();
      }
    }
    return etch.update(this);
  }

  resetSource() {
    this.keepDockPosition = false;
    this.skipScroll = 0;
    this.sourceRevision++;
    this.initializing = false;
    this.instant = false;
    this.scrollDirection = 0;
    this.scrollBoundary = null;
    this.scrollNavigation?.interrupt();
    this.cancelPendingScroll();
  }

  beginInitialization(headers = this.headers) {
    this.resetSource();
    this.initializing = true;
    if (!headers?.length) this.waitForOutline(headers);
  }

  endInitialization() {
    this.initializing = false;
    this.instant = false;
    if (this.loading) this.update(this.loading.headers);
  }

  get rowsSuspended() {
    return this.refs?.navigationScroller?.firstElementChild?.inert;
  }

  suspendRows() {
    const list = this.refs.navigationScroller?.firstElementChild;
    if (list && this.headers?.length) list.inert = true;
  }

  isBackground() {
    return this.dockVisible === false && Boolean(lumine.workspace.paneForItem(this));
  }

  // The model and its service consumers keep receiving publications while
  // the tab is hidden. Retain only the newest presentation for the reveal.
  deferView(headers, props = {}) {
    this.suspendRows();
    clearTimeout(this.loading?.timer);
    clearTimeout(this.searchUpdateTimer);
    this.loading = null;
    this.deferredView = { headers, props };
    return Promise.resolve();
  }

  waitForOutline(headers) {
    if (this.isBackground()) return this.deferView(headers, { loading: true });
    const loading = (this.loading ??= {});
    loading.headers = headers;
    if (!this.headers?.length) {
      this.headers = headers;
      this.filter();
      return etch.update(this);
    }
    // Keep the last paint inert across short loads. A superseding document
    // shares the same deadline, and a real publication cancels it immediately.
    this.suspendRows();
    loading.timer ??= setTimeout(() => {
      loading.timer = null;
      loading.ready = true;
      this.headers = loading.headers;
      this.filter();
      etch.update(this);
    }, LOADING_DELAY_MS);
    return Promise.resolve();
  }

  updateState(items, props = {}) {
    this.keepDockPosition = false;
    // A prior initial render may have had no current item to reveal. That
    // one-off instant request must not turn later source tracking into jumps.
    this.instant = props.instant === true;
    return this.updateVisibility(items, props);
  }

  updateVisibility(items, props = {}) {
    if (this.loading) return null;
    // A dock resize can change the editor's visible rows without moving
    // its scroll position. Update those flags without reclaiming a list
    // the user had scrolled by hand. A new source or cursor update wins.
    this.keepDockPosition &&= props.scrollDirection === 0;
    const follow = !this.keepDockPosition;
    if (Object.hasOwn(props, "scrollDirection")) {
      this.scrollDirection = props.scrollDirection;
    }
    if (Object.hasOwn(props, "scrollBoundary")) {
      this.scrollBoundary = props.scrollBoundary;
    }
    if (this.deferredView || this.isBackground()) {
      return this.deferView(this.deferredView ? this.deferredView.headers : this.headers, {
        loading: this.deferredView?.props.loading,
        scrollDirection: this.scrollDirection,
        scrollBoundary: this.scrollBoundary,
      });
    }
    if (this.searches !== null) {
      const affectedItems = new Set(items);
      items = this.searches.filter((item) => affectedItems.has(item.sourceItem));
      for (const item of items) {
        item.visibility = item.sourceItem.visibility;
        item.currentCount = item.sourceItem.currentCount;
        item.stackCount = item.sourceItem.stackCount;
      }
    }

    if (this.headerWindow) {
      this.headerWindow.updateVisibility(items);
      if (follow) this.scrollToCurrent();
      return null;
    }
    if (this.visibility === 2) {
      const revision = this.sourceRevision;
      return this.updateAutoCollapseVisibility(items, revision).then(() => {
        if (follow && !this.destroyed && this.sourceRevision === revision) this.scrollToCurrent();
      });
    }
    for (const item of items) getNavigationItemView(item)?.updateVisibility();
    if (follow) this.scrollToCurrent();
    return null;
  }

  async updateAutoCollapseVisibility(items, revision) {
    // Parent views can create or destroy descendant views. Resolve each view
    // only after the preceding ancestor update has settled so Etch operations
    // never race over the same subtree.
    for (const item of items) {
      if (this.destroyed || this.sourceRevision !== revision) return;
      const update = getNavigationItemView(item)?.updateVisibility();
      if (update?.then) await update;
    }
  }

  readAfterUpdate() {
    if (this.revealCompleted) return;
    this.collapseWork = null;
    this.restoreSelectedHeader();
    this.scrollToCurrent();
  }

  scrollToCurrent() {
    if (!this.canFollowHeaders || this.rowsSuspended) return;
    if (this.scrollNavigation?.active) return;
    if (this.skipScroll) {
      this.skipScroll -= 1;
      return;
    }
    let scroller = this.refs.navigationScroller;
    if (!scroller) {
      return;
    }
    if (this.scrollBoundary === "start") {
      return this.scrollToOffset(0);
    }
    if (this.headerWindow) {
      const top = this.headerWindow.followTop();
      return top == null ? this.cancelScrollAnimation() : this.followHeader(top);
    }
    let element;
    let elements = scroller.getElementsByClassName("navigation-block visible");
    if (elements.length > 0) {
      if (this.scrollDirection > 0) {
        element = elements[elements.length - 1];
      } else {
        element = elements[0];
      }
      return this.scrollToElement(element);
    }
    element = scroller.getElementsByClassName("navigation-block current")[0];
    if (element) {
      return this.scrollToElement(element);
    }
    this.cancelScrollAnimation();
  }

  followOffset(elementTop) {
    let container = this.refs.navigationScroller;
    if (!container) {
      return;
    }

    let containerHeight = container.clientHeight;

    let relativeTop = elementTop - container.scrollTop;
    let limitTop = containerHeight * 0.15;
    let limitBottom = containerHeight * 0.85;

    if (relativeTop < limitTop) return elementTop - limitTop;
    if (relativeTop > limitBottom) return elementTop - limitBottom;
  }

  scrollToElement(element) {
    if (!this.refs.navigationScroller) return;
    return this.followHeader(element.offsetTop);
  }

  followHeader(elementTop) {
    const targetScrollTop = this.followOffset(elementTop);
    if (targetScrollTop == null) {
      // The target already sits in the comfortable band, so this update asks for
      // no movement at all. Stop an animation still running towards an earlier
      // target: it would carry the list away from the header we just accepted.
      this.cancelScrollAnimation();
      this.instant = false;
      return;
    }

    return this.scrollToOffset(targetScrollTop);
  }

  scrollToOffset(targetScrollTop) {
    if (this.instant === null && !this.initializing) {
      this.cancelScrollAnimation();
      this.instant = false;
      return;
    }
    const container = this.refs.navigationScroller;
    if (!container) return;

    // If instant mode, use direct scroll without animation
    if (
      this.initializing ||
      this.instant ||
      !lumine.config.get("core.smoothScrolling") ||
      this.element.ownerDocument.defaultView.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      this.instant = false;
      this.cancelScrollAnimation();
      container.scrollTop = clampScrollTop(container, targetScrollTop);
      this.headerWindow?.viewport.update();
      return;
    }

    this.animateScrollTo(targetScrollTop);
    this.instant = false;
  }

  animateScrollTo(targetScrollTop) {
    const container = this.refs.navigationScroller;
    if (!container) return;
    this.scrollTargetTop = clampScrollTop(container, targetScrollTop);
    if (!this.scrollFrame.pending) {
      this.scrollVirtualTop = container.scrollTop;
      this.scrollLastFrameTime = null;
      if (Math.abs(this.scrollTargetTop - this.scrollVirtualTop) <= FOLLOW_COMPLETION_THRESHOLD) {
        container.scrollTop = this.scrollTargetTop;
        this.clearScrollAnimationState();
        return;
      }
    }
    this.scrollFrame.schedule(this.element.ownerDocument.defaultView, this.animateScroll);
  }

  animateScroll(timestamp) {
    const container = this.refs.navigationScroller;
    if (!container || this.scrollTargetTop === null || this.scrollVirtualTop === null) {
      this.clearScrollAnimationState();
      return;
    }

    const elapsed =
      this.scrollLastFrameTime === null
        ? 1000 / 60
        : Math.min(Math.max(0, timestamp - this.scrollLastFrameTime), FOLLOW_MAX_ELAPSED_MS);
    this.scrollLastFrameTime = timestamp;

    const actualScrollTop = container.scrollTop;
    if (Math.abs(actualScrollTop - this.scrollVirtualTop) > 1) {
      // A keyboard command, scrollbar drag or package took over the panel.
      // Do not fight it toward a now-stale automatic target.
      this.clearScrollAnimationState();
      return;
    }
    const pending = this.scrollTargetTop - this.scrollVirtualTop;
    if (Math.abs(pending) <= FOLLOW_COMPLETION_THRESHOLD) {
      container.scrollTop = this.scrollTargetTop;
      this.clearScrollAnimationState();
      return;
    }

    const alpha = 1 - Math.exp(-elapsed / FOLLOW_TIME_CONSTANT_MS);
    this.scrollVirtualTop += pending * alpha;
    container.scrollTop = this.scrollVirtualTop;
    this.headerWindow?.viewport.update();
    this.scrollFrame.schedule(this.element.ownerDocument.defaultView, this.animateScroll);
  }

  cancelDockReveal() {
    this.dockReveal?.dispose();
    this.dockReveal = null;
  }

  cancelPendingScroll() {
    this.cancelDockReveal();
    this.revealFrame.cancel();
    this.cancelScrollAnimation();
  }

  cancelScrollAnimation() {
    this.scrollFrame.cancel();
    this.clearScrollAnimationState();
  }

  clearScrollAnimationState() {
    this.scrollTargetTop = null;
    this.scrollVirtualTop = null;
    this.scrollLastFrameTime = null;
  }

  getSelectableHeaderBlocks() {
    if (!this.refs.navigationScroller) {
      return [];
    }
    return Array.from(this.refs.navigationScroller.querySelectorAll(".navigation-block"));
  }

  getSelectedHeaderBlock() {
    if (this.rowsSuspended) return null;
    if (this.headerWindow) {
      const window = this.headerWindow;
      return window.block(
        window.viewport.positions.get(window.selected) ?? Math.max(0, window.current()),
      );
    }
    const blocks = this.getSelectableHeaderBlocks();
    if (!blocks.length) {
      return null;
    }

    const selectedBlock = this.getVisibleSelectedHeaderBlock(blocks);
    if (selectedBlock) {
      return selectedBlock;
    }

    if (
      !this.navigationSelectionActive &&
      this.selectedNavigationIndex !== null &&
      this.selectedNavigationIndex >= 0 &&
      this.selectedNavigationIndex < blocks.length
    ) {
      return blocks[this.selectedNavigationIndex];
    }

    return blocks.find((block) => block.classList.contains("current")) || blocks[0];
  }

  getVisibleSelectedHeaderBlock(blocks = this.getSelectableHeaderBlocks()) {
    return blocks.find((block) => block.classList.contains("selected")) || null;
  }

  getVisibleCurrentHeaderBlock(blocks = this.getSelectableHeaderBlocks()) {
    return blocks.find((block) => block.classList.contains("current")) || null;
  }

  setSelectedHeaderBlock(block) {
    if (!block) {
      this.selectedNavigationIndex = null;
      return;
    }

    // The newly selected header may already be visible and need no scroll.
    // A pending step must not carry it out of view after that decision.
    this.scrollNavigation?.interrupt();
    const previous = this.refs.navigationScroller.querySelector(".navigation-block.selected");
    if (previous) {
      previous.classList.remove("selected");
    }

    if (this.headerWindow) {
      this.selectedNavigationIndex = Number(block.dataset.index);
      this.headerWindow.selected =
        this.headerWindow.viewport.items[this.selectedNavigationIndex].item;
    } else this.selectedNavigationIndex = this.getSelectableHeaderBlocks().indexOf(block);
    this.scrollToElement(block);
    this.focus();
    if (this.navigationSelectionActive && this.hasFocus()) {
      block.classList.add("selected");
    }
  }

  showSelectedHeader() {
    if (!this.navigationSelectionActive || !this.hasFocus()) {
      return;
    }
    const block = this.getVisibleSelectedHeaderBlock();
    if (block) {
      block.classList.add("selected");
    }
  }

  restoreSelectedHeaderAtIndex() {
    if (this.headerWindow) {
      if (this.navigationSelectionActive && this.hasFocus())
        this.headerWindow.block(this.selectedNavigationIndex)?.classList.add("selected");
      return;
    }
    if (!this.navigationSelectionActive || !this.hasFocus()) {
      return;
    }
    const blocks = this.getSelectableHeaderBlocks();
    if (
      this.selectedNavigationIndex !== null &&
      this.selectedNavigationIndex >= 0 &&
      this.selectedNavigationIndex < blocks.length
    ) {
      blocks[this.selectedNavigationIndex].classList.add("selected");
    }
  }

  resetSelectedHeader() {
    if (this.headerWindow) this.headerWindow.selected = null;
    if (this.refs.navigationScroller) {
      const selected = this.refs.navigationScroller.querySelector(".navigation-block.selected");
      if (selected) {
        selected.classList.remove("selected");
      }
    }
    this.navigationSelectionActive = false;
    this.selectedNavigationIndex = null;
  }

  resetSelectedHeaderOnFocusOut() {
    clearTimeout(this.resetSelectedHeaderTimer);
    this.resetSelectedHeaderTimer = setTimeout(() => {
      if (!this.element || this.hasFocus()) {
        return;
      }
      this.resetSelectedHeader();
    }, 75);
  }

  restoreSelectedHeader() {
    this.showSelectedHeader();
  }

  selectAdjacentHeader(direction) {
    if (this.rowsSuspended) return;
    if (this.headerWindow) return this.headerWindow.adjacent(direction);
    const blocks = this.getSelectableHeaderBlocks();
    if (!blocks.length) {
      return;
    }

    const selectedBlock = this.getVisibleSelectedHeaderBlock(blocks);
    const currentBlock = this.getVisibleCurrentHeaderBlock(blocks);
    const originBlock = selectedBlock || (!this.navigationSelectionActive ? currentBlock : null);

    if (!this.navigationSelectionActive) {
      this.navigationSelectionActive = true;
    }

    let index = blocks.indexOf(originBlock);
    if (index === -1) {
      index = direction > 0 ? -1 : 0;
    }

    index += direction;
    if (index >= blocks.length) {
      index = 0;
    } else if (index < 0) {
      index = blocks.length - 1;
    }

    this.setSelectedHeaderBlock(blocks[index]);
  }

  openSelectedHeader(options = {}) {
    const block = this.getSelectedHeaderBlock();
    if (!block) {
      return;
    }

    this.setSelectedHeaderBlock(block);
    const text = block.querySelector(".navigation-text");
    if (!text) {
      return;
    }
    if (options.addCursor) {
      text.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }),
      );
    } else if (options.clearSearch) {
      text.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, altKey: true }),
      );
    } else {
      text.click();
    }
  }

  toggleSelectedProg() {
    const block = this.getSelectedHeaderBlock();
    if (!block) return;
    const view = block.closest(".navigation-tree")?.navigationTreeView;
    if (!view?.item.toggleProg) return;
    this.navigationSelectionActive = true;
    this.setSelectedHeaderBlock(block);
    view.item.toggleProg(block.querySelector(".sofistik-navi-icon"));
  }

  setSelectedHeaderCollapsed(collapsed) {
    const block = this.getSelectedHeaderBlock();
    if (!block) {
      return;
    }
    this.navigationSelectionActive = true;

    this.setSelectedHeaderBlock(block);
    const tree = block.closest(".navigation-tree");
    if (this.setHeaderTreeCollapsed(tree, block, collapsed, { allowAlreadyCollapsed: false })) {
      setTimeout(() => this.restoreSelectedHeaderAtIndex());
      return;
    }

    if (collapsed) {
      if (this.headerWindow) this.headerWindow.collapseParent(block);
      else this.collapseSelectedHeaderParent(tree);
    }
  }

  setSelectedHeaderCollapsedFromIcon(block, collapsed, options = {}) {
    const icon = block.querySelector(".navigation-state-icon");
    if (!icon) {
      return;
    }
    if (collapsed && icon.classList.contains("icon-chevron-down")) {
      icon.click();
      return true;
    } else if (!collapsed && icon.classList.contains("icon-chevron-right")) {
      icon.click();
      return true;
    } else if (collapsed && icon.classList.contains("icon-chevron-right")) {
      return Boolean(options.allowAlreadyCollapsed);
    }
    return false;
  }

  setHeaderTreeCollapsed(tree, block, collapsed, options = {}) {
    if (
      tree &&
      tree.navigationTreeView &&
      tree.navigationTreeView.setCollapsed(collapsed, options)
    ) {
      return true;
    }
    return this.setSelectedHeaderCollapsedFromIcon(block, collapsed, options);
  }

  collapseSelectedHeaderParent(tree) {
    let parentTree = tree && tree.parentElement && tree.parentElement.closest(".navigation-tree");
    while (parentTree) {
      const parentBlock = Array.from(parentTree.children).find((child) =>
        child.classList.contains("navigation-block"),
      );
      if (
        parentBlock &&
        this.setHeaderTreeCollapsed(parentTree, parentBlock, true, {
          allowAlreadyCollapsed: true,
        })
      ) {
        this.setSelectedHeaderBlock(parentBlock);
        setTimeout(() => this.restoreSelectedHeaderAtIndex());
        return;
      }
      parentTree = parentTree.parentElement && parentTree.parentElement.closest(".navigation-tree");
    }
  }

  getTitle() {
    return "Navigation";
  }

  serialize() {
    return { deserializer: "navigation-panel/NavigationTree" };
  }

  getIconName() {
    return "milestone";
  }

  getDefaultLocation() {
    return lumine.config.get("navigation-panel.panel.defaultSide");
  }

  getAllowedLocations() {
    return this.getDefaultLocation() === "left" ? ["left", "right"] : ["right", "left"];
  }

  filter() {
    if (!this.headers) {
      this.searches = null;
      return;
    }
    let query = this.searchQuery;
    if (query.length === 0) {
      this.searches = null;
      return;
    }
    query = lumine.tools.removeDiacritics(query);
    let scoredItems = [];
    this._filter(query, scoredItems, this.headers);
    this.searches = scoredItems.sort((a, b) => b.score - a.score);
  }

  _filter(query, items, headers) {
    for (let item of headers) {
      let score = lumine.tools.fuzzyMatcher.score(lumine.tools.removeDiacritics(item.text), query);
      if (score > 0) {
        let matches =
          query.length > 0
            ? lumine.tools.fuzzyMatcher.match(lumine.tools.removeDiacritics(item.text), query, {
                recordMatchIndexes: true,
              }).matchIndexes
            : [];
        let display = this.highlightMatchesInElement(item.text, matches);
        items.push({
          ...item,
          sourceItem: item,
          score: score,
          children: [],
          filterResult: display,
          filterRow: item.startPoint?.row,
        });
      }
      if (item.children && item.children.length > 0) {
        this._filter(query, items, item.children);
      }
    }
  }

  focusSearch() {
    this.refs.searchEditor.element.focus();
  }

  didMouseDownSearch(event) {
    if (event.target && event.target.closest && event.target.closest(".icon-remove-close")) {
      return;
    }
    const element = this.refs.searchEditor && this.refs.searchEditor.element;
    if (element && (!element.hasFocus || !element.hasFocus())) {
      event.preventDefault();
      element.focus();
    }
  }

  didMouseDownSearchAction(event) {
    event.preventDefault();
  }

  scheduleSearchUpdate() {
    clearTimeout(this.searchUpdateTimer);
    this.searchUpdateTimer = setTimeout(() => {
      if (!this.loading) this.update(this.headers, { instant: true });
    }, 50);
  }

  toggleSearchFocus() {
    const searchElement = this.refs.searchEditor && this.refs.searchEditor.element;
    if (searchElement && searchElement.contains(searchElement.ownerDocument.activeElement)) {
      this.focus();
    } else {
      this.focusSearch();
    }
  }

  focusHeaderList() {
    this.focus();
  }

  focus() {
    if (this.refs.navigationScroller) {
      return this.refs.navigationScroller.focus();
    }
    if (this.element) {
      return this.element.focus();
    }
  }

  hasFocus() {
    return Boolean(this.element && this.element.contains(this.element.ownerDocument.activeElement));
  }

  copyHeaderText(target) {
    if (this.rowsSuspended) return;
    const block = target && target.closest && target.closest(".navigation-block");
    if (!block) {
      return;
    }
    const tree = block.closest(".navigation-tree");
    const view = tree && tree.navigationTreeView;
    if (!view || !view.item) {
      return;
    }
    lumine.clipboard.write(view.item.text);
    lumine.notifications.addSuccess("Copied to clipboard!");
  }

  clearSearchAfterNavigate() {
    if (this.searchQuery.length === 0) {
      return;
    }
    this.searchQuery = "";
    this.refs.searchEditor.setText("");
    clearTimeout(this.searchUpdateTimer);
    this.instant = true;
  }

  clearQuery(options = {}) {
    this.searchQuery = "";
    if (this.refs.searchEditor.getBuffer().getLength()) this.refs.searchEditor.setText("");
    if (options.scrollToSelection) {
      this.revealFrame.schedule(
        this.element.ownerDocument.defaultView,
        this.scrollToSelectedHeader,
      );
    }
  }

  scrollToSelectedHeader() {
    const block = this.getVisibleSelectedHeaderBlock();
    if (block) {
      this.scrollToElement(block);
    }
  }

  highlightMatchesInElement(text, matches) {
    let el = [];
    let matchedChars = [];
    let lastIndex = 0;
    for (const matchIndex of matches) {
      const unmatched = text.substring(lastIndex, matchIndex);
      if (unmatched) {
        if (matchedChars.length > 0) {
          el.push(etch.dom("span", { class: "character-match" }, matchedChars.join("")));
          matchedChars = [];
        }
        el.push(etch.dom("span", null, unmatched));
      }
      matchedChars.push(text[matchIndex]);
      lastIndex = matchIndex + 1;
    }
    if (matchedChars.length > 0) {
      el.push(etch.dom("span", { class: "character-match" }, matchedChars.join("")));
    }
    const unmatched = text.substring(lastIndex);
    if (unmatched) {
      el.push(etch.dom("span", null, unmatched));
    }
    return el;
  }
}

module.exports = { NavigationTree };
