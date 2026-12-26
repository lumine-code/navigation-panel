const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

// Activate by path: resolving by name would need this checkout linked into
// ~/.lumine/packages-dev first.
const packageRoot = path.join(__dirname, "../..");

describe("navigation-panel item actions", () => {
  let list;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    const pkg = await lumine.packages.activatePackage(packageRoot);
    list = pkg.mainModule.navigationList;
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("navigation-panel");
  });

  it("derives its actions from the command registrations and the keymap", async () => {
    await list.selectListHost.show();
    const header = { id: "section", text: "Section", startPoint: { row: 4, column: 0 } };
    await list.selectList.setItems([header]);
    await list.selectList.selectIndex(0);
    const actions = list.selectList.getAvailableActions();

    assert.deepEqual(
      actions.map((action) => action.command),
      [
        "navigation-panel:open-selected-header",
        "navigation-panel:scroll",
        "select-list:toggle-keep-open",
      ],
    );
    const open = actions[0];
    assert.equal(open.name, "Open Selected Header");
    assert.equal(open.description, "Scroll the editor to the selected header.");
    assert.equal(open.primary, true);

    const scroll = actions[1];
    assert.equal(scroll.name, "Scroll");
    assert.equal(
      scroll.description,
      "Scroll the editor to the selected header, keeping the list open.",
    );
    assert.deepEqual(scroll.keystrokes, ["alt-enter"]);
    assert.equal(list.selectList.getItemId(header), "section");
  });

  it("shows the actions as a flow step and runs one against the master list", async (t) => {
    await list.selectListHost.show();
    const header = { id: "section", text: "Section", startPoint: { row: 4, column: 0 } };
    await list.selectList.setItems([header]);
    await list.selectList.selectIndex(0);

    await list.selectListHost.showActions();

    assert.deepEqual(lumine.workspace.getModalTrail(), ["Headers", "Actions"]);

    const spy = t.mock.method(list, "scrollSelection", () => {});
    lumine.workspace.popModal();
    await list.selectList.runAction("navigation-panel:scroll");

    assert.ok(spy.mock.callCount() > 0);
    assert.ok(list.selectListHost.isVisible());
  });

  it("opens the highlighted modal-list header through the reused command", async (t) => {
    await list.selectListHost.show();
    const header = { id: "section", text: "Section", startPoint: { row: 4, column: 0 } };
    await list.selectList.setItems([header]);
    await list.selectList.selectIndex(0);
    const confirm = t.mock.method(list, "confirmSelection", () => {});

    await lumine.commands.dispatch(
      list.selectList.getElement(),
      "navigation-panel:open-selected-header",
    );

    assert.deepEqual(
      confirm.mock.calls.map((call) => call.arguments),
      [[header]],
    );
  });

  for (const [command, callback] of [
    ["navigation-panel:open-selected-header", "didConfirmSelection"],
    ["navigation-panel:scroll", "didScrollSelection"],
  ]) {
    it(`waits for asynchronous ${command} navigation before finishing a kept-open action`, async (t) => {
      const header = { id: "section", text: "Section", startPoint: { row: 4, column: 0 } };
      let finish;
      const navigate = t.mock.method(
        list,
        callback,
        ((value) => () => {
          return value;
        })(new Promise((resolve) => (finish = resolve))),
      );
      await list.selectListHost.show();
      await list.selectList.setItems([header]);
      await list.selectList.setKeepOpen(true);

      const completion = list.selectList.runAction(command);
      await conditionPromise(() => navigate.mock.callCount() === 1);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(list.selectList.isActionPending(), true);
      finish("navigated");
      const result = await completion;

      assert.equal(result.status, "success");
      assert.deepEqual(result.value, ["navigated"]);
      assert.equal(list.selectListHost.isVisible(), true);
    });
  }
});
