const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

const packageRoot = path.join(__dirname, "../..");

describe("navigation-panel with split editors sharing a buffer", () => {
  let main, tree, leftPane, rightPane, leftEditor, rightEditor;

  function headerTexts(selector) {
    return Array.from(tree.element.querySelectorAll(selector)).map((element) =>
      element.querySelector(".navigation-text").textContent.trim(),
    );
  }

  async function expectPanelFor(editor, section) {
    const child = `${section} child`;
    await waitForFrames(
      () =>
        main.editor === editor &&
        main.headers?.length === 2 &&
        headerTexts(".navigation-block.current").join() === child &&
        headerTexts(".navigation-block.visible").join() === `${section},${child}`,
      { description: `outline tracing ${section} in the active split` },
    );
    assert.equal(main.builtinEditorAdapter.activeObserver.editor, editor);
    assert.deepEqual(headerTexts(".navigation-block.current"), [child]);
    assert.deepEqual(headerTexts(".navigation-block.visible"), [section, child]);
  }

  beforeEach(async (t) => {
    const workspaceElement = lumine.views.getView(lumine.workspace);
    workspaceElement.style.width = "800px";
    workspaceElement.style.height = "400px";
    globalThis.attachToDOM(workspaceElement);
    lumine.config.set("navigation-panel.panel.traceVisible", true);
    lumine.config.set("navigation-panel.panel.visibility", 1);
    main = (await lumine.packages.activatePackage(packageRoot)).mainModule;
    const grammarPackage = await lumine.packages.activatePackage("language-javascript");
    await grammarPackage.resourceLoadPromise;
    leftEditor = await lumine.workspace.open();
    leftEditor.setGrammar(lumine.grammars.grammarForScopeName("source.js"));
    leftEditor.setText(
      [
        "//$// First",
        "//$$// First child",
        ...Array(38).fill(""),
        "//$// Second",
        "//$$// Second child",
        ...Array(38).fill(""),
      ].join("\n"),
    );
    leftEditor.setCursorBufferPosition([1, 0]);
    t.mock.method(
      leftEditor,
      "getVisibleRowRange",
      ((value) => () => {
        return value;
      })([0, 10]),
    );
    await leftEditor.getBuffer().getLanguageMode().ready;
    await waitForFrames(() => main.editor === leftEditor && main.headers?.length === 2);

    leftPane = lumine.workspace.paneForItem(leftEditor);
    rightPane = (
      await lumine.workspace.copyPaneItem(leftPane.getActiveItem(), {
        sourcePane: leftPane,
        splitDirection: "right",
      })
    ).pane;
    rightEditor = rightPane.getActiveItem();
    assert.notEqual(rightEditor, leftEditor);
    assert.equal(rightEditor.getBuffer(), leftEditor.getBuffer());
    rightEditor.setCursorBufferPosition([41, 0]);
    t.mock.method(
      rightEditor,
      "getVisibleRowRange",
      ((value) => () => {
        return value;
      })([40, 50]),
    );
    main.open();
    tree = main.navigationTree;
    await expectPanelFor(rightEditor, "Second");
  });

  afterEach(() => {
    lumine.config.unset("navigation-panel.panel.traceVisible");
    lumine.config.unset("navigation-panel.panel.visibility");
  });

  it("follows each split's cursor and viewport when focus moves left, right and left", async () => {
    for (const [pane, editor, section] of [
      [leftPane, leftEditor, "First"],
      [rightPane, rightEditor, "Second"],
      [leftPane, leftEditor, "First"],
    ]) {
      pane.activate();
      await expectPanelFor(editor, section);
      assert.equal(lumine.views.getView(editor).contains(document.activeElement), true);
    }
  });

  it("replaces visibility from a scrolled split when the next viewport matches the previous render", async (t) => {
    leftEditor.setCursorBufferPosition([41, 0]);
    leftEditor.getVisibleRowRange.mock.mockImplementation(
      ((value) => () => {
        return value;
      })([40, 50]),
    );
    rightEditor.getVisibleRowRange.mock.mockImplementation(
      ((value) => () => {
        return value;
      })([0, 10]),
    );
    main.builtinEditorAdapter.activeObserver.handleVisibleChange();
    await waitForFrames(
      () => headerTexts(".navigation-block.visible").join() === "First,First child",
      { description: "viewport-only tracing in the outgoing split" },
    );
    assert.deepEqual(headerTexts(".navigation-block.current"), ["Second child"]);

    const scrollToElement = t.mock.method(tree, "scrollToElement");
    leftPane.activate();
    await waitForFrames(
      () =>
        main.editor === leftEditor &&
        main.headers?.[0].children[0].visibility === 0 &&
        main.headers?.[1].children[0].visibility === 1,
      { description: "the incoming split's headers and viewport" },
    );
    await waitForFrames(() => true);
    assert.equal(main.builtinEditorAdapter.activeObserver.editor, leftEditor);
    assert.deepEqual(headerTexts(".navigation-block.current"), ["Second child"]);
    assert.deepEqual(headerTexts(".navigation-block.visible"), ["Second", "Second child"]);
    assert.ok(scrollToElement.mock.callCount() > 0);
    assert.equal(
      scrollToElement.mock.calls
        .at(-1)
        .arguments[0].querySelector(".navigation-text")
        .textContent.trim(),
      "Second",
    );
  });

  it("preserves viewport tracing when a cursor change redraws the same split", async (t) => {
    rightEditor.getVisibleRowRange.mock.mockImplementation(
      ((value) => () => {
        return value;
      })([0, 10]),
    );
    main.builtinEditorAdapter.activeObserver.handleVisibleChange();
    await waitForFrames(
      () => headerTexts(".navigation-block.visible").join() === "First,First child",
      { description: "viewport tracing before the cursor change" },
    );
    const publish = t.mock.method(main, "updateAdapterHeaders");

    rightEditor.setCursorBufferPosition([0, 0]);
    await waitForFrames(() => headerTexts(".navigation-block.current").join() === "First", {
      description: "the current header after the cursor change",
    });

    assert.ok(publish.mock.callCount() > 0);
    assert.equal(publish.mock.calls.at(-1).arguments[1]?.visibilityChanges, undefined);
    assert.deepEqual(headerTexts(".navigation-block.visible"), ["First", "First child"]);
  });

  it("retargets navigation actions to the active editor in the shared buffer", async (t) => {
    const navigate = t.mock.method(main.builtinEditorAdapter, "navigateTo");
    for (const [pane, editor, section, inactiveEditor] of [
      [leftPane, leftEditor, "First", rightEditor],
      [rightPane, rightEditor, "Second", leftEditor],
      [leftPane, leftEditor, "First", rightEditor],
    ]) {
      pane.activate();
      await expectPanelFor(editor, section);
      const inactivePosition = inactiveEditor.getCursorBufferPosition();
      await main.headers[0].navigate({ focus: false });
      assert.equal(navigate.mock.calls.at(-1).arguments[0], editor);
      assert.deepEqual(editor.getCursorBufferPosition().serialize(), [0, 0]);
      assert.deepEqual(inactiveEditor.getCursorBufferPosition(), inactivePosition);
      editor.setCursorBufferPosition([section === "First" ? 1 : 41, 0]);
      await expectPanelFor(editor, section);
    }
  });

  it("keeps the final split active after rapid switches and ignores inactive editor events", async (t) => {
    for (const pane of [leftPane, rightPane, leftPane, rightPane, leftPane, rightPane]) {
      pane.activate();
    }
    await expectPanelFor(rightEditor, "Second");
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const publish = t.mock.method(main, "updateAdapterHeaders");
    leftEditor.setCursorBufferPosition([0, 0]);
    leftEditor.getVisibleRowRange.mock.mockImplementation(
      ((value) => () => {
        return value;
      })([60, 70]),
    );
    lumine.views.getView(leftEditor).setScrollTop(300);
    t.mock.timers.tick(100);
    await flushMicrotasks();
    await expectPanelFor(rightEditor, "Second");
    assert.equal(publish.mock.callCount(), 0);
    assert.equal(main.editor, rightEditor);
    assert.equal(main.headers[1].children[0].currentCount, 1);
    assert.ok(main.headers[0].children[0].currentCount === 0);
  });
});
