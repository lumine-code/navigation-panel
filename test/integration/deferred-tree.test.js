const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const packageRoot = path.resolve(__dirname, "../..");

describe("navigation with a closed outline", () => {
  let editor;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    const grammar = await lumine.packages.activatePackage("language-javascript");
    await grammar.resourceLoadPromise;
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("navigation-panel");
    editor?.destroy();
    editor = null;
  });

  async function openEditor() {
    editor = await lumine.workspace.open();
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.js"));
    editor.setText("//$// First\nconst a = 1;\n//$// Second\nconst b = 2;");
    editor.setCursorBufferPosition([3, 0]);
    await editor.getBuffer().getLanguageMode().ready;
  }

  it("tracks headings and navigates before the first panel command creates a view", async () => {
    const main = (await lumine.packages.activatePackage(packageRoot)).mainModule;
    await openEditor();
    await conditionPromise(
      () => main.editor === editor && main.headers?.[1]?.currentCount > 0,
      "the second section to become current",
    );
    assert.ok(!main.navigationTree);
    assert.deepEqual(
      main.getVisibleHeaderListItems().map((item) => item.text),
      ["First", "Second"],
    );
    assert.equal(main.provideNavigationHeaders().getFlattenHeaders().length, 2);
    assert.ok(lumine.commands.dispatch(editor.getElement(), "navigation-panel:previous-header"));
    await conditionPromise(() => main.headers[0].currentCount > 0, "heading navigation");
    assert.ok(!main.navigationTree);

    assert.ok(lumine.commands.dispatch(editor.getElement(), "navigation-panel:open"));
    const tree = main.navigationTree;
    assert.ok(tree && lumine.workspace.paneForItem(tree));
    await conditionPromise(
      () =>
        !tree.initializing &&
        tree.element.querySelector(".navigation-block.current")?.textContent.trim() === "First",
      "the first paint to show the current heading",
    );
    assert.ok(tree.headers === main.headers);
    tree.categoriesChange(["standard"], false);
    assert.equal(main.getVisibleHeaderListItems().length, 0);
  });

  it("keeps the active editor subscription when a saved tree precedes activation", async (t) => {
    await lumine.packages.activatePackage(packageRoot);
    await lumine.packages.deactivatePackage("navigation-panel");
    await openEditor();
    const center = lumine.workspace.getCenter();
    const observe = t.mock.method(center, "observeActivePaneItem");
    const tree = lumine.deserializers.deserialize({
      deserializer: "navigation-panel/NavigationTree",
    });
    const main = lumine.packages.getLoadedPackage("navigation-panel").mainModule;
    assert.ok(tree && main.navigationTree === tree);
    assert.ok(main.editor === editor);
    const observer = main.builtinEditorAdapter.activeObserver;
    assert.ok(observer);
    const calls = observe.mock.callCount();
    await lumine.packages.activatePackage(packageRoot);
    await flushMicrotasks();
    assert.ok(main.getNavigationTree() === tree);
    assert.ok(main.editor === editor);
    assert.ok(main.builtinEditorAdapter.activeObserver === observer);
    assert.equal(observe.mock.callCount(), calls);
    await conditionPromise(
      () => !tree.initializing && tree.headers?.length === 2,
      "restored outline",
    );
  });

  it("releases the editor observer without ever showing the panel", async () => {
    await openEditor();
    const main = (await lumine.packages.activatePackage(packageRoot)).mainModule;
    await conditionPromise(
      () => main.editor === editor && main.headers?.length === 2,
      "outline replay",
    );
    const observer = main.builtinEditorAdapter.activeObserver;
    assert.ok(observer && !main.navigationTree);
    await lumine.packages.deactivatePackage("navigation-panel");
    assert.ok(observer.destroyed);
    assert.ok(!main.navigationTree);
  });
});
