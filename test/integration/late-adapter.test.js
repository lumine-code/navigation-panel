const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { Disposable } = require("lumine");

describe("navigation adapters arriving after the tree bootstrap", () => {
  let main, lease, item;

  beforeEach(async (t) => {
    await lumine.packages.deactivatePackage("navigation-panel");
    // Reproduce a cold panel even when an earlier spec has announced a text
    // editor. The adapter below is what wakes the full runtime in this test.
    const onHook = lumine.hooks.on.bind(lumine.hooks);
    t.mock.method(lumine.hooks, "on", (name, callback) =>
      name === "core:text-editor-used" ? new Disposable() : onHook(name, callback),
    );
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage(path.resolve(__dirname, "../.."))).mainModule;
  });

  afterEach(async () => {
    lease?.dispose();
    if (item) await lumine.workspace.paneForItem(item)?.destroyItem(item, true);
    await lumine.packages.deactivatePackage("navigation-panel");
  });

  it("keeps a late adapter discoverable when its pane item is opened afterwards", async (t) => {
    assert.equal(main._objectsReady, true);
    assert.equal(main._runtimeReady, false);
    item = {
      element: document.createElement("div"),
      getTitle: () => "Document from an adapter",
      canCopy: () => false,
    };
    const adapter = {
      handlesItem: (candidate) => candidate === item,
      observeHeaders: (_item, callback) => {
        callback([{ text: "A real section", level: 1, children: [] }], { instant: true });
        return new Disposable();
      },
      navigateTo: t.mock.fn(),
    };
    lease = main.consumeNavigationAdapter(adapter);
    assert.equal(main.adapterManager.getForItem(item), adapter);
    await flushMicrotasks(20);
    assert.equal(main._runtimeReady, true);
    const pane = lumine.workspace.getCenter().getActivePane();
    pane.addItem(item);
    pane.activateItem(item);
    assert.equal(main.editor, item);
    assert.equal(main.headers[0].text, "A real section");
    assert.equal(main.navigationTree, null);
  });

  it("withdraws a late adapter even when its lease retires before the runtime wakes", async () => {
    assert.equal(main._objectsReady, true);
    assert.equal(main._runtimeReady, false);
    const candidate = {};
    const adapter = { handlesItem: (item) => item === candidate };
    lease = main.consumeNavigationAdapter(adapter);
    assert.equal(main.adapterManager.getForItem(candidate), adapter);
    lease.dispose();
    assert.equal(main.adapterManager.getForItem(candidate), null);
    await flushMicrotasks(20);
    assert.equal(main._runtimeReady, false);
    assert.equal(main.navigationAdapters.has(adapter), false);
  });
});
