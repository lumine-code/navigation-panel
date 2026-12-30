const etch = require("@lumine-code/etch");
const { categoryIsVisible } = require("./categories");

const itemViews = new WeakMap();

function hasVisibleDescendant(item) {
  return !!item.visibility || item.children.some(hasVisibleDescendant);
}

function autoExpanded(item) {
  return item.stackCount > 0 || !!(item.traceByVisibility && hasVisibleDescendant(item));
}

class NavigationItem {
  constructor(props) {
    this.updateProps(props);
    this.window = props.window;
    if (this.window) this.showChildren = props.expanded;
    else if (this.states.selectedAncestors?.delete(this.item)) this.showChildren = true;
    else if (this.states.visibility === 2 || this.states.collapseWork === 2) {
      this.showChildren = this.computeAutoCollapseShow();
    } else {
      this.showChildren =
        this.states.collapseWork == null && this.states.expanded?.has(this.item)
          ? this.states.expanded.get(this.item)
          : Boolean(this.states.visibility);
    }
    etch.initialize(this);
    this.writeAfterUpdate();
  }

  update(props) {
    this.updateProps(props);
    if (this.states.selectedAncestors?.delete(this.item)) {
      this.showChildren = true;
    } else if (this.states.visibility === 2 || this.states.collapseWork === 2) {
      this.showChildren = this.computeAutoCollapseShow();
    } else if (this.states.collapseWork !== null) {
      this.showChildren = Boolean(this.states.visibility);
    }
    return etch.update(this);
  }

  // ListViewport can retain a mounted row at a new position. Patch it in
  // the same write as the spacers, before followTop reads its new layout.
  rebind(row, index) {
    const render =
      this.item !== row.item || this.showChildren !== row.expanded || this.captionChanged();
    this.updateProps(this.window.propsFor(row));
    this.showChildren = row.expanded;
    if (render) etch.updateSync(this);
    else this.writeAfterUpdate();
    this.window.bindRow(this, row, index);
  }

  captionChanged() {
    return this.renderedText !== this.item.text;
  }

  refreshCaption() {
    if (this.captionChanged()) etch.updateSync(this);
    else this.writeLineNumber();
  }

  // Inserting a complete line moves every following badge, even though
  // none of those captions or their match positions have changed.
  writeLineNumber() {
    const badge = this.refs.lineNumber;
    if (!badge) return;
    const text = String(this.item.filterRow + 1);
    if (badge.textContent !== text) badge.textContent = text;
  }

  computeAutoCollapseShow() {
    return autoExpanded(this.item);
  }

  updateProps(props) {
    if (this.item && this.item !== props.item && itemViews.get(this.item) === this) {
      itemViews.delete(this.item);
    }
    this.item = props.item;
    itemViews.set(this.item, this);
    this.states = props.states;
    this.skipNextScroll = props.skipNextScroll;
    this.clearSearchAfterNavigate = props.clearSearchAfterNavigate;
  }

  destroy() {
    if (itemViews.get(this.item) === this) itemViews.delete(this.item);
    if (this.window) etch.destroySync(this);
    else etch.destroy(this);
  }

  updateVisibility() {
    this.refs.tree?.classList.toggle("stack", this.item.stackCount > 0);
    this.refs.block?.classList.toggle("current", this.item.currentCount > 0);
    // collapseWork is a one-render command. Its copied value can outlive the
    // tree's readAfterUpdate reset, so only the persistent mode responds to
    // later viewport-only updates.
    if (this.states.visibility === 2) {
      const showChildren = this.computeAutoCollapseShow();
      if (showChildren !== this.showChildren) {
        this.showChildren = showChildren;
        // Opening and closing sibling branches must share a paint. Only
        // the small, non-windowed tree uses this path.
        return etch.updateSync(this);
      }
    }
    this.refs.block?.classList.toggle("visible", this.hasVisibleTrace());
    return null;
  }

