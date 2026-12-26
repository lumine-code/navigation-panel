const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
describe("header command availability", () => {
  it("keeps source discovery meaningful but disables empty cached headers", async () => {
    const main = (await lumine.packages.activatePackage("navigation-panel")).mainModule;
    globalThis.attachToDOM(lumine.workspace.getElement());
    const available = () =>
      lumine.commands.canDispatch(lumine.workspace.getElement(), "navigation-panel:next-header");
    assert.equal(available(), false);
    const editor = await lumine.workspace.open();
    try {
      if (main._runtimeReady) {
        main.editor = editor;
        main.headers = [];
      } else assert.equal(available(), true);
      main._runtimeReady = true;
      main.editor = editor;
      main.headers = [];
      assert.equal(available(), false);
      main.headers = [{ row: 0 }];
      assert.equal(available(), true);
      main.headers = [];
      assert.equal(available(), false);
    } finally {
      editor.destroy();
      await lumine.packages.deactivatePackage("navigation-panel");
    }
  });
});
