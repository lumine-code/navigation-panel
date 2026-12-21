const { ListViewport } = require("lumine");
const {
  NavigationItem,
  categoryIsVisible,
  autoExpanded,
  hasVisibleDescendant,
} = require("./navi-item");

module.exports = class HeaderWindow {
  static needed(items) {
    if (!items) return false;
    const queue = items.slice();
    for (let i = 0; i < queue.length; i++) {
      if (queue.length > 200) return true;
      for (const child of queue[i].children) queue.push(child);
    }
    return false;
  }

  constructor(tree, body) {
    this.tree = tree;
    this.body = body;
    this.expanded = new WeakMap();
    this.viewport = new ListViewport(tree.refs.navigationScroller, body, {
      key: (row) => row.item,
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

  project(items = this.items, states = this.states, manual = false) {
    this.items = items;
    this.states = { ...states, collapseWork: null };
    const rows = [];
    const stack = items
      .slice()
      .reverse()
      .map((item) => ({ item, depth: 0, parent: null }));
    while (stack.length) {
      const row = stack.pop();
      const { item, depth } = row;
      if (!categoryIsVisible(item, states)) continue;
      const automatic = !manual && (states.visibility === 2 || states.collapseWork === 2);
      row.expanded = automatic
        ? autoExpanded(item)
        : states.collapseWork != null
          ? !!states.visibility
          : (this.expanded.get(item) ?? !!states.visibility);
      this.expanded.set(item, row.expanded);
      rows.push(row);
      if (row.expanded)
        for (let i = item.children.length - 1; i >= 0; i--)
          stack.push({ item: item.children[i], parent: row, depth: depth + 1 });
    }
    const selected = this.selected ? rows.findIndex((row) => row.item === this.selected) : -1;
    if (selected < 0) this.selected = null;
    this.tree.selectedNavigationIndex = selected < 0 ? null : selected;
    this.viewport.setItems(rows);
  }

  updateVisibility(items) {
    // Rebuilding the projection is needed only if a branch opens/closes.
    // Moving the current marker within an expanded section is a common path.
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
    for (const item of items) {
      const index = this.viewport.positions.get(item);
      const view = this.viewport.mounted.get(index);
      view?.writeAfterUpdate();
    }
  }

  toggle(item, expanded) {
    this.expanded.set(item, expanded);
    this.project(this.items, this.states, true);
  }

  mount(row, index) {
    const view = new NavigationItem({
      item: row.item,
      expanded: row.expanded,
      window: this,
      states: this.states,
      skipNextScroll: this.tree.skipNextScroll,
      clearSearchAfterNavigate: () => this.tree.clearSearchAfterNavigate(),
    });
    view.element.style.marginLeft = "calc(" + (row.depth + 1) + " * var(--navigation-indent))";
    view.element.setAttribute("role", "treeitem");
    view.element.setAttribute("aria-level", String(row.depth + 1));
    if (row.item.children.length) view.element.setAttribute("aria-expanded", String(row.expanded));
    view.refs.block.dataset.index = String(index);
    if (this.tree.navigationSelectionActive && row.item === this.selected)
      view.refs.block.classList.add("selected");
    return view;
  }

  block(index) {
    return this.viewport.ensure(index)?.navigationTreeView?.refs.block;
  }

  current() {
    return this.viewport.items.findIndex((row) => row.item.currentCount > 0);
  }

  follow() {
    const visible = (row) =>
      row.item.visibility || (!row.expanded && hasVisibleDescendant(row.item));
    const rows = this.viewport.items;
    const index =
      this.tree.scrollDirection > 0 ? rows.findLastIndex(visible) : rows.findIndex(visible);
    return this.block(index < 0 ? this.current() : index);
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
    this.selected = parent.item;
    this.toggle(parent.item, false);
    this.tree.setSelectedHeaderBlock(this.block(this.viewport.positions.get(parent.item)));
  }

  dispose() {
    this.viewport.dispose();
  }
};
