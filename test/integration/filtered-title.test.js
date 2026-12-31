const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const frame = () => new Promise(requestAnimationFrame);

describe("renaming filtered headings", () => {
  let tree, port, headers, opened;

  beforeEach(async () => {
    const pkg = await lumine.packages.activatePackage(path.resolve(__dirname, "../.."));
    tree = pkg.mainModule.getNavigationTree();
    tree.textWrap = true;
    tree.element.style.cssText = "width:190px;height:340px";
    port = tree.refs.navigationScroller;
    port.style.cssText = "position:relative;width:170px;height:260px;flex:none;overflow:auto";
    globalThis.attachToDOM(tree.element);
    assert.ok(port.clientHeight >= 250 && port.clientWidth > 100, "Sized viewport");
    opened = [];
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("navigation-panel");
  });

  const title = (id) => "Section " + String(id).padStart(4, "0") + " wrapped".repeat(7);

  async function prepare(count, matching = count) {
    headers = Array.from({ length: count }, (_, id) => ({
      id,
      startPoint: { row: id, column: 0 },
      text: id < matching ? title(id) : "Other",
      classList: [],
      children: [],
      currentCount: id === 0 ? 1 : 0,
      navigate: () => opened.push(id),
    }));
    await tree.update(headers, { instant: true });
    tree.refs.searchEditor.setText("sec");
    await waitForFrames(() => tree.searches?.length === matching && !tree.rowsSuspended, {
      description: "all filtered rows",
    });
    await frame();
    await frame();
  }

  function rename(id, text) {
    const item = headers[id];
    item.text = text;
    return tree.updateEditedHeaders(headers, [item], true, [], {
      instant: true,
      scrollBoundary: null,
    });
  }

  async function scrollTo(index) {
    const viewport = tree.headerWindow.viewport;
    const row = viewport.reveal(index);
    port.scrollTop = row.offsetTop + 4;
    await frame();
    await frame();
    await frame();
    const top = () => row.getBoundingClientRect().top - port.getBoundingClientRect().top;
    const initial = top();
    assert.ok(initial <= 0 && initial > -10 && row.offsetHeight > 40, "Wrapped anchor at the top");
    return (phase) => {
      assert.ok(row.isConnected, "Keep the original row " + phase);
      assert.ok(Math.abs(top() - initial) <= 1, `Anchor moved by ${top() - initial} px ${phase}`);
      assert.equal(port.querySelector(".panel-empty-state,.dock-loading,[inert]"), null);
    };
  }

  for (const count of [80, 500]) {
    it(`keeps the first wrapped row through a reorder, removal and resize with ${count} headers`, async () => {
      await prepare(count);
      // The panel must publish the right offset before browser anchoring or a scroll callback.
      port.style.overflowAnchor = "none";
      const index = 40;
      const element = (i) =>
        tree.headerWindow
          ? tree.headerWindow.viewport.reveal(i)
          : tree.getSelectableHeaderBlocks()[i].closest(".navigation-tree");
      const row = element(index);
      port.scrollTop += row.getBoundingClientRect().top - port.getBoundingClientRect().top + 4;
      await frame();
      await frame();
      const offset = () => row.getBoundingClientRect().top - port.getBoundingClientRect().top;
      const initial = offset();
      assert.ok(Math.abs(initial + 4) <= 1, "Top of the wrapped row is clipped");
      for (const text of [
        title(39) + " extra",
        "Other",
        title(39),
        "Section 0039" + " i      ".repeat(7),
      ]) {
        rename(39, text);
        for (let step = 0; step < 3; step++) {
          assert.ok(row.isConnected, "Keep the original row mounted");
          assert.ok(
            Math.abs(offset() - initial) <= 1,
            `Row moved by ${offset() - initial} px at step ${step}`,
          );
          assert.ok(!tree.rowsSuspended);
          if (!step) port.dispatchEvent(new Event("scroll"));
          await frame();
        }
      }
    });
  }

  it("preserves the first wrapped row while an offscreen match moves, disappears and returns", async (t) => {
    await prepare(5000);
    const check = await scrollTo(2400);
    const filter = t.mock.method(tree, "filter");
    const render = t.mock.method(tree, "render");
    const unchanged = tree.searches[2400];
    const score = t.mock.method(lumine.tools.fuzzyMatcher, "score");
    for (const [text, position] of [
      [title(100) + " additional text", 4999],
      ["Other", -1],
      [title(100), 100],
    ]) {
      rename(100, text);
      check("at publication");
      port.dispatchEvent(new Event("scroll"));
      check("during early scroll");
      for (let i = 0; i < 3; i++) {
        await frame();
        check("in frame " + i);
      }
      assert.equal(
        tree.searches.findIndex((row) => row.id === 100),
        position,
      );
      assert.ok(tree.searchByItem.get(headers[2400]) === unchanged, "Unchanged match identity");
    }
    assert.equal(score.mock.callCount(), 3);
    assert.equal(filter.mock.callCount(), 0);
    assert.equal(render.mock.callCount(), 0);
  });

  it("patches a visible title at the same rank and ignores a move of the anchor to the end", async (t) => {
    await prepare(500);
    const check = await scrollTo(320);
    const project = t.mock.method(tree.headerWindow, "project");
    const highlight = t.mock.method(tree, "highlightMatchesInElement");
    const text = title(320).replace("0320", "9876");
    rename(320, text);
    check("after an equal score");
    assert.equal(project.mock.callCount(), 0);
    assert.equal(highlight.mock.callCount(), 1);
    const row = tree.headerWindow.viewport.elementAt(320);
    assert.equal(row.querySelector(".navigation-text").textContent, text);
    assert.equal(row.querySelector(".character-match").textContent, "Sec");
    const offset = () =>
      tree.headerWindow.viewport.elementAt(320).getBoundingClientRect().top -
      port.getBoundingClientRect().top;
    const before = offset();
    rename(320, text + " extra");
    assert.equal(tree.searches.at(-1).id, 320);
    for (let i = 0; i < 3; i++) {
      assert.ok(
        Math.abs(offset() - before) <= 1,
        "The next result fills exactly the vacated position",
      );
      assert.equal(tree.headerWindow.viewport.items[320].item.id, 321);
      await frame();
    }
  });

  it("keeps the window and selection through 201 to 200 hits and back", async () => {
    await prepare(240, 201);
    const window = tree.headerWindow;
    tree.selectAdjacentHeader(1);
    const selected = port.querySelector(".selected");
    assert.ok(selected);
    for (const text of ["Other", title(200)]) {
      rename(200, text);
      assert.ok(tree.headerWindow === window, "Retain the window across the threshold");
      assert.ok(port.querySelector(".selected") === selected, "Keep the selected row");
      assert.ok(window.viewport.mounted.size < 100, "Bound retained rows");
    }
    tree.openSelectedHeader();
    assert.deepEqual(opened, [1]);
    rename(1, "Other");
    assert.equal(port.querySelector(".selected"), null);
    assert.equal(tree.selectedNavigationKey, null);
  });

  it("uses the latest title if the query changes before the previous search commits", async () => {
    await prepare(500);
    const old = port.querySelector(".navigation-text");
    tree.refs.searchEditor.setText("fresh");
    const update = rename(350, "Fresh title");
    old.click();
    tree.openSelectedHeader();
    assert.deepEqual(opened, []);
    assert.ok(port.contains(old), "Keep the last paint during the pending search");
    await update;
    assert.equal(port.querySelector(".character-match")?.textContent, "Fresh");
    assert.deepEqual(
      tree.searches.map((row) => row.id),
      [350],
    );
    tree.openSelectedHeader();
    assert.deepEqual(opened, [350]);
  });

  it("keeps the first visible match still when a preceding title wraps differently", async () => {
    await prepare(500);
    const check = await scrollTo(300);
    const above = tree.headerWindow.viewport.elementAt(299);
    const height = above.offsetHeight;
    rename(299, "Section 0299" + " i      ".repeat(7));
    assert.ok(above.offsetHeight < height, "The preceding label shrank");
    assert.equal(tree.searches[299].id, 299);
    check("after wrapping");
    port.dispatchEvent(new Event("scroll"));
    check("before the resize delivery");
    for (let i = 0; i < 3; i++) {
      await frame();
      check("after resize " + i);
    }
  });

  it("preserves the selected action when its result changes rank and discards an empty selection", async () => {
    await prepare(250, 2);
    tree.selectAdjacentHeader(1);
    const selected = port.querySelector(".selected");
    rename(1, "Sec");
    assert.ok(port.querySelector(".selected") === selected, "The edited match stays selected");
    assert.equal(selected.dataset.index, "0");
    tree.openSelectedHeader();
    assert.deepEqual(opened, [1]);
    rename(0, "Other");
    rename(1, "Absent");
    assert.equal(tree.searches.length, 0);
    assert.ok(port.querySelector(".panel-empty-state"));
    tree.openSelectedHeader();
    assert.deepEqual(opened, [1]);
    rename(88, "Section");
    tree.openSelectedHeader();
    assert.deepEqual(opened, [1, 88]);
  });
});
