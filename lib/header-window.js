const { ListViewport } = require("lumine");
const {
  NavigationItem,
  getNavigationItemView,
  categoryIsVisible,
  autoExpanded,
  hasVisibleDescendant,
} = require("./navi-item.js");

module.exports = class HeaderWindow {
  static needed(items) {
    if (!items) return false;
    if (items.length > 200) return true;
    const queue = items.slice();
    for (let i = 0; i < queue.length; i++) {
      if (queue.length + queue[i].children.length > 200) return true;
      for (const child of queue[i].children) queue.push(child);
    }
    return false;
  }

  constructor(tree, body) {
    this.tree = tree;
    this.sourceRevision = tree.sourceRevision;
    this.body = body;
    this.expanded = tree.expanded;
    this.viewport = new ListViewport(tree.refs.navigationScroller, body, {
      // The tree already selected windowing based on the source size.
      // Keep that window when a filter crosses the ordinary list limit.
      threshold: 0,
      key: (row) => row.key,
      mount: (row, index) => this.mount(row, index),
      pinned: () => [this.selected],
      onAnchorChange: (delta) => {
        // Measuring rows above the viewport is part of the current motion.
        // Keep the follower's external-scroll check for genuine takeovers.
        if (tree.scrollVirtualTop != null && tree.scrollTargetTop != null) {
          tree.scrollVirtualTop += delta;
          tree.scrollTargetTop += delta;
        }
      },
    });
  }

  get selected() {
    return this.tree.selectedNavigationKey;
  }

  updateRows(items, captions, reordered = true) {
    const { viewport } = this;
    const views = [];
    if (!reordered) {
      for (const header of captions) {
        const view = getNavigationItemView(this.tree.searchByItem.get(header));
        if (view) views.push(view);
      }
      if (!views.length) return;
    }
    const top = viewport.port.scrollTop;
    const origin = top > 0 ? viewport.origin : 0;
    const anchor = top > 0 && viewport.geometry.anchor(top - origin);
    const row = anchor && viewport.items[anchor.index];
    // Normally the viewport preserves the first visible key. Following
    // that very key to a new rank can jump thousands of rows away.
    const moved = reordered && row && captions?.includes(row.item.sourceItem);
    if (reordered) this.project(items, this.states, false, moved ? top : undefined);
    else for (const view of views) view.refreshCaption();
    if (!row || !this.tree.textWrap) return;
    const index = moved ? anchor.index : (viewport.positions.get(row.key) ?? anchor.index);
    const element = viewport.elementAt(index);
    if (!element) return;
    // Both a refill and a title change can alter the height above the
    // anchor. Reconcile now, before the next scroll or resize delivery.
    const port = viewport.port;
    const offset =
      element.getBoundingClientRect().top - port.getBoundingClientRect().top - port.clientTop;
    if (Math.abs(offset + anchor.inset) > 1) {
      viewport.reveal(index);
      port.scrollTop = origin + viewport.geometry.restore(anchor, index);
    }
  }

  project(items = this.items, states = this.states, manual = false, scrollTop) {
    const replacing = this.items !== items;
    this.items = items;
    this.states = { ...states, collapseWork: null, selectedAncestors: null };
    this.visible = new Set();
    this.currentRows = new Set();
    const rows = [];
    const keys = new Set();
    let selected = -1;
    const stack = [];
    for (let i = items.length - 1; i >= 0; i--)
      stack.push({ item: items[i], depth: 0, parent: null });
    const automatic = !manual && (states.visibility === 2 || states.collapseWork === 2);
    while (stack.length) {
      const row = stack.pop();
      const { item, depth } = row;
      if (!categoryIsVisible(item, states)) continue;
      // Scans replace header objects. Keep the measured height and the
      // mounted DOM of the same symbol across scans and search refinements.
      // Adapters can also supply duplicate IDs or omit them entirely.
      const key = item.id ?? item.sourceItem ?? item;
      row.key = keys.has(key) ? (item.sourceItem ?? item) : key;
      keys.add(row.key);
      if (row.key === this.selected) selected = rows.length;
      if (item.children.length) {
        const previous = this.viewport.items[this.viewport.positions.get(row.key)];
        row.expanded =
          states.selectedAncestors?.has(item) ||
          (automatic
            ? autoExpanded(item)
            : states.collapseWork != null
              ? !!states.visibility
              : (this.expanded.get(item) ?? previous?.expanded ?? !!states.visibility));
        this.expanded.set(item, row.expanded);
      }
      this.track(row, rows.length);
      rows.push(row);
      if (row.expanded)
        for (let i = item.children.length - 1; i >= 0; i--)
          stack.push({ item: item.children[i], parent: row, depth: depth + 1 });
    }
    if (selected < 0) this.tree.selectedNavigationKey = null;
    this.tree.selectedNavigationIndex = selected < 0 ? null : selected;
    // A new editor has no measured rows yet. Seed the window from the
    // estimate and let readAfterUpdate refine it using the mounted block.
    if (
      replacing &&
      selected >= 0 &&
      this.tree.shouldRevealSelection &&
      this.tree.canFollowHeaders &&
      !this.tree.scrollNavigation?.active
    ) {
      // Returning from a narrow search result can replace the nested list
      // outright. Mount the destination directly instead of flashing row 0.
      scrollTop = this.tree.followOffset(this.body.offsetTop + selected * this.viewport.estimate);
    } else if (
      replacing &&
      this.tree.initializing &&
      this.tree.canFollowHeaders &&
      !this.tree.skipScroll &&
      !this.tree.scrollNavigation?.active
    ) {
      const index = this.followIndex();
      if (this.tree.scrollBoundary === "start") scrollTop = 0;
      else if (index >= 0)
        scrollTop = this.tree.followOffset(this.body.offsetTop + index * this.viewport.estimate);
    }
    this.viewport.setItems(rows, { scrollTop });
  }

  // State publications include every affected ancestor, including a folded
  // branch that represents a visible child. Keep only the active indices.
  track(row, index) {
    const { item, expanded } = row;
    row.stacked = item.stackCount > 0;
    if (item.currentCount > 0) this.currentRows.add(index);
    else this.currentRows.delete(index);
    if (item.visibility || (!expanded && item.children.length && hasVisibleDescendant(item)))
      this.visible.add(index);
    else this.visible.delete(index);
  }

  updateVisibility(items) {
    // Rebuilding the projection is needed only if a branch opens/closes.
    // Moving the current marker within an expanded section is a common path.
    if (this.states.visibility === 2) {
      for (const item of items) {
        if (
          item.children.length &&
          this.expanded.has(item) &&
          this.expanded.get(item) !== autoExpanded(item)
        ) {
          this.project();
          return;
        }
      }
    }
    let stackChanged = false;
    for (const item of items) {
      const index =
        this.viewport.positions.get(item.sourceItem ?? item) ??
        this.viewport.positions.get(item.id);
      if (index == null) continue;
      const row = this.viewport.items[index];
      if (row.item !== item) continue;
      const stacked = row.stacked;
      this.track(row, index);
      if (stacked !== row.stacked) stackChanged = true;
      const view = this.viewport.mounted.get(index);
      view?.writeAfterUpdate();
    }
    if (stackChanged) {
      for (const [index, view] of this.viewport.mounted)
        this.shade(this.viewport.items[index], view);
    }
  }

  // Windowed rows are siblings. Reproduce the nested tree's translucent
  // backgrounds, including active ancestors that have scrolled out of view.
  shade(row, view) {
    const layers = [];
    for (let branch = row; branch; branch = branch.parent) {
      if (!branch.stacked) continue;
      const edge = `calc(${branch.depth} * var(--navigation-indent))`;
      layers.push(
        `linear-gradient(to right, transparent ${edge}, var(--navigation-shader) ${edge})`,
      );
    }
    const background = layers.join(", ");
    if (view.stackBackground === background) return;
    view.stackBackground = background;
    view.element.style.setProperty("--navigation-stack-background", background);
  }

  toggle(item, expanded) {
    this.expanded.set(item, expanded);
    this.project(this.items, this.states, true);
  }

  propsFor(row) {
    return {
      item: row.item,
      expanded: row.expanded,
      window: this,
      states: this.states,
      skipNextScroll: this.tree.skipNextScroll,
      clearSearchAfterNavigate: () => this.tree.clearSearchAfterNavigate(),
    };
  }

  mount(row, index) {
    const view = new NavigationItem(this.propsFor(row));
    view.element.setAttribute("role", "treeitem");
    this.bindRow(view, row, index);
    return view;
  }

  bindRow(view, row, index) {
    view.element.style.setProperty("--navigation-depth", String(row.depth));
    this.shade(row, view);
    view.element.setAttribute("aria-level", String(row.depth + 1));
    if (row.item.children.length) view.element.setAttribute("aria-expanded", String(row.expanded));
    else view.element.removeAttribute("aria-expanded");
    view.refs.block.dataset.index = String(index);
    view.refs.block.classList.toggle(
      "selected",
      this.tree.navigationSelectionActive && row.key === this.selected,
    );
  }

  block(index) {
    return this.viewport.ensure(index)?.navigationTreeView?.refs.block;
  }

  current() {
    let first = Infinity;
    for (const index of this.currentRows) first = Math.min(first, index);
    return first === Infinity ? -1 : first;
  }

  followIndex() {
    if (!this.visible.size) return this.current();
    const last = this.tree.scrollDirection > 0;
    let target = last ? -1 : Infinity;
    for (const index of this.visible)
      target = last ? Math.max(target, index) : Math.min(target, index);
    return target;
  }

  followTop(index = this.followIndex()) {
    if (index < 0) return;
    // The spacer already accounts for an offscreen row's position. Mounting
    // it just to read offsetTop forces layout before the actual scroll.
    const view = this.viewport.mounted.get(index);
    if (view) return view.refs.block.offsetTop;
    return this.body.offsetTop + this.viewport.geometry.offset(index);
  }

  adjacent(direction) {
    const count = this.viewport.items.length;
    if (!count) return;
    let index = this.viewport.positions.get(this.selected) ?? this.current();
    if (index < 0) index = direction > 0 ? -1 : 0;
    this.tree.navigationSelectionActive = true;
    this.tree.setSelectedHeaderBlock(this.block((index + direction + count) % count));
  }

  collapseParent(block) {
    const parent = this.viewport.items[Number(block.dataset.index)]?.parent;
    if (!parent) return;
    this.tree.selectedNavigationKey = parent.key;
    this.toggle(parent.item, false);
    this.tree.setSelectedHeaderBlock(this.block(this.viewport.positions.get(parent.key)));
  }

  dispose() {
    this.viewport.dispose();
  }
};
