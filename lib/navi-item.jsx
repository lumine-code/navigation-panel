/** @jsx etch.dom */
const etch = require("@lumine-code/etch");

const itemViews = new WeakMap();

function categoryIsVisible(item, states) {
  if (!item.classList.length) return Boolean(states.standard);
  const category = ["info", "success", "warning", "error"].find((name) =>
    item.classList.includes(name),
  );
  return Boolean(states[category || "standard"]);
}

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
    else if (this.states.visibility === 2 || this.states.collapseWork === 2) {
      this.showChildren = this.computeAutoCollapseShow();
    } else {
      this.showChildren = Boolean(this.states.visibility);
    }
    etch.initialize(this);
    this.writeAfterUpdate();
  }

  update(props) {
    this.updateProps(props);
    if (this.states.visibility === 2 || this.states.collapseWork === 2) {
      this.showChildren = this.computeAutoCollapseShow();
    } else if (this.states.collapseWork !== null) {
      this.showChildren = Boolean(this.states.visibility);
    }
    return etch.update(this);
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
        return etch.update(this);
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
    if (!categoryIsVisible(this.item, this.states)) return <div />;

    let iconClass;
    if (this.item.children.length) {
      if (this.showChildren) {
        iconClass = " icon-chevron-down";
      } else {
        iconClass = " icon-chevron-right";
      }
    } else {
      iconClass = " icon-one-dot";
    }

    let naviList;
    if (!this.window && this.item.children.length && this.showChildren) {
      naviList = this.item.children.map((item) => {
        return (
          <NavigationItem
            item={item}
            key={item.id}
            skipNextScroll={this.skipNextScroll}
            states={this.states}
          />
        );
      });
    } else {
      naviList = "";
    }

    let stackClass = this.item.stackCount > 0 ? " stack" : "";
    let currentClass = this.item.currentCount > 0 ? " current" : "";

    let naviClass = this.item.classList.length ? " " + this.item.classList.join(" ") : "";

    return (
      <div class={"navigation-tree" + stackClass} ref="tree">
        <div class={"navigation-block" + naviClass + currentClass} ref="block">
          <div
            class={"navigation-icon navigation-state-icon" + iconClass}
            on={{ click: this.toggleNested }}
          />
          {this.item.display ? this.item.display : ""}
          {this.item.filterResult && this.item.badge != null ? (
            <span class="badge badge-flexible">{this.item.badge}</span>
          ) : this.item.filterRow !== null && this.item.filterRow !== undefined ? (
            <span class="badge badge-flexible">{this.item.filterRow + 1}</span>
          ) : (
            ""
          )}
          <div class="navigation-text" on={{ click: this.scrollToLine }}>
            {this.item.filterResult ? this.item.filterResult : this.item.text}
          </div>
        </div>
        {naviList}
      </div>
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
    this.showChildren = !collapsed;
    if (this.window) this.window.toggle(this.item, this.showChildren);
    else etch.update(this);
    return true;
  }

  writeAfterUpdate() {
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
