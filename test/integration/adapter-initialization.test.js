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

  afterEach(async () => {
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
    leases.push(
      main.consumeNavigationAdapter({
        handlesItem: (candidate) => candidate === item,
        observeHeaders: (_item, callback) => {
          publish = callback;
          callback(initialHeaders, options);
          return new Disposable(stopped);
        },
        navigateTo() {},
      }),
    );
    items.push(item);
    const pane = lumine.workspace.getCenter().getActivePane();
    pane.addItem(item);
    pane.activateItem(item);
    return { stopped, publish: (next, props) => publish(next, props) };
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