  hasVisibleTrace() {
    return Boolean(
      this.item.visibility ||
      (!this.showChildren && this.item.children.length && hasVisibleDescendant(this.item)),
    );
  }

  render() {
    this.renderedText = this.item.text;
    if (!categoryIsVisible(this.item, this.states)) return etch.dom("div");

    let iconClass = " icon-one-dot";
    if (this.item.children.length) {
      iconClass = this.showChildren ? " icon-chevron-down" : " icon-chevron-right";
    }

    const children =
      !this.window && this.item.children.length && this.showChildren
        ? this.item.children.map((item) =>
            etch.dom(NavigationItem, {
              item,
              key: item.id,
              skipNextScroll: this.skipNextScroll,
              clearSearchAfterNavigate: this.clearSearchAfterNavigate,
              states: this.states,
            }),
          )
        : "";
    const stackClass = this.item.stackCount > 0 ? " stack" : "";
    const currentClass = this.item.currentCount > 0 ? " current" : "";
    const naviClass = this.item.classList.length ? " " + this.item.classList.join(" ") : "";
    let badge = "";
    // Keep virtual highlight nodes local to mounted rows. Match offsets
    // refer to the original caption even for multi-character folds.
    const caption =
      this.item.sourceItem && this.item.renderMatch
        ? this.item.renderMatch(this.item)
        : this.item.text;
    if (this.item.sourceItem && this.item.badge != null) {
      badge = etch.dom("span", { class: "badge badge-flexible" }, this.item.badge);
    } else if (this.item.filterRow != null) {
      badge = etch.dom("span", { class: "badge badge-flexible", ref: "lineNumber" });
    }

    return etch.dom(
      "div",
      { class: "navigation-tree" + stackClass, ref: "tree" },
      etch.dom(
        "div",
        { class: "navigation-block" + naviClass + currentClass, ref: "block" },
        etch.dom("div", {
          class: "navigation-icon navigation-state-icon" + iconClass,
          on: { click: this.toggleNested },
        }),
        this.item.display || "",
        badge,
        etch.dom("div", { class: "navigation-text", on: { click: this.scrollToLine } }, caption),
      ),
      children,
    );
  }

  scrollToLine(e) {
    if (!this.item.navigate) return;
    if (e.ctrlKey) {
      this.item.navigate({ addCursor: true });
      return;
    }
    if (e.altKey) {
      this.clearSearchAfterNavigate?.();
      this.item.navigate();
      return;
    }
    this.skipNextScroll?.();
    this.item.navigate();
  }

  toggleNested() {
    this.setCollapsed(this.showChildren);
  }

  setCollapsed(collapsed, options = {}) {
    if (!this.item.children.length) {
      return false;
    }
    if (this.showChildren === !collapsed) {
      return Boolean(options.allowAlreadyCollapsed);
    }
    if (this.window) this.window.toggle(this.item, !collapsed);
    else {
      this.showChildren = !collapsed;
      this.states.expanded?.set(this.item, this.showChildren);
      etch.update(this);
    }
    return true;
  }

  writeAfterUpdate() {
    this.writeLineNumber();
    if (!this.window && this.item.children.length)
      this.states.expanded?.set(this.item, this.showChildren);
    if (this.refs.tree) {
      this.refs.tree.navigationTreeView = this;
    }
    // Incremental tracking owns these classes outside Etch. Reapply them after
    // a render even when the cached virtual class attribute has not changed.
    this.refs.tree?.classList.toggle("stack", this.item.stackCount > 0);
    this.refs.block?.classList.toggle("current", this.item.currentCount > 0);
    this.refs.block?.classList.toggle("visible", this.hasVisibleTrace());
  }
}

function getNavigationItemView(item) {
  return itemViews.get(item) ?? null;
}

module.exports = {
  NavigationItem,
  getNavigationItemView,
  categoryIsVisible,
  autoExpanded,
  hasVisibleDescendant,
};
