const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { Disposable } = require("lumine");

describe("adapter outline initialization", () => {
  let main, tree, scroller, leases, items, animate;

  beforeEach(async (t) => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage(path.resolve(__dirname, "../.."))).mainModule;
    tree = main.getNavigationTree();
    attachTree(t);
    const media = window.matchMedia.bind(window);
    t.mock.method(window, "matchMedia", (query) =>
      query === "(prefers-reduced-motion: reduce)" ? { matches: false } : media(query),
    );
    leases = [];
    items = [];
  });

  function attachTree(t) {
    tree.visibility = 1;
    globalThis.attachToDOM(tree.element);
    tree.element.style.cssText = "height: 240px; width: 320px;";
    scroller = tree.refs.navigationScroller;
    scroller.style.cssText =
      "position: relative; display: block; flex: none; height: 180px; overflow: auto;";
    animate = t.mock.method(tree, "animateScrollTo");
  }

  afterEach(async (t) => {
    // Closing a pane item schedules work on the workspace's own clock.
    t.mock.timers.reset();
    for (const lease of leases) lease.dispose();
    await lumine.packages.deactivatePackage("navigation-panel");
    for (const item of items)
      await lumine.workspace.paneForItem(item)?.destroyItem(item, { force: true });
  });

  function headers(current = -1, nested = false, prefix = "Section", count = 90) {
    return Array.from({ length: count }, (_, index) => ({
      id: `${prefix}-${index}`,
      text: `${prefix} ${index}`,
      level: 1,
      currentCount: !nested && index === current ? 1 : 0,
      stackCount: index === current ? 1 : 0,
      children: nested
        ? [
            {
              id: `${prefix}-${index}-child`,
              text: `${prefix} ${index} child`,
              level: 2,
              stackCount: index === current ? 1 : 0,
              children: [
                {
                  id: `${prefix}-${index}-leaf`,
                  text: `${prefix} ${index} leaf`,
                  level: 3,
                  currentCount: index === current ? 1 : 0,
                  stackCount: index === current ? 1 : 0,
                  children: [],
                },
              ],
            },
          ]
        : [],
    }));
  }

  function attach(t, initialHeaders, options = {}) {
    const item = {
      element: document.createElement("div"),
      getTitle: () => "Adapter document",
      canCopy: () => false,
    };
    let publish;
    const stopped = t.mock.fn();
    const navigateTo = t.mock.fn();
    leases.push(
      main.consumeNavigationAdapter({
        handlesItem: (candidate) => candidate === item,
        observeHeaders: (_item, callback) => {
          publish = callback;
          callback(initialHeaders, options);
          return new Disposable(stopped);
        },
        navigateTo,
      }),
    );
    items.push(item);
    const pane = lumine.workspace.getCenter().getActivePane();
    pane.addItem(item);
    pane.activateItem(item);
    return { stopped, navigateTo, publish: (next, props) => publish(next, props) };
  }

  async function settle() {
    await new Promise((resolve) => lumine.views.updateDocument(resolve));
    await flushMicrotasks();
    await new Promise(requestAnimationFrame);
    await new Promise((resolve) => lumine.views.updateDocument(resolve));
    await flushMicrotasks();
  }

  function expectCurrentRevealed(text) {
    const current = scroller.querySelector(".navigation-block.current");
    assert.equal(current?.textContent.trim(), text);
    assert.ok(scroller.scrollTop > 0);
    const top = current.offsetTop - scroller.scrollTop;
    assert.ok(top >= scroller.clientHeight * 0.15 - 1, `${text} at ${top}`);
    assert.ok(top <= scroller.clientHeight * 0.85 + 1, `${text} at ${top}`);
  }

  it("keeps the first wrapped row and its offset on every frame of a distant edit", async (t) => {
    tree.textWrap = true;
    scroller.style.width = "180px";
    const outline = headers(-1, false, "Section", 5000);
    for (const [index, item] of outline.entries())
      item.text += " long title".repeat(4 + (index % 5));
    const source = attach(t, outline);
    await settle();
    assert.ok(scroller.clientHeight >= 170 && scroller.clientWidth > 100);
    for (const top of [12000, 36000, 78000]) {
      scroller.scrollTop = top;
      await settle();
    }
    const anchor = () => {
      const top = scroller.getBoundingClientRect().top;
      const block = [...scroller.querySelectorAll(".navigation-block")].find(
        (node) => node.getBoundingClientRect().bottom > top,
      );
      assert.ok(block, "No rows in the scroll window");
      const rect = block.getBoundingClientRect();
      assert.ok(rect.top <= top + 1 && rect.height > 30, "Wrapped row covers the top edge");
      return { block, offset: rect.top - top };
    };
    const before = anchor();
    const index = Number(before.block.dataset.index);
    assert.ok(index > 1000 && index < 4900);
    const mount = t.mock.method(tree.headerWindow, "mount");
    const replacement = outline.slice();
    replacement[0] = { ...outline[0], text: "Renamed outside the viewport" };
    source.publish(replacement, { instant: null });
    for (let frame = 0; frame < 4; frame++) {
      await new Promise(requestAnimationFrame);
      const current = anchor();
      assert.ok(current.block === before.block, `Retain the same visible row in frame ${frame}`);
      assert.equal(current.offset, before.offset);
      assert.equal(scroller.querySelector(".dock-loading, .panel-empty-state"), null);
    }
    assert.equal(mount.mock.callCount(), 0);
    before.block.querySelector(".navigation-text").click();
    assert.ok(
      source.navigateTo.mock.calls.at(-1).arguments[1] === main.headers[index],
      "The retained row navigates with its new header",
    );
  });

  it("ranks only the last search, highlights mounted rows and tracks individual results", async (t) => {
    const source = attach(t, headers(-1, false, "Section", 5000));
    await settle();
    const prepare = t.mock.method(lumine.tools.fuzzyMatcher, "setCandidates");
    const highlight = t.mock.method(tree, "highlightMatchesInElement");
    const filter = t.mock.method(tree, "filter");
    const editor = tree.refs.searchEditor;
    editor.setText("missing");
    editor.setText("sec");
    await waitForFrames(() => tree.searches?.length === 5000 && !tree.rowsSuspended, {
      description: "last search across all candidate pages",
    });
    assert.equal(filter.mock.callCount(), 1);
    assert.equal(tree.searches.length, 5000);
    assert.ok(highlight.mock.callCount() > 0 && highlight.mock.callCount() < 100);
    const first = scroller.querySelector(".navigation-block");
    assert.equal(first.querySelector(".character-match").textContent, "Sec");
    const sizes = prepare.mock.calls.map(({ arguments: [items] }) => items.length);
    assert.ok(
      sizes.reduce((a, b) => a + b) < 50,
      "Consecutive numbered titles share one candidate per run and page",
    );
    assert.ok(Math.max(...sizes) <= 256, "Bound the synchronous preparation");
    editor.setText("section");
    await waitForFrames(() => !tree.rowsSuspended, { description: "refined search ready" });
    assert.equal(prepare.mock.callCount(), sizes.length);
    assert.ok(first === scroller.querySelector(".navigation-block"), "Retain the first match");
    assert.equal(first.querySelector(".character-match").textContent, "Section");
    const untouched = t.mock.fn(() => main.headers[2000]);
    Object.defineProperty(tree.searches[2000], "sourceItem", { get: untouched });
    source.publish(null, {
      instant: true,
      stateChanges: [{ path: [4300], currentCount: 1, stackCount: 1 }],
    });
    assert.equal(untouched.mock.callCount(), 0);
    assert.equal(filter.mock.callCount(), 2);
    await settle();
    assert.equal(scroller.querySelector(".current .navigation-text")?.textContent, "Section 4300");
    assert.equal(scroller.querySelector(".current .character-match")?.textContent, "Section");
    assert.ok(highlight.mock.callCount() < 200);
  });

  it("reuses prepared titles after clearing the query and only prepares the renamed page", async (t) => {
    const outline = headers(-1, false, "Section", 1000);
    const source = attach(t, outline);
    await settle();
    const prepare = t.mock.method(lumine.tools.fuzzyMatcher, "setCandidates");
    const editor = tree.refs.searchEditor;
    editor.setText("section");
    await waitForFrames(() => tree.searches?.length === 1000);
    prepare.mock.resetCalls();
    editor.setText("");
    await waitForFrames(() => !tree.searches);
    editor.setText("section");
    await waitForFrames(() => tree.searches?.length === 1000);
    assert.equal(prepare.mock.callCount(), 0);
    const next = outline.slice();
    next[600] = { ...next[600], text: "Renamed" };
    source.publish(next, { instant: null });
    await waitForFrames(() => tree.searches?.length === 999);
    assert.equal(prepare.mock.callCount(), 1);
    assert.ok(prepare.mock.calls[0].arguments[0].length <= 256);
    assert.ok(tree.searches[0].sourceItem === main.headers[0], "New navigation owner");
    assert.ok(tree.searches.every((item) => item.text !== "Renamed"));

    prepare.mock.resetCalls();
    const added = { text: "Section zero", id: "inserted", children: [] };
    source.publish([added, ...next], { instant: null });
    await waitForFrames(() => tree.searches?.length === 1000 && !tree.rowsSuspended);
    assert.equal(prepare.mock.calls.length, 1);
    assert.deepEqual(prepare.mock.calls[0].arguments[0], ["Section zero"]);
    assert.ok(
      tree.searches.find((result) => result.id === next[900].id).sourceItem === main.headers[901],
      "A shifted page uses the new header objects",
    );
    editor.setText("900");
    await waitForFrames(() => tree.searches?.length === 1);
    assert.equal(scroller.querySelector(".character-match")?.textContent, "900");
    scroller.querySelector(".navigation-text").click();
    assert.ok(source.navigateTo.mock.calls[0].arguments[1] === main.headers[901], "Shifted action");
  });

  it("blocks old clicks and commands while the search or category is changing", async (t) => {
    const outline = headers(-1, false, "Item", 1200);
    outline[800].text = "Destination";
    outline[800].classList = ["info"];
    const source = attach(t, outline);
    await settle();
    const stale = scroller.querySelector(".navigation-text");
    tree.refs.searchEditor.setText("dest");
    stale.click();
    tree.openSelectedHeader();
    assert.equal(source.navigateTo.mock.callCount(), 0);
    assert.ok(scroller.contains(stale), "Keep the last paint until the next result is ready");
    await waitForFrames(() => tree.searches?.length === 1);
    const result = scroller.querySelector(".navigation-text");
    result.click();
    assert.equal(source.navigateTo.mock.callCount(), 1);
    assert.ok(source.navigateTo.mock.calls[0].arguments[1] === main.headers[800], "Latest result");
    tree.categoriesChange(["info"], false);
    result.click();
    tree.openSelectedHeader();
    assert.equal(source.navigateTo.mock.callCount(), 1);
    await waitForFrames(() => scroller.querySelector(".panel-empty-state"));
  });

  it("retires an in-progress search when a provider publishes synchronously", async (t) => {
    const source = attach(t, headers(-1, false, "Original", 1200));
    await settle();
    const next = headers(-1, false, "New", 1200);
    next[600].text = "Original replacement";
    const api = lumine.tools.fuzzyMatcher;
    const build = api.setCandidates;
    let replaced = false;
    const prepare = t.mock.method(api, "setCandidates", (...args) => {
      const matcher = build.apply(api, args);
      if (!replaced) {
        replaced = true;
        source.publish(next, { instant: true, synchronous: true });
        assert.equal(scroller.querySelector(".navigation-text")?.textContent, next[600].text);
      }
      return matcher;
    });
    tree.refs.searchEditor.setText("original");
    await settle();
    assert.ok(replaced, "A new publication interrupted the old search");
    assert.equal(
      prepare.mock.calls.filter(({ arguments: [texts] }) => texts[0].startsWith("Original "))
        .length,
      1,
      "Stop at the interrupted page",
    );
    assert.equal(tree.searches.length, 1);
    assert.ok(tree.searches[0].sourceItem === main.headers[600], "Only the new result remains");
    assert.equal(tree.rowsSuspended, false);
  });

  it("commits the final query and the latest cursor state across page boundaries", async (t) => {
    const outline = headers(-1, false, "Łódź", 1200);
    for (const item of outline) item.text = "Łódź Ægir";
    const source = attach(t, outline);
    await settle();
    const api = lumine.tools.fuzzyMatcher;
    const build = api.setCandidates;
    let changed = false;
    t.mock.method(api, "setCandidates", (...args) => {
      const matcher = build.apply(api, args);
      if (!changed) {
        changed = true;
        tree.refs.searchEditor.setText("ae");
        source.publish(null, {
          instant: true,
          stateChanges: [{ path: [900], currentCount: 1 }],
        });
      }
      return matcher;
    });
    tree.refs.searchEditor.setText("zzzz");
    await waitForFrames(() => scroller.querySelector(".current .character-match"), {
      description: "replacement search with a current row on a later page",
    });
    assert.deepEqual(
      tree.searches.map((item) => item.id),
      outline.map((item) => item.id),
    );
    assert.equal(scroller.querySelector(".current").dataset.index, "900");
    assert.equal(scroller.querySelector(".current .character-match").textContent, "Æ");
  });

  it("keeps a distant current heading visible before the first resize delivery", async (t) => {
    tree.textWrap = true;
    scroller.style.width = "155px";
    const outline = headers(-1, false, "Section", 5000);
    for (const item of outline) item.text += " long title".repeat(7);
    const source = attach(t, outline);
    await settle();
    assert.ok(scroller.clientHeight >= 170 && scroller.clientWidth > 100, "Sized viewport");
    let previous;
    for (const index of [4300, 60, 4900]) {
      const stateChanges = [{ path: [index], currentCount: 1 }];
      if (previous != null) stateChanges.unshift({ path: [previous], currentCount: 0 });
      source.publish(null, { instant: true, stateChanges });
      const inspect = (phase) => {
        const row = scroller.querySelector(".current");
        assert.equal(Number(row?.dataset.index), index, `Current heading ${phase}`);
        const rect = row.getBoundingClientRect();
        const port = scroller.getBoundingClientRect();
        assert.ok(rect.height > 50, "Real wrapping");
        assert.ok(
          rect.top >= port.top - 1 && rect.top < port.bottom,
          `Heading at ${rect.top - port.top} ${phase}`,
        );
        return rect.top - port.top;
      };
      const firstOffset = inspect("at publication");
      scroller.dispatchEvent(new Event("scroll"));
      assert.equal(inspect("during early scroll"), firstOffset);
      for (let frame = 1; frame <= 3; frame++) {
        await new Promise(requestAnimationFrame);
        assert.equal(inspect(`in frame ${frame}`), firstOffset);
      }
      previous = index;
    }
  });

  it("keeps every active ancestor's background behind the entire windowed branch", async (t) => {
    const outline = headers(0, true, "Node", 70);
    outline[0].children[0].children.push({
      id: "sibling",
      text: "Sibling",
      level: 3,
      children: [],
    });
    outline[0].children.push({ id: "other", text: "Other", level: 2, children: [] });
    const { publish } = attach(t, outline);
    await settle();
    assert.ok(tree.headerWindow);
    const block = (index) => tree.headerWindow.block(index);
    const row = (index) => block(index).closest(".navigation-tree");
    const shades = (index) =>
      getComputedStyle(row(index)).backgroundImage.match(/linear-gradient/g)?.length ?? 0;
    const rows = [0, 1, 2, 3, 4, 5];
    const mounted = rows.map(row);
    const layout = () =>
      rows.map((index) => {
        const { left, right, height } = block(index).getBoundingClientRect();
        return [left, right, height];
      });
    const initial = layout();
    assert.deepEqual(rows.map(shades), [1, 2, 3, 2, 1, 0]);
    const indent = initial[1][0] - initial[0][0];
    assert.ok(indent > 0);
    assert.equal(initial[2][0] - initial[0][0], 2 * indent);
    assert.equal(new Set(initial.map(([, right]) => right)).size, 1);
    assert.equal(new Set(mounted.map((item) => item.getBoundingClientRect().left)).size, 1);

    publish(null, {
      stateChanges: [
        { path: [0], stackCount: 0 },
        { path: [0, 0], stackCount: 0 },
        { path: [0, 0, 0], stackCount: 0, currentCount: 0 },
        { path: [1], stackCount: 1, currentCount: 1 },
      ],
    });
    assert.deepEqual(rows.map(shades), [0, 0, 0, 0, 0, 1]);
    assert.equal(shades(6), 1);
    assert.deepEqual(rows.map(row), mounted);
    assert.deepEqual(layout(), initial);
    assert.equal(block(5).classList.contains("current"), true);
  });

  it("rebinds the collapse icon and indentation without replacing a selected row", async (t) => {
    const outline = headers(-1, true, "Node", 100);
    const source = attach(t, outline);
    await settle();
    tree.selectAdjacentHeader(1);
    const block = scroller.querySelector(".navigation-block.selected");
    const branch = block.closest(".navigation-tree");
    const icon = block.querySelector(".navigation-state-icon");
    icon.click();
    assert.equal(branch.getAttribute("aria-expanded"), "false");
    assert.ok(icon.classList.contains("icon-chevron-right"));
    assert.equal(tree.headerWindow.viewport.items.length, 298);
    source.publish([outline[1], outline[0], ...outline.slice(2)], { instant: null });
    await settle();
    assert.ok(scroller.querySelector(".selected") === block, "Selected row survives a reorder");
    assert.equal(block.dataset.index, "3");
    assert.equal(branch.getAttribute("aria-expanded"), "false");
    assert.ok(icon.classList.contains("icon-chevron-right"));
    icon.click();
    assert.equal(branch.getAttribute("aria-expanded"), "true");
    assert.ok(icon.classList.contains("icon-chevron-down"));
    assert.equal(tree.headerWindow.viewport.items.length, 300);
    const moved = { ...outline[1], children: [{ ...outline[0], children: [] }] };
    source.publish([moved, ...outline.slice(2)], { instant: null });
    await settle();
    assert.ok(scroller.querySelector(".selected") === block, "Selected row survives reparenting");
    assert.equal(branch.getAttribute("aria-level"), "2");
    assert.equal(branch.hasAttribute("aria-expanded"), false);
    assert.ok(icon.classList.contains("icon-one-dot"));
  });

  it("keeps the previous paint if a new document starts loading before the search frame", async (t) => {
    attach(t, headers(5));
    await settle();
    const first = scroller.querySelector(".navigation-block.current");
    tree.refs.searchEditor.setText("Replacement");
    const next = attach(t, [], { loading: true });
    await new Promise(requestAnimationFrame);
    assert.ok(first === scroller.querySelector(".current"), "No intermediate empty search result");
    assert.ok(first.closest("[inert]"));
    next.publish(headers(2, false, "Replacement"), { loading: false });
    await settle();
    assert.equal(scroller.querySelector(".current .character-match")?.textContent, "Replacement");
    assert.equal(scroller.querySelector("[inert], .dock-loading, .panel-empty-state"), null);
  });

  it("shades remounted descendants when the ancestor is outside the scroll window", async (t) => {
    const group = headers(0, false, "Group", 1)[0];
    group.children = headers(-1, false, "Topic", 1000).map((child) => ({ ...child, level: 2 }));
    const { publish } = attach(t, [group]);
    await settle();
    const viewport = tree.headerWindow.viewport;
    const row = (i) => viewport.mounted.get(i)?.element;
    scroller.scrollTop = scroller.scrollHeight / 2;
    viewport.update();
    await waitForFrames(() => row(0) == null && viewport.mounted.size > 0);
    const index = [...viewport.mounted.keys()][0];
    const mounted = row(index);
    assert.match(getComputedStyle(mounted).backgroundImage, /linear-gradient/);
    publish(null, { stateChanges: [{ path: [0], stackCount: 0, currentCount: 0 }] });
    assert.equal(getComputedStyle(mounted).backgroundImage, "none");
    publish(null, { stateChanges: [{ path: [0], stackCount: 1, currentCount: 1 }] });
    assert.match(getComputedStyle(mounted).backgroundImage, /linear-gradient/);
    assert.equal(row(index), mounted);
    assert.ok(viewport.mounted.size < 100);
  });

  for (const height of [22, 44]) {
    it(
      "keeps a distant outline's first published position after measuring " + height + "px headers",
      async (t) => {
        const inline = document.createElement("style");
        inline.textContent =
          ".navigation-panel .navigation-list .navigation-tree[role=treeitem]{height:" +
          height +
          "px;min-height:" +
          height +
          "px;box-sizing:border-box;}";
        document.head.appendChild(inline);
        t.after(() => inline.remove());
        scroller.style.height = "360px";
        tree.element.style.height = "440px";
        const snapshots = [];
        const read = () => {
          const block = scroller.querySelector(".navigation-block.current");
          return (
            block && {
              label: block.textContent.trim(),
              top: block.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
              height: block.closest('[role="treeitem"]').getBoundingClientRect().height,
            }
          );
        };
        const finish = tree.finishView;
        t.mock.method(tree, "finishView", function (...args) {
          const value = finish.apply(this, args);
          const result = read();
          if (result) snapshots.push(result);
          return value;
        });
        for (const [section, row] of [
          ["First", 220],
          ["Second", 620],
        ]) {
          attach(t, headers(row, false, section, 1000));
          await settle();
          await new Promise(requestAnimationFrame);
          const label = section + " " + row;
          const first = snapshots.find((s) => s.label === label);
          assert.ok(first, label + " was not in the published viewport");
          assert.ok(scroller.clientHeight > 0);
          assert.equal(first.height, height);
          const last = read();
          assert.equal(last?.label, label);
          assert.ok(
            Math.abs(last.top - first.top) <= 1,
            label + " moved from " + first.top + " to " + last.top,
          );
          assert.ok(last.top >= 0 && last.top <= scroller.clientHeight);
        }
      },
    );
  }

  it("mounts a replacement outline at its current symbol without rendering the old location", async (t) => {
    attach(t, headers(30, false, "First", 1200));
    await settle();
    expectCurrentRevealed("First 30");
    const mounted = [];
    const observer = new MutationObserver((records) => {
      for (const { addedNodes } of records) {
        for (const node of addedNodes) {
          const block = node.querySelector?.(".navigation-block");
          if (block) mounted.push(Number(block.dataset.index));
        }
      }
    });
    observer.observe(scroller, { childList: true, subtree: true });
    try {
      attach(t, headers(1000, false, "Next", 1200));
      await settle();
      expectCurrentRevealed("Next 1000");
      assert.ok(mounted.includes(1000));
      assert.ok(mounted.every((index) => index > 900));
      assert.equal(animate.mock.callCount(), 0);
    } finally {
      observer.disconnect();
    }
  });

  it("tracks both viewport edges and falls back to the earliest cursor in a large outline", async (t) => {
    const source = attach(t, headers(800, false, "Section", 1200), { loading: true });
    await settle();
    const publish = (changes, scrollDirection) =>
      source.publish(null, { stateChanges: changes, scrollDirection });
    publish(
      [
        { path: [900], visibility: 1 },
        { path: [500], visibility: 1 },
        { path: [200], currentCount: 1 },
      ],
      -1,
    );
    const expectInView = async (className, index) => {
      await settle();
      const block = scroller.querySelector(`.navigation-block.${className}`);
      assert.equal(block?.textContent.trim(), `Section ${index}`);
      const top = block.offsetTop - scroller.scrollTop;
      assert.ok(
        top >= 0 && top + block.offsetHeight <= scroller.clientHeight,
        `Section ${index} at ${top}`,
      );
    };
    await expectInView("visible", 500);
    publish([], 1);
    await expectInView("visible", 900);
    publish(
      [
        { path: [500], visibility: 0 },
        { path: [900], visibility: 0 },
      ],
      1,
    );
    await expectInView("current", 200);
    publish([{ path: [200], currentCount: 0 }], -1);
    await expectInView("current", 800);
  });

  it("swaps a short document load directly and blocks the previous rows immediately", async (t) => {
    const first = attach(t, headers(40));
    await settle();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const old = scroller.querySelector(".navigation-block.current .navigation-text");
    const next = attach(t, [], { loading: true });
    old.click();
    lumine.commands.dispatch(scroller, "navigation-panel:open-selected-header");
    assert.equal(first.navigateTo.mock.callCount(), 0);
    await settle();
    assert.ok(scroller.contains(old));
    assert.ok(old.closest("[inert]"));
    assert.equal(scroller.querySelector(".dock-loading"), null);
    assert.deepEqual(main.headers, []);

    next.publish(headers(60, false, "Replacement"), { loading: false });
    t.mock.timers.tick(250);
    await settle();
    expectCurrentRevealed("Replacement 60");
    assert.equal(scroller.querySelector("[inert], .dock-loading"), null);
    scroller.querySelector(".navigation-block.current .navigation-text").click();
    assert.equal(next.navigateTo.mock.callCount(), 1);
    assert.equal(first.navigateTo.mock.callCount(), 0);
  });

  it("keeps the previous outline while refreshing, then commits a final empty result", async (t) => {
    const source = attach(t, headers(40));
    await settle();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const row = scroller.querySelector(".navigation-block.current");
    source.publish([], { loading: true });
    await settle();
    assert.ok(scroller.contains(row));
    assert.ok(row.closest("[inert]"));
    source.publish([], { loading: false });
    await settle();
    assert.equal(scroller.querySelector(".navigation-block, .dock-loading"), null);
    assert.match(scroller.textContent, /No results/);
  });

  it("shows a slow load once and ignores superseded documents", async (t) => {
    attach(t, headers(40));
    await settle();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const cancelled = attach(t, [], { loading: true });
    t.mock.timers.tick(150);
    const active = attach(t, [], { loading: true });
    t.mock.timers.tick(50);
    await settle();
    assert.ok(scroller.querySelector(".dock-loading[data-loading-ready]"));
    assert.equal(scroller.querySelector(".navigation-block"), null);
    cancelled.publish(headers(30, false, "Cancelled"), { loading: false });
    active.publish(headers(60, false, "Active"), { loading: false });
    // Cross the second load's original deadline as well. A superseded
    // indicator must not replace the completed document.
    t.mock.timers.tick(150);
    await settle();
    expectCurrentRevealed("Active 60");
    assert.equal(scroller.querySelector(".dock-loading"), null);
  });

  it("positions partial outlines immediately until loading ends, then follows later movement smoothly", async (t) => {
    const source = attach(t, [], { loading: true });
    await settle();
    assert.equal(tree.element.querySelector("[role=status]").textContent, "Loading headings…");
    source.publish(headers());
    await settle();
    assert.equal(tree.element.querySelector(".dock-loading"), null);
    source.publish(null, {
      stateChanges: [{ path: [32], currentCount: 1, stackCount: 1 }],
    });
    await settle();
    expectCurrentRevealed("Section 32");
    source.publish(headers(70));
    await settle();
    expectCurrentRevealed("Section 70");
    source.publish(null, { loading: false, stateChanges: [] });
    await settle();
    assert.equal(animate.mock.callCount(), 0);

    source.publish(null, {
      stateChanges: [
        { path: [70], currentCount: 0, stackCount: 0 },
        { path: [4], currentCount: 1, stackCount: 1 },
      ],
    });
    assert.ok(animate.mock.callCount() > 0);
  });

  for (const count of [12, 300]) {
    it(`switches auto-expanded branches in one frame with ${count} groups`, async (t) => {
      tree.visibility = 2;
      const source = attach(t, headers(0, true, "Node", count));
      await settle();
      const current = () => scroller.querySelector(".current .navigation-text")?.textContent;
      assert.equal(current(), "Node 0 leaf");
      for (const [from, to] of [
        [0, 3],
        [3, 0],
      ]) {
        source.publish(null, {
          instant: true,
          stateChanges: [
            { path: [from], stackCount: 0 },
            { path: [from, 0], stackCount: 0 },
            { path: [from, 0, 0], stackCount: 0, currentCount: 0 },
            { path: [to], stackCount: 1 },
            { path: [to, 0], stackCount: 1 },
            { path: [to, 0, 0], stackCount: 1, currentCount: 1 },
          ],
        });
        for (let frame = 0; frame < 3; frame++) {
          await new Promise(requestAnimationFrame);
          assert.equal(current(), `Node ${to} leaf`, `frame ${frame}`);
          assert.equal(scroller.querySelectorAll(".current").length, 1);
          assert.equal(scroller.textContent.includes(`Node ${from} child`), false);
        }
      }
    });
  }

  it("reveals a deep current descendant after automatic expansion without animating the first outline", async (t) => {
    tree.visibility = 2;
    const source = attach(t, headers(-1, true), { loading: true });
    await settle();
    source.publish(null, {
      loading: false,
      stateChanges: [
        { path: [70], stackCount: 1 },
        { path: [70, 0], stackCount: 1 },
        { path: [70, 0, 0], currentCount: 1, stackCount: 1 },
      ],
    });
    await waitForFrames(() =>
      scroller.querySelector(".navigation-block.current")?.textContent.includes("Section 70 leaf"),
    );
    await settle();
    expectCurrentRevealed("Section 70 leaf");
    assert.equal(animate.mock.callCount(), 0);
  });

  it("cancels the previous source's movement and ignores its late publications", async (t) => {
    const first = attach(t, headers(70));
    await settle();
    expectCurrentRevealed("Section 70");
    assert.equal(animate.mock.callCount(), 0);
    first.publish(null, {
      stateChanges: [
        { path: [70], currentCount: 0, stackCount: 0 },
        { path: [2], currentCount: 1, stackCount: 1 },
      ],
    });
    assert.ok(animate.mock.callCount() > 0);
    animate.mock.resetCalls();

    const second = attach(t, headers(62, false, "Replacement"), { loading: true });
    first.publish(headers(1));
    second.publish(null, { loading: false, stateChanges: [] });
    await settle();
    assert.equal(first.stopped.mock.callCount(), 1);
    expectCurrentRevealed("Replacement 62");
    assert.equal(animate.mock.callCount(), 0);
    const top = scroller.scrollTop;
    first.publish(headers(0), { loading: false });
    await settle();
    expectCurrentRevealed("Replacement 62");
    assert.equal(scroller.scrollTop, top);
    assert.equal(animate.mock.callCount(), 0);
  });

  it("positions a recreated panel immediately after receiving a complete synchronous snapshot", async (t) => {
    await tree.destroy();
    attach(t, headers(70));
    tree = main.getNavigationTree();
    attachTree(t);

    await settle();

    expectCurrentRevealed("Section 70");
    assert.equal(animate.mock.callCount(), 0);
  });

  it("does not carry an unused navigation-click scroll skip into the next document", async (t) => {
    attach(t, headers(70));
    await settle();
    scroller.querySelector(".navigation-block.current .navigation-text").click();
    attach(t, headers(5, false, "Replacement"));

    await settle();

    expectCurrentRevealed("Replacement 5");
    assert.equal(animate.mock.callCount(), 0);
  });
});
