const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { Disposable } = require("lumine");

describe("navigation source subscriptions", () => {
  let main, tree, items, leases;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.deactivatePackage("navigation-panel");
    main = (await lumine.packages.activatePackage(path.resolve(__dirname, "../.."))).mainModule;
    tree = main.getNavigationTree();
    items = [];
    leases = [];
  });

  afterEach(async () => {
    for (const lease of leases) lease.dispose();
    await lumine.packages.deactivatePackage("navigation-panel");
    for (const item of items) await lumine.workspace.paneForItem(item)?.destroyItem(item);
  });

  function item(title = "Document") {
    const value = {
      element: document.createElement("div"),
      getTitle: () => title,
      canCopy: () => false,
    };
    items.push(value);
    return value;
  }

  function provider(t, target, text) {
    const stopped = t.mock.fn();
    const adapter = {
      handlesItem: (candidate) => candidate === target,
      observeHeaders: t.mock.fn((_item, callback) => {
        callback([{ text, level: 1, children: [] }], { instant: true });
        return new Disposable(stopped);
      }),
      navigateTo: t.mock.fn(),
    };
    leases.push(main.consumeNavigationAdapter(adapter));
    return { adapter, stopped };
  }

  async function activate(target) {
    const pane = lumine.workspace.getCenter().getActivePane();
    if (!pane.getItems().includes(target)) pane.addItem(target);
    pane.activateItem(target);
    await lumine.views.getNextUpdatePromise();
    await flushMicrotasks();
  }

  it("clears the observed outline when switching to an unsupported item", async (t) => {
    const target = item();
    provider(t, target, "First");
    await activate(target);
    const events = [];
    const subscription = main.provideNavigationHeaders().observeHeaders((owner, headers) => {
      events.push([owner?.getTitle() ?? null, headers?.[0]?.text ?? null]);
    });
    try {
      await activate(item("Unsupported"));
      assert.deepEqual(events, [
        ["Document", "First"],
        [null, null],
      ]);
    } finally {
      subscription.dispose();
    }
  });

  it("keeps an existing subscription and presentation when the same source is requested again", async (t) => {
    const target = item();
    const { adapter, stopped } = provider(t, target, "Heading");
    await activate(target);
    const headers = main.headers;
    const rows = [...tree.element.querySelectorAll(".navigation-block")];
    const observation = main.adapterManager.observation;
    const build = t.mock.method(main.adapterManager, "buildHeaders");
    const update = t.mock.method(tree, "update");
    const filter = t.mock.method(tree, "filter");
    const list = t.mock.method(main.navigationList, "markDirty");
    const published = t.mock.fn();
    const subscription = main.onDidUpdateHeaders(published);
    try {
      main.subscribeToItem(target);
      main.adapterSubscribe(adapter, target);
      await flushMicrotasks();

      assert.equal(adapter.observeHeaders.mock.callCount(), 1);
      assert.equal(stopped.mock.callCount(), 0);
      assert.equal(main.adapterManager.observation, observation);
      assert.equal(main.headers, headers);
      assert.deepEqual([...tree.element.querySelectorAll(".navigation-block")], rows);
      for (const spy of [build, update, filter, list, published])
        assert.equal(spy.mock.callCount(), 0);
    } finally {
      subscription.dispose();
    }
  });

  it("keeps the first matching provider until it is withdrawn", async (t) => {
    const target = item();
    const first = provider(t, target, "First provider");
    await activate(target);
    const headers = main.headers;
    const build = t.mock.method(main.adapterManager, "buildHeaders");
    const update = t.mock.method(tree, "update");
    const second = provider(t, target, "Second provider");
    await flushMicrotasks();

    assert.equal(main.adapterManager.active, first.adapter);
    assert.equal(first.adapter.observeHeaders.mock.callCount(), 1);
    assert.equal(first.stopped.mock.callCount(), 0);
    assert.equal(second.adapter.observeHeaders.mock.callCount(), 0);
    assert.equal(main.headers, headers);
    assert.equal(build.mock.callCount(), 0);
    assert.equal(update.mock.callCount(), 0);

    leases[0].dispose();
    await lumine.views.getNextUpdatePromise();
    assert.equal(main.adapterManager.active, second.adapter);
    assert.equal(first.stopped.mock.callCount(), 1);
    assert.equal(second.adapter.observeHeaders.mock.callCount(), 1);
    assert.equal(main.headers[0].text, "Second provider");
  });

  it("reloads an open list once for a synchronous switch and clears it while waiting", async (t) => {
    const first = item("First");
    const second = item("Second");
    const third = item("Third");
    provider(t, first, "A");
    provider(t, second, "B");
    let publish;
    leases.push(
      main.consumeNavigationAdapter({
        handlesItem: (candidate) => candidate === third,
        observeHeaders: (_item, callback) => {
          publish = callback;
          return new Disposable();
        },
      }),
    );
    await activate(first);
    const list = main.navigationList;
    const results = [];
    t.mock.method(list.selectListHost, "isVisible", () => true);
    t.mock.method(list.selectList, "reload", () => {
      results.push(list.loadItems().items.map((entry) => entry.text));
    });

    await activate(second);
    assert.deepEqual(results, [["B"]]);
    await activate(third);
    assert.deepEqual(results, [["B"], []]);
    publish([{ text: "C", children: [] }]);
    assert.deepEqual(results, [["B"], [], ["C"]]);
  });

  it("observes a generic adapter again after returning from another pane item", async (t) => {
    const first = item("First");
    const second = item("Second");
    let text = "Original heading";
    const stopped = t.mock.fn();
    const adapter = {
      handlesItem: (candidate) => candidate === first,
      observeHeaders: t.mock.fn((_item, callback) => {
        callback([{ text, level: 1, children: [] }]);
        return new Disposable(stopped);
      }),
      navigateTo() {},
    };
    leases.push(main.consumeNavigationAdapter(adapter));
    await activate(first);
    await activate(second);
    text = "Changed while unobserved";
    await activate(first);

    assert.equal(adapter.observeHeaders.mock.callCount(), 2);
    assert.equal(stopped.mock.callCount(), 1);
    assert.equal(main.headers[0].text, text);
  });

  it("retargets saved navigation functions and editor metadata when a tree changes owner", (t) => {
    const { AdapterManager } = require("../../lib/adapter-manager");
    const manager = new AdapterManager();
    const first = item("First split");
    const second = item("Second split");
    const adapter = { navigateTo: t.mock.fn() };
    manager.active = adapter;
    const raw = [
      {
        text: "Parent",
        level: 1,
        editor: first,
        children: [{ text: "Child", level: 2, editor: first, children: [] }],
      },
    ];
    const headers = manager.buildHeaders(raw, first);
    const navigate = headers[0].children[0].navigate;

    manager.retargetHeaders(headers, second);
    navigate({ focus: false });

    assert.equal(headers[0].children[0].navigate, navigate);
    assert.deepEqual(globalThis.callArgs(adapter.navigateTo), [
      [
        second,
        headers[0].children[0],
        {
          focus: false,
        },
      ],
    ]);
    assert.equal(headers[0].editor, second);
    assert.equal(headers[0].children[0].editor, second);
    assert.equal(raw[0].editor, first);
    assert.equal(raw[0].children[0].editor, first);
  });
});
