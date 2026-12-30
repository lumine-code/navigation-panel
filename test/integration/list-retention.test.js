const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { Disposable } = require("lumine");

describe("navigation list snapshots", () => {
  let main, list, host, adapter, lease, pane, first, second, publish, visits;

  function documentItem(title) {
    return {
      element: document.createElement("section"),
      getTitle: () => title,
      canCopy: () => false,
    };
  }

  function headings(owner, title, row = 10) {
    return [
      {
        id: "document",
        text: owner.getTitle(),
        editor: owner,
        children: [
          {
            id: "child",
            text: title,
            startPoint: { row, column: 0 },
            editor: owner,
            metadata: { owner },
            toggleProg: () => owner.getTitle(),
            children: [],
          },
        ],
      },
    ];
  }

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage(path.resolve(__dirname, "../.."))).mainModule;
    main.getNavigationTree();
    list = main.navigationList;
    host = list.selectListHost;
    first = documentItem("First");
    second = documentItem("Second");
    visits = [];
    adapter = {
      handlesItem: (item) => item === first || item === second,
      observeHeaders(item, callback) {
        publish = callback;
        callback(headings(item, "Title"));
        return new Disposable();
      },
      navigateTo(item, header, options) {
        visits.push([item.getTitle(), header.text, header.startPoint.row, options?.focus]);
      },
    };
    lease = main.consumeNavigationAdapter(adapter);
    pane = lumine.workspace.getCenter().getActivePane();
    pane.activateItem(first);
  });

  afterEach(async () => {
    host.hide();
    lease.dispose();
    await lumine.packages.deactivatePackage("navigation-panel");
    for (const item of [first, second]) await lumine.workspace.paneForItem(item)?.destroyItem(item);
  });

  it("releases closed-document actions even when the new document reuses the same IDs", async () => {
    await host.show();
    const old = list.selectList.getItems()[1];
    assert.equal(old.text, "First > Title");
    assert.equal(list.secondaryTextForItem(old), "Line 11");
    for (const key of ["editor", "metadata", "navigate", "toggleProg", "children"])
      assert.equal(Object.hasOwn(old, key), false, key);
    host.hide();
    pane.activateItem(second);
    assert.ok(!list.snapshot, "Retire the old document before reopening the list");
    await pane.destroyItem(first);
    list.confirmSelection(old);
    await host.show();
    const current = list.selectList.getItems()[1];
    assert.equal(current.text, "Second > Title");
    list.scrollSelection(old);
    list.confirmSelection(current);
    assert.deepEqual(visits, [["Second", "Title", 10, undefined]]);
    host.hide();
    publish(headings(second, "Moved", 28));
    await host.show();
    list.confirmSelection(current);
    list.scrollSelection(list.selectList.getItems()[1]);
    assert.deepEqual(visits, [
      ["Second", "Title", 10, undefined],
      ["Second", "Moved", 28, false],
    ]);
  });

  it("retries a snapshot closed before its first publication", async () => {
    const opening = host.show();
    host.hide();
    await opening;
    await host.show();
    assert.equal(list.selectList.getItems()[1]?.text, "First > Title");
  });

  it("uses the current split when an unchanged outline has been retargeted", async () => {
    await host.show();
    const row = list.selectList.getItems()[1];
    main.adapterManager.retargetHeaders(main.headers, second);
    list.scrollSelection(row);
    assert.deepEqual(visits, [["Second", "Title", 10, false]]);
  });

  it("refreshes the master list when a suspended action picker returns", async () => {
    await host.show();
    await list.selectList.selectIndex(1);
    const old = list.selectList.getItems()[1];
    await host.showActions();
    publish(headings(first, "Replacement", 2));
    list.scrollSelection(old);
    lumine.workspace.popModal();
    await conditionPromise(() => list.selectList.getItems()[1]?.text === "First > Replacement");
    list.scrollSelection(list.selectList.getItems()[1]);
    assert.deepEqual(visits, [["First", "Replacement", 2, false]]);
  });
});
