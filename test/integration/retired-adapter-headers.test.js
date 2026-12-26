const { beforeEach, describe, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Disposable } = require("lumine");

beforeEach((t) => {
  for (const method of ["openExternal", "openPath", "showItemInFolder", "openApplication"])
    if (!(typeof lumine.shell[method]?.mock?.callCount === "function"))
      t.mock.method(lumine.shell, method, async () => {});
  if (!(typeof lumine.application.openWindow?.mock?.callCount === "function"))
    t.mock.method(lumine.application, "openWindow", async () => {});
});

describe("Navigation headers after adapter withdrawal", () => {
  let main, item, leases, disposed;
  beforeEach(async (t) => {
    if (lumine.packages.isPackageLoaded("navigation-panel"))
      await lumine.packages.unloadPackage("navigation-panel");
    globalThis.attachToDOM(lumine.workspace.getElement());
    leases = [];
    disposed = t.mock.fn();
    main = (await lumine.packages.activatePackage("navigation-panel")).mainModule;
    main.getNavigationTree();
  });
  afterEach(async () => {
    for (const lease of leases) lease.dispose();
    if (lumine.packages.isPackageLoaded("navigation-panel"))
      await lumine.packages.unloadPackage("navigation-panel");
    if (lumine.workspace.isTextEditor(item)) item.destroy();
    else if (item) await lumine.workspace.paneForItem(item)?.destroyItem(item, { force: true });
    await lumine.fileWatchClient.settlePendingTeardown();
  });
  async function start(textEditor = false) {
    if (textEditor) {
      const grammarPackage = await lumine.packages.activatePackage("language-javascript");
      await grammarPackage.resourceLoadPromise;
      item = await lumine.workspace.open();
      item.setGrammar(lumine.grammars.grammarForScopeName("source.js"));
      item.setText("//$// Built-in heading\nbody\n");
      await item.getBuffer().getLanguageMode().ready;
    } else {
      item = {
        element: document.createElement("div"),
        getTitle: () => "Owned document",
        canCopy: () => false,
      };
      const pane = lumine.workspace.getCenter().getActivePane();
      pane.addItem(item);
      pane.activateItem(item);
    }
    const lease = lumine.packages.serviceHub.provide("navigation.adapter", "1.0.0", {
      handlesItem: (candidate) => candidate === item,
      observeHeaders: (_item, callback) => {
        callback([{ text: "Adapter heading", level: 1, children: [] }], { instant: true });
        return new Disposable(disposed);
      },
      navigateTo: () => {},
    });
    leases.push(lease);
    await conditionPromise(() => main.headers?.[0]?.text === "Adapter heading");
    await waitForFrames(() => main.navigationTree.element.textContent.includes("Adapter heading"));
    return lease;
  }
  it("clears the current non-editor outline and stops its observer", async () => {
    const lease = await start();
    lease.dispose();
    await waitForFrames(() => true);
    assert.equal(main.headers, null);
    assert.equal(disposed.mock.callCount(), 1);
    assert.ok(!main.navigationTree.element.textContent.includes("Adapter heading"));
  });
  it("restores the built-in scanner for an editor after its adapter disappears", async () => {
    const lease = await start(true);
    lease.dispose();
    await waitForFrames(() => main.builtinEditorAdapter.activeObserver?.isUpdating === false);
    assert.equal(main.adapterManager.active, main.builtinEditorAdapter);
    assert.equal(main.headers?.[0]?.text, "Built-in heading");
    assert.equal(disposed.mock.callCount(), 1);
  });
  it("keeps a connected ordinary adapter outline until it is withdrawn", async () => {
    await start();
    assert.equal(main.editor, item);
    assert.equal(main.headers[0].text, "Adapter heading");
    assert.equal(disposed.mock.callCount(), 0);
  });
});
