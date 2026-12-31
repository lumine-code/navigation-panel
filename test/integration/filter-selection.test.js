const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("keyboard selection across navigation filters", () => {
  let main, tree, port, input, opened;

  beforeEach(async () => {
    main = (await lumine.packages.activatePackage(path.resolve(__dirname, "../.."))).mainModule;
    tree = main.getNavigationTree();
    tree.element.style.cssText = "width:190px;height:260px";
    tree.visibility = 1;
    tree.textWrap = true;
    port = tree.refs.navigationScroller;
    port.style.cssText = "position:relative;width:170px;height:180px;flex:none;overflow:auto";
    input = tree.refs.searchEditor;
    globalThis.attachToDOM(tree.element);
    assert.ok(port.clientHeight >= 170 && port.clientWidth > 100, "Sized list");
    opened = [];
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("navigation-panel");
  });

  function item(id, text, children = []) {
    return {
      id,
      text,
      classList: [],
      children,
      navigate: () => opened.push(id),
    };
  }

  function outline(count) {
    const rows = Array.from({ length: count }, (_, i) =>
      item(i, "Section " + i + " wrapped title".repeat(4)),
    );
    rows[0].currentCount = 1;
    return rows;
  }

  function command(name) {
    lumine.commands.dispatch(port, "navigation-panel:" + name);
  }

  const selected = () => port.querySelector(".navigation-block.selected");

  it("uses idle time after a focused list receives headings and stops on focus loss", async (t) => {
    const prepare = t.mock.method(lumine.tools.fuzzyMatcher, "setCandidates");
    const idle = t.mock.method(window, "requestIdleCallback", () => 1);
    const cancel = t.mock.method(window, "cancelIdleCallback", () => {});
    try {
      tree.focusHeaderList();
      assert.ok(document.activeElement === port, "List has focus before the outline arrives");
      await tree.update(outline(500), { instant: true, synchronous: true });
      assert.equal(prepare.mock.callCount(), 0, "Opening the list does no search work");
      assert.ok(tree.preparation, "Idle preparation scheduled");
      let budget = 1;
      idle.mock.calls.at(-1).arguments[0]({ timeRemaining: () => budget-- });
      assert.equal(prepare.mock.callCount(), 1);
      const late = idle.mock.calls.at(-1).arguments[0];
      port.blur();
      assert.ok(cancel.mock.callCount() > 0);
      late({ timeRemaining: () => 5 });
      assert.equal(prepare.mock.callCount(), 1);
      assert.equal(tree.preparation, null);
    } finally {
      idle.mock.restore();
      cancel.mock.restore();
    }
  });

  async function selectResult(rows) {
    await tree.update(rows, { instant: true });
    tree.focusSearch();
    input.setText("unique");
    await waitForFrames(() => tree.searches?.length === 1 && !tree.rowsSuspended, {
      description: "single filtered result",
    });
    command("select-next-header");
    assert.equal(selected()?.querySelector(".navigation-text").textContent, "Unique");
    assert.ok(document.activeElement === port, "Selection focuses the list");
  }

  it("reveals the filtered result directly in the first full window and opens that item", async () => {
    const rows = outline(5000);
    rows[4300].text = "Unique";
    await selectResult(rows);
    const mounted = [];
    const observer = new MutationObserver((records) => {
      for (const { addedNodes } of records) {
        for (const node of addedNodes) {
          const block = node.querySelector?.(".navigation-block");
          if (block) mounted.push(Number(block.dataset.index));
        }
      }
    });
    observer.observe(port, { subtree: true, childList: true });
    try {
      command("clear");
      await lumine.views.getNextUpdatePromise();
      let offset;
      for (let frame = 0; frame < 4; frame++) {
        const row = selected();
        assert.equal(row?.dataset.index, "4300", `Selected heading in frame ${frame}`);
        const top = row.getBoundingClientRect().top - port.getBoundingClientRect().top;
        assert.ok(top >= 0 && top < port.clientHeight, `Visible selection at ${top}`);
        offset ??= top;
        assert.equal(top, offset, `Stable selection in frame ${frame}`);
        assert.ok(document.activeElement === port, "Escape keeps focus on the list");
        if (frame === 0) port.dispatchEvent(new Event("scroll"));
        await new Promise(requestAnimationFrame);
      }
      assert.ok(mounted.length > 0 && mounted.length < 100, "Bound inserted rows");
      assert.ok(
        mounted.every((index) => index > 4200),
        "No intermediate window at the start",
      );
      command("open-selected-header");
      assert.deepEqual(opened, [4300]);
    } finally {
      observer.disconnect();
    }
  });

  for (const count of [12, 500]) {
    it(`opens only the selected branch after filtering a collapsed outline with ${count} groups`, async () => {
      tree.visibility = 0;
      const rows = outline(count);
      rows[0].children = [item("other", "Other child")];
      rows[count - 1].children = [item("group", "Group", [item("chosen", "Unique")])];
      await selectResult(rows);
      command("clear");
      await waitForFrames(() => !tree.searches && !tree.rowsSuspended, {
        description: "restored nested selection",
      });
      assert.equal(selected()?.textContent.trim(), "Unique");
      assert.ok(!port.textContent.includes("Other child"));
      command("open-selected-header");
      assert.deepEqual(opened, ["chosen"]);
    });
  }

  for (const count of [40, 500]) {
    it(`keeps a manually folded branch after a matching filter is cleared with ${count} rows`, async () => {
      const rows = outline(count);
      rows[0].children = [item("child", "Nested")];
      await tree.update(rows, { instant: true });
      const toggle = port.querySelector(".navigation-state-icon");
      toggle.click();
      await lumine.views.getNextUpdatePromise();
      assert.ok(!port.textContent.includes("Nested"));
      input.setText("section");
      await waitForFrames(() => tree.searches?.length === count && !tree.rowsSuspended, {
        description: "all parent headings",
      });
      input.setText("");
      await waitForFrames(() => !tree.searches && !tree.rowsSuspended, {
        description: "manual hierarchy restored",
      });
      assert.ok(!port.textContent.includes("Nested"), "Keep the branch folded");
      assert.ok(
        port.querySelector(".navigation-state-icon").classList.contains("icon-chevron-right"),
      );
    });
  }

  it("lets a wheel gesture cancel the pending reveal while retaining the keyboard selection", async () => {
    const rows = outline(500);
    rows[0].currentCount = 0;
    rows[200].currentCount = 1;
    rows[400].text = "Unique";
    await selectResult(rows);
    command("clear");
    port.dispatchEvent(new WheelEvent("wheel"));
    await lumine.views.getNextUpdatePromise();
    for (let frame = 0; frame < 3; frame++) {
      assert.equal(port.scrollTop, 0, `No delayed reveal in frame ${frame}`);
      assert.equal(selected()?.dataset.index, "400");
      await new Promise(requestAnimationFrame);
    }
    command("clear");
    await waitForFrames(
      () => {
        const top = selected().getBoundingClientRect().top - port.getBoundingClientRect().top;
        return top >= 0 && top < port.clientHeight;
      },
      { description: "explicit reveal after wheel takeover" },
    );
  });

  it("cancels the old selection when the next document reuses its ID before Escape paints", async () => {
    const rows = outline(500);
    rows[400].text = "Unique";
    await selectResult(rows);
    command("clear");
    main.unsubscribe();
    const replacement = outline(500);
    await tree.update(replacement, { instant: true });
    await new Promise(requestAnimationFrame);
    assert.ok(!selected(), "No selection inherited from another document");
    assert.equal(port.scrollTop, 0);
    command("open-selected-header");
    assert.deepEqual(opened, [0]);
  });

  it("allows an explicit focus-current command to reclaim the list", async (t) => {
    lumine.config.set("core.smoothScrolling", false);
    t.after(() => lumine.config.unset("core.smoothScrolling"));
    const rows = outline(500);
    rows[400].text = "Unique";
    await selectResult(rows);
    command("clear");
    await lumine.views.getNextUpdatePromise();
    assert.ok(port.scrollTop > 1000, "Returned to the selected result");
    command("focus-current");
    await lumine.views.getNextUpdatePromise();
    assert.equal(port.scrollTop, 0);
    assert.ok(!selected(), "Focus-current releases the previous result");
    command("open-selected-header");
    assert.deepEqual(opened, [0]);
  });

  it("drops a removed selection instead of opening the old index after an empty search", async () => {
    const rows = outline(500);
    rows[400].text = "Unique";
    await selectResult(rows);
    input.setText("missing");
    await waitForFrames(() => port.querySelector(".panel-empty-state"), {
      description: "empty search",
    });
    command("open-selected-header");
    assert.deepEqual(opened, []);
    command("clear");
    await waitForFrames(() => !tree.searches && !tree.rowsSuspended, {
      description: "empty search cleared",
    });
    assert.ok(!selected(), "No obsolete keyboard selection");
    command("open-selected-header");
    assert.deepEqual(opened, [0]);
  });
});
