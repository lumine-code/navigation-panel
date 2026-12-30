const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const frame = () => new Promise(requestAnimationFrame);

describe("structural edits in the navigation panel", () => {
  let main, tree, editor, buffer, outline, port;

  beforeEach(async () => {
    const workspace = lumine.workspace.getElement();
    workspace.style.cssText = "width:1100px;height:520px";
    globalThis.attachToDOM(workspace);
    main = (await lumine.packages.activatePackage(path.resolve(__dirname, "../.."))).mainModule;
    await (
      await lumine.packages.activatePackage("language-javascript")
    ).resourceLoadPromise;
    lumine.config.set("navigation-panel.panel.textWrap", true);
    lumine.config.set("navigation-panel.panel.visibility", 1);
    editor = await lumine.workspace.open();
    buffer = editor.getBuffer();
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.js"));
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("navigation-panel");
    editor.destroy();
  });

  async function setup(count, query) {
    const rows = Array.from(
      { length: count },
      (_, i) => "//$// Section " + String(i).padStart(4, "0") + " with a wrapped title",
    );
    editor.setText(rows.join("\n"));
    editor.setCursorBufferPosition([10, 8]);
    await editor.whenGrammarSettled();
    tree = main.open({ focus: false });
    port = tree.refs.navigationScroller;
    port.style.cssText = "position:relative;width:170px;height:220px;flex:none;overflow:auto";
    await waitForFrames(
      () => main.headers?.length === count && !tree.initializing && !tree.pendingView,
      { description: "first complete hierarchy" },
    );
    outline = main.builtinEditorAdapter.activeObserver.outline;
    if (query) {
      tree.refs.searchEditor.setText(query);
      await waitForFrames(() => tree.searches?.length === count && !tree.rowsSuspended, {
        description: "ranked sections",
      });
    }
    await frame();
    await frame();
    assert.ok(port.clientHeight >= 200 && port.scrollHeight > 2000, "Scrollable panel");
  }

  async function edit(change) {
    change();
    outline.request();
    await waitForFrames(
      () =>
        main.editorSnapshot?.revision === buffer.getTextRevision() &&
        !tree.ranking &&
        !tree.pendingView,
      { description: "commit the changed hierarchy" },
    );
  }

  const first = () => {
    const top = port.getBoundingClientRect().top + port.clientTop;
    const block = tree
      .getSelectableHeaderBlocks()
      .find((el) => el.getBoundingClientRect().bottom > top + 1);
    assert.ok(block, "No blank frame");
    return {
      block,
      text: block.querySelector(".navigation-text").textContent,
      inset: top - block.getBoundingClientRect().top,
    };
  };

  async function position() {
    port.scrollTop = port.scrollHeight * 0.71;
    for (let i = 0; i < 4; i++) await frame();
    const anchor = first();
    port.scrollTop += 5 - anchor.inset;
    await frame();
    await frame();
    assert.ok(port.scrollTop > 1000, "Manual scroll away from the editor cursor");
    return first();
  }

  function check(anchor, sameBlock = true) {
    assert.ok(!tree.rowsSuspended && !port.querySelector(".panel-empty-state,.dock-loading"));
    const row = first();
    assert.equal(row.text, anchor.text);
    assert.ok(Math.abs(row.inset - anchor.inset) <= 1, `Inset ${anchor.inset} became ${row.inset}`);
    if (sameBlock) assert.ok(row.block === anchor.block, "Retain the mounted block");
    return row;
  }

  for (const query of ["", "section"]) {
    it(`keeps the first wrapped row through insert, remove and reparent with query "${query}"`, async (t) => {
      await setup(512, query);
      const anchor = await position();
      const filter = t.mock.method(tree, "filter");
      const render = t.mock.method(tree, "render");
      const highlight = t.mock.method(tree, "highlightMatchesInElement");
      const project = t.mock.method(tree.headerWindow, "project");
      const before = main.headers.slice();
      const result = tree.searches?.[10];
      let publications = 0;
      const subscription = main.onDidUpdateHeaders(() => {
        if (main.editorSnapshot.revision !== buffer.getTextRevision()) return;
        check(anchor);
        publications++;
      });
      try {
        for (const [change, count, row, depth] of [
          [() => buffer.insert([10, 0], buffer.lineForRow(10) + "\n"), 513, 11, 1],
          [
            () =>
              buffer.delete([
                [10, 0],
                [11, 0],
              ]),
            512,
            10,
            1,
          ],
          [() => buffer.insert([10, 3], "$"), 512, 10, 2],
          [() => buffer.undo(), 512, 10, 1],
        ]) {
          await edit(change);
          port.dispatchEvent(new Event("scroll"));
          for (let i = 0; i < 3; i++) {
            check(anchor);
            await frame();
          }
          const flat = main.getFlattenHeaders();
          assert.equal(new Set(flat.map((item) => item.id)).size, count);
          assert.ok(flat[row] === before[10], "The original heading keeps its identity");
          assert.equal(flat[row].startPoint.row, row);
          assert.equal(flat[row].revel, depth);
          assert.equal(flat[row].currentCount, 1);
          assert.equal(flat[9].stackCount, depth - 1);
          if (query) {
            assert.ok(tree.searchByItem.get(flat[row]) === result, "Keep the original match");
            assert.equal(result.filterRow, row);
            const index = Number(anchor.block.dataset.index);
            assert.equal(anchor.block.querySelector(".badge").textContent, String(index + 1));
          }
        }
        assert.ok(publications >= 4, "Rows are ready at publication");
        assert.equal(filter.mock.callCount(), 0);
        assert.equal(render.mock.callCount(), 0);
        assert.equal(project.mock.callCount(), query ? 2 : 4, "A flat search ignores reparenting");
        assert.equal(highlight.mock.callCount(), 0, "Shift badges without redoing the highlights");
      } finally {
        subscription.dispose();
      }
    });
  }

  it("preserves the first row as the nested tree crosses the windowing threshold", async () => {
    await setup(199);
    const anchor = await position();
    await edit(() => buffer.insert([3, 0], "//$// A\n"));
    check(anchor);
    await edit(() => buffer.insert([3, 0], "//$// B\n"));
    assert.ok(tree.headerWindow);
    const windowed = check(anchor, false);
    await frame();
    await edit(() =>
      buffer.delete([
        [3, 0],
        [5, 0],
      ]),
    );
    for (let i = 0; i < 3; i++) {
      check(windowed);
      await frame();
    }
  });

  for (const count of [96, 512]) {
    it(`keeps a manually collapsed branch when its parent changes in ${count} headings`, async () => {
      await setup(count);
      const { getNavigationItemView } = require("../../lib/navi-item");
      const branch = main.headers[10];
      const child = main.headers[11];
      await edit(() => buffer.insert([11, 3], "$$"));
      assert.ok(branch.children[0] === child, "Move the existing child");
      const view = getNavigationItemView(branch);
      assert.ok(view.setCollapsed(true));
      await lumine.views.getNextUpdatePromise();
      await edit(() => buffer.insert([10, 3], "$"));
      assert.ok(main.headers[9].children[0] === branch, "Attach to the preceding root");
      const nested = getNavigationItemView(branch);
      assert.ok(nested.refs.block.querySelector(".icon-chevron-right"));
      assert.ok(!getNavigationItemView(child), "The child stays hidden");
      if (tree.headerWindow) {
        assert.ok(view === nested, "Reuse the reparented block");
        assert.equal(nested.element.getAttribute("aria-level"), "2");
        assert.equal(nested.element.getAttribute("aria-expanded"), "false");
      }
      await edit(() => buffer.undo());
      assert.ok(main.headers[10] === branch, "Restore the original root");
      assert.equal(getNavigationItemView(branch).showChildren, false);
      assert.ok(!getNavigationItemView(child));
    });
  }

  it("publishes only the final projection when returning to a hidden dock", async (t) => {
    await setup(512, "section");
    const anchor = await position();
    const dock = lumine.workspace.paneContainerForItem(tree);
    const project = t.mock.method(tree.headerWindow, "project");
    dock.hide();
    await frame();
    await edit(() => buffer.insert([25, 0], "//$// Section A\n"));
    await edit(() => buffer.insert([25, 0], "//$// Section B\n"));
    assert.equal(project.mock.callCount(), 0);
    dock.show();
    for (let i = 0; i < 4; i++) {
      await frame();
      check(anchor);
    }
    assert.equal(tree.searches.length, 514);
    assert.equal(project.mock.callCount(), 1);
  });

  it("opens the selected result at its translated position and drops a removed selection", async () => {
    await setup(512, "section");
    tree.focusHeaderList();
    const command = (name) => lumine.commands.dispatch(port, "navigation-panel:" + name);
    command("select-next-header");
    const key = tree.selectedNavigationKey;
    const selected = port.querySelector(".selected");
    const old = tree.searches[tree.selectedNavigationIndex].sourceItem;
    await edit(() => buffer.insert([3, 0], "//$// Section 0003 with a wrapped title\n"));
    assert.equal(tree.selectedNavigationKey, key);
    assert.ok(
      selected && port.querySelector(".selected") === selected,
      "Retain keyboard selection",
    );
    assert.ok(
      tree.searches[tree.selectedNavigationIndex].sourceItem === old,
      "Keep the action target",
    );
    command("open-selected-header");
    await waitForFrames(() => editor.getCursorBufferPosition().row === old.startPoint.row, {
      description: "navigate after workspace.open resolves",
    });
    tree.focusHeaderList();
    command("select-next-header");
    const row = tree.searches[tree.selectedNavigationIndex].filterRow;
    await edit(() =>
      buffer.delete([
        [row, 0],
        [row + 1, 0],
      ]),
    );
    assert.equal(tree.selectedNavigationKey, null);
    assert.ok(!port.querySelector(".selected"), "Do not transfer selection to the next row");
  });
});
