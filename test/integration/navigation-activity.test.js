const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("Navigation Panel command activity", () => {
  let tree, controller, headers, reveal;

  beforeEach(async (t) => {
    const media = window.matchMedia.bind(window);
    const motion = media("(prefers-reduced-motion: reduce)");
    Object.defineProperty(motion, "matches", { value: false });
    t.mock.method(window, "matchMedia", (query) =>
      query === motion.media ? motion : media(query),
    );
    const main = (await lumine.packages.activatePackage(path.join(__dirname, "../.."))).mainModule;
    tree = main.getNavigationTree();
    tree.element.style.cssText = "position:absolute;left:20px;top:20px;width:280px;height:240px";
    tree.refs.navigationScroller.style.cssText = "height:180px;flex:none;overflow:auto";
    globalThis.attachToDOM(tree.element);
    headers = Array.from({ length: 30 }, (_, index) => ({
      id: `activity-${index}`,
      text: `Section ${index}`,
      level: 1,
      classList: [],
      startPoint: { row: index, column: 0 },
      children: [],
    }));
    await tree.update(headers, { instant: true });
    controller = lumine.scrollbars.attach(tree.refs.navigationScroller, {
      kind: "panel",
      layout: "overlay",
      policy: "hover",
    });
    await globalThis.waitForFrames(
      () =>
        controller.publicGeometry?.layout === "overlay" &&
        controller.publicGeometry.canScrollVertically &&
        controller.activity &&
        !controller.manager.pending &&
        !controller.manager.writeRequest &&
        !controller.manager.dirty.size,
      { description: "Navigation Panel transient overlay" },
    );
    controller.activity.clear();
    reveal = t.mock.method(lumine.scrollbars, "reveal");
  });

  afterEach(async () => {
    const element = tree?.element;
    controller?.dispose();
    await lumine.packages.deactivatePackage("navigation-panel");
    element?.remove();
  });

  function selectVisibleLeaf() {
    const blocks = tree.getSelectableHeaderBlocks();
    tree.navigationSelectionActive = true;
    tree.setSelectedHeaderBlock(blocks[1]);
    return blocks;
  }

  it("keeps the scroll commands bound when the incomplete outline warning changes", async () => {
    lumine.config.set("core.smoothScrolling", false);
    const scroller = tree.refs.navigationScroller;
    const incomplete = headers.slice();
    incomplete.outlineStatus = { complete: false, omittedRows: 1 };
    for (const outline of [incomplete, headers]) {
      await tree.update(outline, { synchronous: true });
      assert.equal(tree.refs.navigationScroller, scroller);
      scroller.scrollTop = 0;
      await lumine.commands.dispatch(scroller, "core:scroll-down");
      assert.ok(scroller.scrollTop > 0);
    }
  });

  it("stops a pending step when the next selected header is already visible", async () => {
    lumine.config.set("core.smoothScrolling", true);
    const blocks = selectVisibleLeaf();
    const scroller = tree.refs.navigationScroller;
    lumine.commands.dispatch(scroller, "core:scroll-down");
    const finished = tree.scrollNavigation.finished;
    assert.equal(tree.scrollNavigation.active, true);
    lumine.commands.dispatch(scroller, "navigation-panel:select-next-header");
    assert.equal(tree.scrollNavigation.active, false);
    await finished;
    assert.equal(tree.getVisibleSelectedHeaderBlock(), blocks[2]);
    assert.equal(scroller.scrollTop, 0);
  });

  it("retires a pending scroll step before changing source", async () => {
    lumine.config.set("core.smoothScrolling", true);
    const scroller = tree.refs.navigationScroller;
    lumine.commands.dispatch(scroller, "core:scroll-down");
    const finished = tree.scrollNavigation.finished;
    assert.equal(tree.scrollNavigation.active, true);
    tree.resetSource();
    assert.equal(tree.scrollNavigation.active, false);
    await finished;
    assert.equal(scroller.scrollTop, 0);
  });

  it("reveals its overlay when the next selected row is already visible", () => {
    const blocks = selectVisibleLeaf();
    const scroller = tree.refs.navigationScroller;
    const before = scroller.scrollTop;
    const bounds = scroller.getBoundingClientRect();
    const target = blocks[2].getBoundingClientRect();
    assert.ok(target.top >= bounds.top);
    assert.ok(target.bottom <= bounds.bottom);
    assert.equal(controller.activity.active, false);
    lumine.commands.dispatch(scroller, "navigation-panel:select-next-header");
    assert.equal(tree.getVisibleSelectedHeaderBlock(), blocks[2]);
    assert.equal(scroller.scrollTop, before);
    assert.deepEqual(globalThis.callArgs(reveal), [[scroller]]);
    assert.equal(controller.activity.active, true);
  });

  for (const direction of ["collapse", "expand"]) {
    it(`reveals a handled ${direction} command on a leaf with no scroll or tree change`, () => {
      const blocks = selectVisibleLeaf();
      const scroller = tree.refs.navigationScroller;
      const before = scroller.scrollTop;
      lumine.commands.dispatch(scroller, `navigation-panel:${direction}-selected-header`);
      assert.deepEqual(tree.getSelectableHeaderBlocks(), blocks);
      assert.equal(scroller.scrollTop, before);
      assert.deepEqual(globalThis.callArgs(reveal), [[scroller]]);
      assert.equal(controller.activity.active, true);
    });
  }

  for (const [command, method] of [
    ["open-selected-header", "openSelectedHeader"],
    ["open-selected-header-clear-search", "openSelectedHeader"],
    ["open-selected-header-add-cursor", "openSelectedHeader"],
    ["clear", "clearQuery"],
  ]) {
    it(`reports handled ${command} through its command boundary`, (t) => {
      const handler = t.mock.method(tree, method, () => {});
      lumine.commands.dispatch(tree.refs.navigationScroller, `navigation-panel:${command}`);
      assert.equal(handler.mock.callCount(), 1);
      assert.deepEqual(globalThis.callArgs(reveal), [[tree.refs.navigationScroller]]);
      assert.equal(controller.activity.active, true);
    });
  }

  it("keeps switching focus between the search field and header list quiet", async () => {
    tree.searchBar = true;
    await tree.update(headers, { instant: true });
    tree.focusHeaderList();
    await lumine.commands.dispatch(
      tree.refs.navigationScroller,
      "navigation-panel:toggle-search-focus",
    );
    assert.equal(tree.refs.searchEditor.element.contains(document.activeElement), true);
    await lumine.commands.dispatch(
      tree.refs.searchEditor.element,
      "navigation-panel:toggle-search-focus",
    );
    assert.equal(document.activeElement, tree.refs.navigationScroller);
    assert.equal(reveal.mock.callCount(), 0);
    assert.equal(controller.activity.active, false);
  });

  it("does not turn ordinary search typing or a non-navigation command into activity", async () => {
    tree.focusSearch();
    tree.refs.searchEditor.setText("Section");
    tree.refs.searchEditor.element.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", bubbles: true }),
    );
    lumine.commands.dispatch(tree.element, "navigation-panel:search-bar-toggle");
    await tree.update(headers);
    assert.equal(reveal.mock.callCount(), 0);
    assert.equal(controller.activity.active, false);
  });

  it("keeps automatic header tracking and selection restoration quiet", () => {
    const blocks = tree.getSelectableHeaderBlocks();
    blocks[2].classList.add("current");
    const before = tree.refs.navigationScroller.scrollTop;
    tree.scrollToCurrent();
    tree.restoreSelectedHeaderAtIndex();
    assert.equal(tree.refs.navigationScroller.scrollTop, before);
    assert.equal(reveal.mock.callCount(), 0);
    assert.equal(controller.activity.active, false);
  });

  it("ignores an unmatched navigation command outside the panel", () => {
    lumine.commands.dispatch(document.body, "navigation-panel:select-next-header");
    assert.equal(reveal.mock.callCount(), 0);
    assert.equal(controller.activity.active, false);
  });
});
