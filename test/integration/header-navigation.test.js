const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const packageRoot = path.join(__dirname, "../..");

function pollUntil(condition, timeoutMs = 15000) {
  const start = performance.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      if (condition()) {
        resolve();
      } else if (performance.now() - start > timeoutMs) {
        reject(new Error("Timed out waiting for condition"));
      } else {
        requestAnimationFrame(check);
      }
    };
    check();
  });
}

describe("header navigation", () => {
  let main, editor, tree;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    main = (await lumine.packages.activatePackage(packageRoot)).mainModule;
    const grammarPackage = await lumine.packages.activatePackage("language-javascript");
    await grammarPackage.resourceLoadPromise;
    editor = await lumine.workspace.open();
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.js"));
    editor.setText(
      [
        "//$// First",
        "//$$// First child",
        ...Array(38).fill(""),
        "//$// Second",
        "//$$// Second child",
      ].join("\n"),
    );
    editor.setCursorBufferPosition([0, 0]);
    await editor.getBuffer().getLanguageMode().ready;
    await pollUntil(() => main.editor === editor && main.headers?.length === 2);
    main.open({ focus: true });
    tree = main.navigationTree;
    await pollUntil(
      () =>
        lumine.workspace.paneForItem(tree) &&
        tree.element.querySelectorAll(".navigation-block").length === 4,
    );
    await pollUntil(() => document.activeElement === tree.refs.navigationScroller);
    await pollUntil(
      () => tree.element.querySelector(".navigation-block.current")?.textContent.trim() === "First",
    );
  });

  for (const route of ["Enter", "left click"]) {
    for (const tracing of ["changed viewport", "unchanged viewport", "disabled"]) {
      it(`updates the active header after ${route} with tracing ${tracing}`, async (t) => {
        const observer = main.builtinEditorAdapter.activeObserver;
        const viewport = t.mock.method(
          editor,
          "getVisibleRowRange",
          ((value) => () => {
            return value;
          })(tracing === "changed viewport" ? [0, 10] : [0, 50]),
        );
        const scrollTop = t.mock.method(observer.editorView, "getScrollTop", () => 0);
        if (tracing === "disabled") {
          lumine.config.set("navigation-panel.panel.traceVisible", false);
        } else {
          observer.handleVisibleChange();
        }
        const navigate = t.mock.method(main.builtinEditorAdapter, "navigateTo");
        const publish = t.mock.method(main, "updateAdapterHeaders");
        tree.focusHeaderList();
        if (tracing === "changed viewport") {
          viewport.mock.mockImplementation(
            ((value) => () => {
              return value;
            })([40, 50]),
          );
          scrollTop.mock.mockImplementation(() => 1000);
        }

        if (route === "Enter") {
          const target = tree.refs.navigationScroller;
          for (let index = 0; index < 3; index++) {
            lumine.commands.dispatch(target, "navigation-panel:select-next-header");
          }
          lumine.commands.dispatch(target, "navigation-panel:select-previous-header");
          lumine.commands.dispatch(target, "navigation-panel:select-next-header");
          lumine.commands.dispatch(target, "navigation-panel:open-selected-header");
        } else {
          tree.element.querySelectorAll(".navigation-text")[3].click();
        }
        assert.equal(navigate.mock.callCount(), 1);
        await navigate.mock.calls.at(-1).result;

        assert.deepEqual(editor.getCursorBufferPosition().serialize(), [41, 0]);
        assert.equal(lumine.views.getView(editor).contains(document.activeElement), true);
        assert.equal(publish.mock.callCount(), 1);
        assert.equal(publish.mock.calls.at(-1)?.arguments[1]?.visibilityChanges, undefined);
        assert.equal(main.headers[0].currentCount, 0);
        assert.equal(main.headers[0].stackCount, 0);
        assert.equal(main.headers[1].currentCount, 0);
        assert.equal(main.headers[1].stackCount, 1);
        assert.equal(main.headers[1].children[0].currentCount, 1);
        assert.equal(main.headers[1].children[0].stackCount, 1);
        if (tracing === "changed viewport") {
          assert.equal(main.headers[0].children[0].visibility, 0);
          assert.equal(main.headers[1].children[0].visibility, 1);
          assert.equal(observer.lastScrollTop, 1000);
          assert.equal(publish.mock.calls.at(-1).arguments[1].scrollDirection, 1000);
        }
        await pollUntil(
          () =>
            tree.element
              .querySelector(".navigation-block.current")
              ?.textContent.includes("Second child"),
          1000,
        );
        assert.equal(tree.element.querySelectorAll(".navigation-block.current").length, 1);
        assert.equal(tree.element.querySelectorAll(".navigation-tree.stack").length, 2);
        if (tracing === "changed viewport") {
          viewport.mock.mockImplementation(
            ((value) => () => {
              return value;
            })([0, 10]),
          );
          scrollTop.mock.mockImplementation(() => 950);
          observer.handleVisibleChange();
          assert.equal(publish.mock.calls.at(-1).arguments[1].scrollDirection, -50);
        }
      });
    }
  }
});
