const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

const waitForHeader = (condition) =>
  globalThis.conditionPromise(condition, "the header list to settle", 15000, 16);

describe("header click at the bottom of an overflowing list", () => {
  let main, editor, tree, controller;

  beforeEach(async () => {
    const workspace = lumine.workspace.getElement();
    workspace.style.cssText = "width:1100px;height:520px";
    globalThis.attachToDOM(workspace);
    main = (await lumine.packages.activatePackage(path.join(__dirname, "../.."))).mainModule;
    lumine.config.set("navigation-panel.panel.textWrap", false);
    const grammar = await lumine.packages.activatePackage("language-javascript");
    await grammar.resourceLoadPromise;
    editor = await lumine.workspace.open();
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.js"));
    editor.setText(
      Array.from(
        { length: 80 },
        (_, index) => `//$// Section ${index}: ${"long header ".repeat(12)}`,
      ).join("\n"),
    );
    await editor.getBuffer().getLanguageMode().ready;
    main.open({ focus: true });
    tree = main.navigationTree;
    if (tree.textWrap) {
      lumine.commands.dispatch(tree.element, "navigation-panel:text-wrap-toggle");
    }
    tree.element.style.cssText = "width:280px;height:240px;max-height:240px";
    await waitForHeader(() => tree.element.querySelectorAll(".navigation-text").length === 80);
    await waitForHeader(() => document.activeElement === tree.refs.navigationScroller);
    await waitForHeader(() => !tree.initializing);
    controller = lumine.scrollbars.attach(tree.refs.navigationScroller, {
      kind: "panel",
      layout: "overlay",
      policy: "always",
    });
  });

  afterEach(async () => {
    controller?.dispose();
    await lumine.packages.deactivatePackage("navigation-panel");
  });

  it("keeps the end space and scroll position through every frame after navigation", async () => {
    const scroller = tree.refs.navigationScroller;
    await waitForHeader(
      () =>
        controller.publicGeometry?.scrollEndInset > 0 &&
        controller.publicGeometry.scrollHeight === scroller.scrollHeight &&
        !controller.manager.pending &&
        !controller.manager.writeRequest &&
        controller.manager.dirty.size === 0,
    );
    assert.equal(controller.publicGeometry?.canScrollHorizontally, true);
    assert.equal(controller.publicGeometry?.canScrollVertically, true);
    assert.ok(controller.publicGeometry?.scrollEndInset > 0);
    assert.ok(controller.horizontal.element.getBoundingClientRect().height > 0, "Visible rail");
    await editor.whenGrammarSettled();
    main.builtinEditorAdapter.refreshVisible();
    await waitForHeader(() => !tree.scrollFrame.pending && !tree.dockReveal);
    scroller.scrollTop = scroller.scrollHeight;
    scroller.scrollLeft = 60;
    for (let frame = 0; frame < 4; frame++) await nextFrame();
    const endOffset = scroller.scrollTop;
    const horizontalOffset = scroller.scrollLeft;
    const lastHeader = tree.element.querySelectorAll(".navigation-text")[79];
    assert.ok(
      lastHeader.getBoundingClientRect().bottom <=
        controller.horizontal.element.getBoundingClientRect().top + 0.5,
      "Last header above the rail before clicking",
    );
    tree.animateScrollTo(0);
    assert.ok(tree.scrollFrame.pending, "An earlier follow can still be queued");
    lastHeader.click();
    assert.ok(!tree.scrollFrame.pending, "Click takes ownership immediately");

    for (let frame = 0; frame < 16; frame++) {
      await nextFrame();
      assert.equal(scroller.scrollTop, endOffset, `vertical position in frame ${frame}`);
      assert.equal(scroller.scrollLeft, horizontalOffset, `horizontal position in frame ${frame}`);
      assert.ok(
        lastHeader.getBoundingClientRect().bottom <=
          controller.horizontal.element.getBoundingClientRect().top + 0.5,
        `last header above horizontal rail in frame ${frame}`,
      );
    }
    assert.equal(editor.getCursorBufferPosition().row, 79);
    assert.equal(lumine.views.getView(editor).contains(document.activeElement), true);
  });
});
