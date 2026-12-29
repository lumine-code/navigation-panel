const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { Disposable } = require("lumine");

const packageRoot = path.join(__dirname, "../..");

function pollUntil(condition, timeoutMs = 15000) {
  const start = performance.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      if (condition()) resolve();
      else if (performance.now() - start > timeoutMs)
        reject(new Error("Timed out waiting for render"));
      else requestAnimationFrame(check);
    };
    check();
  });
}

describe("navigation-panel adapter navigation", () => {
  let main, tree, leases;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    main = (await lumine.packages.activatePackage(packageRoot)).mainModule;
    tree = main.getNavigationTree();
    leases = [];
  });

  afterEach(async () => {
    for (const lease of leases) lease.dispose();
    await lumine.packages.deactivatePackage("navigation-panel");
  });

  it("reselects a grammar-specific adapter without switching tabs", async () => {
    await lumine.packages.activatePackage("language-javascript");
    const editor = await lumine.workspace.open();
    const previous = editor.getGrammar();
    const grammar = lumine.grammars.grammarForScopeName("source.js");
    let active = 0;
    const adapter = {
      handlesItem: (item) => item === editor && item.getGrammar() === grammar,
      observeHeaders(item, publish) {
        active++;
        publish([{ text: "Source", children: [] }]);
        return new Disposable(() => active--);
      },
      navigateTo() {},
    };
    leases.push(main.consumeNavigationAdapter(adapter));
    editor.setGrammar(grammar);
    await conditionPromise(() => active === 1, "adapter activated");
    editor.setGrammar(previous);
    await conditionPromise(() => active === 0, "adapter released");
    assert.equal(main.adapterManager.active, main.builtinEditorAdapter);
  });

  function attach(t, headers) {
    const item = {
      element: document.createElement("div"),
      getTitle: () => "Patch",
      canCopy: () => false,
    };
    let publish;
    const stopped = t.mock.fn();
    const navigateTo = t.mock.fn();
    const adapter = {
      handlesItem: (candidate) => candidate === item,
      observeHeaders: (_item, callback) => {
        publish = callback;
        callback(headers, { instant: true });
        return new Disposable(stopped);
      },
      navigateTo,
    };
    const lease = main.consumeNavigationAdapter(adapter);
    leases.push(lease);
    const pane = lumine.workspace.getCenter().getActivePane();
    pane.addItem(item);
    pane.activateItem(item);
    return {
      item,
      navigateTo,
      stopped,
      lease,
      publish: (next) => publish(next, { instant: true }),
    };
  }

  function file(id, text) {
    return {
      id,
      text,
      level: 1,
      startPoint: { row: 0, column: 0 },
      children: [
        {
          id: `${id}:chunk`,
          text: "Change",
          level: 2,
          startPoint: { row: 0, column: 0 },
          children: [],
        },
      ],
    };
  }

  it("highlights original letters and restores the full tree on Alt-click without a publication", async (t) => {
    const setup = attach(t, [file("first", "Ægir"), file("second", "Łódź")]);
    main.open();
    const search = tree.refs.searchEditor;
    for (const [query, label, highlighted] of [
      ["ae", "Ægir", "Æ"],
      ["gir", "Ægir", "gir"],
      ["lodz", "Łódź", "Łódź"],
    ]) {
      search.setText(query);
      await lumine.views.getNextUpdatePromise();
      const match = tree.element.querySelector(".navigation-text");
      assert.equal(match.textContent, label);
      assert.equal(match.querySelector(".character-match")?.textContent, highlighted);
    }
    tree.element
      .querySelector(".navigation-text")
      .dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true }));
    await lumine.views.getNextUpdatePromise();
    assert.equal(search.getText(), "");
    assert.equal(tree.searches, null);
    assert.equal(tree.element.querySelectorAll(".navigation-block").length, 4);
    assert.equal(setup.navigateTo.mock.callCount(), 1);
    assert.equal(setup.navigateTo.mock.calls[0].arguments[1].id, "second");
  });

  it("keeps same-row files distinct and preserves their collapsed state when reordered", async (t) => {
    const first = file("file:a", "First Change");
    const second = file("file:b", "Second Change");
    const setup = attach(t, [first, second]);
    main.open();
    await pollUntil(() => tree.element.querySelectorAll(".navigation-block").length === 4);
    tree.element.querySelector(".navigation-state-icon").click();
    await pollUntil(() => tree.element.querySelectorAll(".navigation-block").length === 3);

    setup.publish([second, first]);
    await pollUntil(
      () => tree.element.querySelector(".navigation-text")?.textContent === "Second Change",
    );
    const roots = tree.element.querySelector(".navigation-list").children;
    assert.equal(roots[0].querySelectorAll(".navigation-block").length, 2);
    assert.equal(roots[1].querySelectorAll(".navigation-block").length, 1);
  });

  it("retains same-row file and chunk identities in flattened search and the modal list", async (t) => {
    const setup = attach(t, [file("file:a", "First Change"), file("file:b", "Second Change")]);
    main.open();
    tree.searchQuery = "Change";
    tree.update(main.headers, { instant: true });
    await pollUntil(() => tree.element.querySelectorAll(".navigation-block").length === 4);
    assert.equal(new Set(tree.searches.map((header) => header.id)).size, 4);
    const texts = tree.element.querySelectorAll(".navigation-text");
    for (const text of texts) text.click();
    assert.equal(new Set(globalThis.callArgs(setup.navigateTo).map((args) => args[1].id)).size, 4);

    const items = main.getVisibleHeaderListItems();
    assert.equal(
      new Set(items.map((header) => main.navigationList.selectList.getItemId(header))).size,
      4,
    );
    assert.equal(items[1].text, "First Change > Change");
  });

  it("generates unique identities for duplicate entries without inventing document rows", async (t) => {
    const headers = [
      { text: "Metadata Change", level: 1, children: [] },
      { text: "Metadata Change", level: 1, children: [] },
    ];
    const setup = attach(t, headers);
    const ids = main.headers.map((header) => header.id);
    assert.equal(new Set(ids).size, 2);
    assert.equal(
      main.headers.every((header) => header.startPoint === undefined),
      true,
    );
    setup.publish(headers);
    assert.deepEqual(
      main.headers.map((header) => header.id),
      ids,
    );

    main.open();
    tree.searchQuery = "Change";
    tree.update(main.headers, { instant: true });
    await pollUntil(() => tree.element.querySelectorAll(".navigation-block").length === 2);
    assert.equal(tree.element.querySelectorAll(".badge").length, 0);
    assert.equal(main.navigationList.secondaryTextForItem(main.headers[0]), undefined);
  });

  it("generates stable default identities for duplicate rows and preserves explicit IDs", (t) => {
    const headers = [
      { text: "First", level: 1, startPoint: { row: 0, column: 0 }, children: [] },
      { text: "Second", level: 1, startPoint: { row: 0, column: 0 }, children: [] },
      { id: "explicit", text: "Third", level: 1, children: [] },
    ];
    const setup = attach(t, headers);
    const ids = main.headers.map((header) => header.id);
    assert.equal(new Set(ids).size, 3);
    setup.publish(headers.map((header) => ({ ...header, text: `${header.text} renamed` })));
    assert.deepEqual(
      main.headers.map((header) => header.id),
      ids,
    );
  });

  it("moves next and previous from the current non-text entry and wraps", (t) => {
    const headers = [file("file:a", "First"), file("file:b", "Second")];
    headers[0].stackCount = 1;
    headers[0].children[0].currentCount = 1;
    const setup = attach(t, headers);
    const collect = t.mock.method(main, "getVisibleHeadersFromTree");

    main.navigateHeader(1);
    assert.equal(setup.navigateTo.mock.calls.at(-1).arguments[1].id, "file:b");
    main.navigateHeader(1);
    assert.equal(setup.navigateTo.mock.calls.at(-1).arguments[1].id, "file:b:chunk");
    main.navigateHeader(1);
    assert.equal(setup.navigateTo.mock.calls.at(-1).arguments[1].id, "file:a");
    main.navigateHeader(-1);
    assert.equal(setup.navigateTo.mock.calls.at(-1).arguments[1].id, "file:b:chunk");
    assert.equal(collect.mock.callCount(), 1);

    setup.publish(headers);
    main.navigateHeader(-1);
    assert.equal(collect.mock.callCount(), 2);
    assert.equal(setup.navigateTo.mock.calls.at(-1).arguments[1].id, "file:a");
  });

  it("uses the deepest active ancestor when a non-text item has no current entry", (t) => {
    const headers = [file("file:a", "First"), file("file:b", "Second")];
    headers[0].stackCount = 1;
    headers[0].children[0].stackCount = 1;
    const setup = attach(t, headers);
    main.navigateHeader(1);
    assert.equal(setup.navigateTo.mock.calls.at(-1).arguments[1].id, "file:b");
  });

  it("applies category changes to cached list items and the next header", async (t) => {
    const setup = attach(t, [
      { text: "Plain", children: [] },
      { text: "Styled", classList: ["separator"], children: [] },
      { text: "Info", classList: ["info"], children: [] },
      { text: "Error", classList: ["error"], children: [] },
    ]);
    const load = () => main.navigationList.loadItems()?.items.map((item) => item.text);
    const all = ["Plain", "Styled", "Info", "Error"];
    assert.deepEqual(load(), all);
    assert.equal(load(), undefined);
    main.navigateHeader(1);
    assert.equal(setup.navigateTo.mock.calls.at(-1).arguments[1].text, "Plain");

    tree.categoriesChange(["standard"], false);
    await lumine.views.getNextUpdatePromise();
    assert.deepEqual(load(), ["Info", "Error"]);
    assert.deepEqual(
      Array.from(tree.element.querySelectorAll(".navigation-text"), (item) => item.textContent),
      ["Info", "Error"],
    );
    main.navigateHeader(1);
    assert.equal(setup.navigateTo.mock.calls.at(-1).arguments[1].text, "Info");

    await tree.destroy();
    assert.deepEqual(load(), all);
    main.navigateHeader(1);
    assert.equal(setup.navigateTo.mock.calls.at(-1).arguments[1].text, "Plain");
  });

  it("stops observers and resets navigation when the active item or provider changes", (t) => {
    const first = attach(t, [file("file:a", "First"), file("file:b", "Second")]);
    main.navigateHeader(1);
    main.navigateHeader(1);
    assert.equal(main.currentHeaderIndex, 1);
    const second = attach(t, [file("file:c", "Third")]);
    assert.equal(first.stopped.mock.callCount(), 1);
    assert.equal(main.currentHeaderIndex, -1);
    main.navigateHeader(-1);
    assert.equal(second.navigateTo.mock.calls.at(-1).arguments[1].id, "file:c:chunk");

    second.lease.dispose();
    assert.equal(second.stopped.mock.callCount(), 1);
    assert.equal(main.headers, null);
    assert.equal(main.currentHeaderIndex, -1);
    assert.doesNotThrow(() => main.navigateHeader(1));
  });
});
