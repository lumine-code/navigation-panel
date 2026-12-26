const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const path = require("node:path");
const { Disposable } = require("lumine");

describe("incremental adapter tracking", () => {
  let main, tree, lease, publish;

  const initialHeaders = () => [
    {
      id: "section-one",
      text: "Section One",
      level: 1,
      stackCount: 1,
      children: [
        {
          id: "detail",
          text: "Detail",
          level: 2,
          currentCount: 1,
          stackCount: 1,
          children: [],
        },
      ],
    },
    { id: "section-two", text: "Section Two", level: 1, children: [] },
  ];

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage(path.resolve(__dirname, "../.."))).mainModule;
    tree = main.getNavigationTree();
    tree.visibility = 1;
    globalThis.attachToDOM(tree.element);
    const item = {
      element: document.createElement("div"),
      getTitle: () => "Document",
      canCopy: () => false,
    };
    const adapter = {
      handlesItem: (candidate) => candidate === item,
      observeHeaders: (_item, callback) => {
        publish = callback;
        callback(initialHeaders(), { instant: true });
        return new Disposable();
      },
      navigateTo() {},
    };
    lease = main.consumeNavigationAdapter(adapter);
    const pane = lumine.workspace.getCenter().getActivePane();
    pane.addItem(item);
    pane.activateItem(item);
    await lumine.views.getNextUpdatePromise();
    await flushMicrotasks();
  });

  afterEach(async () => {
    lease?.dispose();
    await lumine.packages.deactivatePackage("navigation-panel");
  });

  const changes = () => ({
    scrollDirection: 25,
    stateChanges: [
      { path: [0], stackCount: 0 },
      { path: [0, 0], currentCount: 0, stackCount: 0, visibility: 0 },
      { path: [1], currentCount: 1, stackCount: 1, visibility: 1 },
    ],
  });

  function setScrollGeometry(scrollTop = 600) {
    const scroller = tree.refs.navigationScroller;
    Object.defineProperties(scroller, {
      clientHeight: { configurable: true, value: 100 },
      scrollHeight: { configurable: true, value: 2000 },
      scrollTop: { configurable: true, writable: true, value: scrollTop },
    });
    for (const block of scroller.querySelectorAll(".navigation-block")) {
      Object.defineProperty(block, "offsetTop", { configurable: true, value: 500 });
    }
    return scroller;
  }

  function setReducedMotion(t, matches) {
    const media = window.matchMedia.bind(window);
    t.mock.method(window, "matchMedia", (query) =>
      query === "(prefers-reduced-motion: reduce)" ? { matches } : media(query),
    );
  }

  it("publishes the new outline and its scroll position together for a synchronous snapshot", async (t) => {
    const scroller = setScrollGeometry();
    const headers = initialHeaders();
    headers[0].children[0].currentCount = 0;
    headers[0].stackCount = 0;
    headers[1].currentCount = 1;
    const reveal = t.mock.method(tree, "scrollToCurrent");
    publish(headers, { instant: true, synchronous: true });
    assert.equal(
      scroller.querySelector(".navigation-block.current .navigation-text").textContent,
      "Section Two",
    );
    assert.equal(scroller.scrollTop, 485);
    await lumine.views.getNextUpdatePromise();
    assert.equal(reveal.mock.callCount(), 1);
    publish(initialHeaders(), { instant: true });
    await lumine.views.getNextUpdatePromise();
    assert.equal(reveal.mock.callCount(), 2);
  });

  it("tracks an empty service patch to the exact start ahead of visible and current rows", (t) => {
    const scroller = setScrollGeometry();
    publish(null, { ...changes(), instant: true });
    assert.ok(scroller.scrollTop > 0);
    scroller.scrollTop = 600;
    const headers = main.headers;
    const blocks = [...scroller.querySelectorAll(".navigation-block")];
    const build = t.mock.method(main.adapterManager, "buildHeaders", () => {});
    const update = t.mock.method(tree, "update", () => {});
    const filter = t.mock.method(tree, "filter", () => {});

    publish(null, {
      instant: true,
      scrollDirection: -25,
      scrollBoundary: "start",
      stateChanges: [],
    });

    assert.ok(scroller.scrollTop === 0);
    assert.equal(tree.scrollDirection, -25);
    assert.equal(main.headers, headers);
    assert.deepEqual([...scroller.querySelectorAll(".navigation-block")], blocks);
    assert.equal(build.mock.callCount(), 0);
    assert.equal(update.mock.callCount(), 0);
    assert.equal(filter.mock.callCount(), 0);
  });

  it("preserves the start boundary across state patches until an explicit null clears it", () => {
    const scroller = setScrollGeometry();
    publish(null, { instant: true, scrollBoundary: "start", stateChanges: [] });
    assert.ok(scroller.scrollTop === 0);

    scroller.scrollTop = 600;
    publish(null, { instant: true, stateChanges: [] });
    assert.ok(scroller.scrollTop === 0);

    publish(null, { instant: true, scrollBoundary: null, stateChanges: [] });
    assert.equal(scroller.scrollTop, 415);
  });

  it("defaults an omitted boundary to normal tracking on a full service snapshot", async () => {
    const scroller = setScrollGeometry();
    publish(initialHeaders(), { instant: true, scrollBoundary: "start" });
    await lumine.views.getNextUpdatePromise();
    assert.ok(scroller.scrollTop === 0);

    publish(initialHeaders(), { instant: true });
    await lumine.views.getNextUpdatePromise();
    assert.equal(scroller.scrollTop, 415);
  });

  it("animates later start tracking and cancels it on wheel and pointer input", (t) => {
    const scroller = setScrollGeometry();
    setReducedMotion(t, false);
    const animate = t.mock.method(tree, "animateScrollTo");

    for (const type of ["wheel", "pointerdown"]) {
      publish(null, { scrollBoundary: "start", stateChanges: [] });
      assert.ok(animate.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [0])));
      assert.equal(scroller.scrollTop, 600);
      assert.ok(tree.scrollTargetTop === 0);
      assert.equal(tree.scrollFrame.pending, true);
      scroller.dispatchEvent(new Event(type));
      assert.equal(tree.scrollFrame.pending, false);
      assert.equal(tree.scrollTargetTop, null);
    }
  });

  it("positions the start boundary immediately throughout initialization", (t) => {
    const scroller = setScrollGeometry();
    setReducedMotion(t, false);
    const animate = t.mock.method(tree, "animateScrollTo", () => {});

    publish(null, { loading: true, scrollBoundary: "start", stateChanges: [] });

    assert.equal(tree.initializing, true);
    assert.ok(scroller.scrollTop === 0);
    assert.equal(animate.mock.callCount(), 0);
  });

  it("positions the start boundary immediately when reduced motion is requested", (t) => {
    const scroller = setScrollGeometry();
    setReducedMotion(t, true);
    const animate = t.mock.method(tree, "animateScrollTo", () => {});

    publish(null, { scrollBoundary: "start", stateChanges: [] });

    assert.ok(scroller.scrollTop === 0);
    assert.equal(animate.mock.callCount(), 0);
    assert.equal(tree.scrollFrame.pending, false);
  });

  it("clears a retired provider's start boundary before the next source arrives", () => {
    const scroller = setScrollGeometry();
    publish(null, { instant: true, scrollBoundary: "start", stateChanges: [] });
    assert.ok(scroller.scrollTop === 0);

    lease.dispose();

    assert.equal(main.scrollBoundary, null);
    assert.equal(tree.scrollBoundary, null);
    assert.equal(tree.scrollFrame.pending, false);
  });

  it("restores the start boundary when recreating the panel without another publication", async () => {
    publish(null, { instant: true, scrollBoundary: "start", stateChanges: [] });
    await tree.destroy();
    tree = main.getNavigationTree();
    tree.visibility = 1;
    globalThis.attachToDOM(tree.element);
    await lumine.views.getNextUpdatePromise();
    await flushMicrotasks();
    const scroller = setScrollGeometry();
    tree.instant = true;

    tree.scrollToCurrent();

    assert.ok(scroller.scrollTop === 0);
  });

  it("updates only state classes while keeping the outline and its DOM identities", (t) => {
    const headers = main.headers;
    const blocks = [...tree.element.querySelectorAll(".navigation-block")];
    const build = t.mock.method(main.adapterManager, "buildHeaders", () => {});
    const update = t.mock.method(tree, "update", () => {});
    const filter = t.mock.method(tree, "filter", () => {});
    const published = t.mock.fn();
    const observation = main.onDidUpdateHeaders(published);
    main.updateAdapterHeaders(null, changes());
    assert.equal(main.headers, headers);
    assert.equal(build.mock.callCount(), 0);
    assert.equal(update.mock.callCount(), 0);
    assert.equal(filter.mock.callCount(), 0);
    assert.deepEqual(
      published.mock.calls.map((call) => call.arguments),
      [[main.editor, headers]],
    );
    observation.dispose();
    assert.deepEqual([...tree.element.querySelectorAll(".navigation-block")], blocks);
    assert.equal(blocks[1].classList.contains("current"), false);
    assert.equal(blocks[2].classList.contains("current"), true);
    assert.equal(blocks[2].classList.contains("visible"), true);
    assert.equal(blocks[0].closest(".navigation-tree").classList.contains("stack"), false);
  });

  it("updates current state in filtered results without rerunning their search", async (t) => {
    tree.searchQuery = "Section";
    tree.update(main.headers, { instant: true });
    await lumine.views.getNextUpdatePromise();
    const filter = t.mock.method(tree, "filter", () => {});
    main.updateAdapterHeaders(null, changes());
    const second = tree.searches.find((item) => item.text === "Section Two");
    assert.equal(second.currentCount, 1);
    assert.equal(second.stackCount, 1);
    assert.equal(second.visibility, 1);
    assert.equal(filter.mock.callCount(), 0);
    assert.equal(
      tree.element.querySelector(".navigation-block.current").textContent.trim(),
      "Section Two",
    );
  });

  for (const filtered of [false, true]) {
    it(`restores state after a full refresh reuses ${filtered ? "filtered" : "outline"} rows`, async () => {
      if (filtered) {
        tree.searchQuery = "Section";
        tree.update(main.headers, { instant: true });
        await lumine.views.getNextUpdatePromise();
      }
      const blocks = [...tree.element.querySelectorAll(".navigation-block")];
      const state = () =>
        blocks.map((block) => [
          block.classList.contains("current"),
          block.closest(".navigation-tree").classList.contains("stack"),
        ]);
      const originalState = state();
      main.updateAdapterHeaders(null, changes());
      assert.equal(
        tree.element.querySelector(".navigation-block.current").textContent.trim(),
        "Section Two",
      );
      assert.notDeepEqual(state(), originalState);

      main.updateAdapterHeaders(initialHeaders(), { instant: true });
      await lumine.views.getNextUpdatePromise();

      assert.deepEqual([...tree.element.querySelectorAll(".navigation-block")], blocks);
      assert.deepEqual(state(), originalState);
    });
  }

  it("uses animation for tracking after an initial instant reveal and cancels it on user input", (t) => {
    const scroller = tree.refs.navigationScroller;
    tree.refs.navigationScroller = { clientHeight: 100, scrollHeight: 2000, scrollTop: 0 };
    const media = window.matchMedia.bind(window);
    t.mock.method(window, "matchMedia", (query) =>
      query === "(prefers-reduced-motion: reduce)" ? { matches: false } : media(query),
    );
    t.mock.method(tree, "scrollToCurrent", () => tree.scrollToElement({ offsetTop: 500 }));
    try {
      tree.instant = true;
      tree.updateState([], {});
      assert.ok(tree.refs.navigationScroller.scrollTop === 0);
      assert.equal(tree.scrollFrame.pending, true);
      scroller.dispatchEvent(new WheelEvent("wheel"));
      assert.equal(tree.scrollFrame.pending, false);
      assert.equal(tree.scrollTargetTop, null);
    } finally {
      tree.refs.navigationScroller = scroller;
    }
  });

  it("reveals immediately when reduced motion is requested", (t) => {
    const scroller = tree.refs.navigationScroller;
    tree.refs.navigationScroller = { clientHeight: 100, scrollHeight: 2000, scrollTop: 0 };
    const media = window.matchMedia.bind(window);
    t.mock.method(window, "matchMedia", (query) =>
      query === "(prefers-reduced-motion: reduce)" ? { matches: true } : media(query),
    );
    const animate = t.mock.method(tree, "animateScrollTo", () => {});
    try {
      tree.instant = false;
      tree.scrollToElement({ offsetTop: 500 });
      assert.equal(tree.refs.navigationScroller.scrollTop, 415);
      assert.equal(animate.mock.callCount(), 0);
      assert.equal(tree.scrollFrame.pending, false);
    } finally {
      tree.refs.navigationScroller = scroller;
    }
  });
});
