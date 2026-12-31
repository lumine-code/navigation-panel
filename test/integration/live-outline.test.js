const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("live edits in the visible outline", () => {
  let main, tree, editor, buffer, outline, port, request;

  beforeEach(async (t) => {
    const workspace = lumine.workspace.getElement();
    workspace.style.cssText = "width:1100px;height:520px";
    globalThis.attachToDOM(workspace);
    main = (await lumine.packages.activatePackage(path.resolve(__dirname, "../.."))).mainModule;
    await (
      await lumine.packages.activatePackage("language-javascript")
    ).resourceLoadPromise;
    editor = await lumine.workspace.open();
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.js"));
    buffer = editor.getBuffer();
    editor.setText("//$// First\nbody\n//$// Target\nbody\n//$// Last");
    tree = main.open({ focus: false });
    port = tree.refs.navigationScroller;
    await waitForFrames(
      () => main.headers?.length === 3 && !tree.initializing && tree.canPatchRows,
      { description: "visible baseline outline" },
    );
    outline = main.builtinEditorAdapter.activeObserver.outline;
    // Withhold only the stop notification. A slow test runner must not turn
    // a fallback scan into an apparent live update.
    request = outline.request.bind(outline);
    t.mock.method(outline, "request", (event) => {
      if (!event) return request();
    });
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("navigation-panel");
    editor.destroy();
  });

  const published = () => main.editorSnapshot?.revision === buffer.getTextRevision();
  const live = () => conditionPromise(() => published() && tree.canPatchRows, "live publication");
  async function filter() {
    tree.refs.searchEditor.setText("target");
    await waitForFrames(() => tree.searches?.length === 1 && tree.canPatchRows, {
      description: "one matching section",
    });
    tree.selectAdjacentHeader(1);
    assert.ok(port.querySelector(".navigation-block.selected"));
  }
  async function withheld() {
    assert.ok(outline.refresh, "Scheduled a local check");
    await conditionPromise(() => !outline.refresh && !outline.task, "local check finished");
    assert.ok(!published(), "Keep the last valid revision");
  }
  const replace = (start, end, text) =>
    buffer.setTextInRange(
      [
        [2, start],
        [2, end],
      ],
      text,
    );

  it("uses the same scan for the live panel, marker layers and final stop", async (t) => {
    const scan = t.mock.method(outline, "scan");
    const full = t.mock.method(
      require("../../lib/scanner-abstract").ScannerAbstract.prototype,
      "getHeaders",
    );
    const publish = t.mock.method(outline, "publish");
    const prior = main.headers[1];
    buffer.insert([2, 3], "$");
    await live();
    assert.ok(main.headers[0].children[0] === prior, "Move the existing heading");
    assert.equal(prior.revel, 2);
    assert.ok(main.markers.getLayer(editor, 2).findMarkers({ startRow: 2 }).length);
    assert.ok(port.textContent.includes("Target"));
    await filter();
    const score = t.mock.method(lumine.tools.fuzzyMatcher, "score");
    for (const char of " abc") buffer.insert([2, Infinity], char);
    await live();
    assert.equal(port.querySelector(".navigation-text").textContent, "Target abc");
    assert.equal(score.mock.callCount(), 1, "Score the preview and publication only once");
    buffer.insert([2, 0], "//$// Added\n");
    await live();
    assert.equal(port.querySelector(".badge").textContent, "4");
    buffer.delete([
      [2, 0],
      [3, 0],
    ]);
    await live();
    assert.equal(port.querySelector(".badge").textContent, "3");
    request({
      get changes() {
        throw new Error("Do not compact the settled batch twice");
      },
    });
    assert.equal(scan.mock.callCount(), 4);
    assert.equal(publish.mock.callCount(), 4);
    assert.equal(full.mock.callCount(), 0);
  });

  it("retains a selected hit through incomplete syntax, an empty title and a partial replacement", async () => {
    await filter();
    const selected = port.querySelector(".selected");
    const key = tree.selectedNavigationKey;
    const target = main.headers[1];
    for (const [start, end, text] of [
      [2, 3, ""],
      [6, Infinity, ""],
      [6, Infinity, "Ta"],
    ]) {
      replace(start, end, text);
      await withheld();
      assert.ok(port.querySelector(".selected") === selected, "No intermediate empty result");
      assert.equal(tree.rowsSuspended, false);
      assert.equal(tree.selectedNavigationKey, key);
      assert.equal(target.text, "Target");
      replace(0, Infinity, "//$// Target");
      await live();
      assert.ok(main.headers[1] === target, "Retain the heading");
      assert.ok(port.querySelector(".selected") === selected, "Retain the row");
    }
    replace(2, 3, "");
    await withheld();
    request({ changes: [] });
    await live();
    assert.equal(main.headers.length, 2);
    assert.equal(tree.selectedNavigationKey, null);
    assert.ok(port.querySelector(".panel-empty-state"));
  });

  it("keeps a Markdown heading when only the hash and space remain", async (t) => {
    const grammar = { scopeName: "source.gfm" };
    t.mock.method(editor, "getGrammar", () => grammar);
    editor.setText("# First\nbody\n# Target\nbody\n# Last");
    request();
    await live();
    await filter();
    const selected = port.querySelector(".selected");
    replace(2, Infinity, "");
    await withheld();
    assert.ok(
      port.querySelector(".selected") === selected,
      "Keep the old title during replacement",
    );
    replace(2, Infinity, "New Target");
    await live();
    assert.ok(port.querySelector(".selected") === selected, "Patch the retained match");
    assert.equal(selected.querySelector(".navigation-text").textContent, "New Target");
  });

  it("publishes a deliberate prefix removal without waiting for the stop", async () => {
    const last = main.headers[2];
    replace(0, 6, "");
    await live();
    assert.ok(main.headers[1] === last, "Keep the following heading");
    assert.equal(main.headers.length, 2);
    buffer.undo();
    await live();
    assert.equal(main.headers[1].text, "Target");
  });

  it("does not promote body edits or unsupported changes into an early scan", async (t) => {
    const scan = t.mock.method(outline, "scan");
    const full = t.mock.method(
      require("../../lib/scanner-abstract").ScannerAbstract.prototype,
      "getHeaders",
    );
    buffer.insert([1, 0], "text ");
    await withheld();
    assert.equal(scan.mock.callCount(), 0);
    request({ changes: [] });
    await live();
    assert.equal(scan.mock.callCount(), 0);
    buffer.insert([2, 3], "!");
    await withheld();
    assert.equal(full.mock.callCount(), 0);
    request({ changes: [] });
    await live();
    assert.equal(full.mock.callCount(), 1);
    assert.ok(port.querySelector(".navigation-block.error"));
  });

  it("drops superseded frames and uses the filter in effect at publication", async () => {
    buffer.insert([2, Infinity], " one");
    const first = outline.refresh;
    buffer.insert([2, Infinity], " two");
    const current = outline.refresh;
    assert.ok(current !== first && current.deadline === first.deadline, "Bound a typing burst");
    outline.refreshPanel(first);
    assert.ok(!published() && outline.refresh === current, "Ignore a retired callback");
    await live();
    assert.equal(main.headers[1].text, "Target one two");
    await filter();
    replace(6, Infinity, "Other");
    tree.refs.searchEditor.setText("other");
    await waitForFrames(() => tree.displayedQuery === "other" && tree.canPatchRows, {
      description: "replacement query",
    });
    // A query taking over the write can postpone the edit until settlement.
    if (!published()) request({ changes: [] });
    await live();
    assert.equal(port.querySelector(".navigation-text").textContent, "Other");
  });

  it("does not update a hidden dock or replay a retired frame after disposal", async (t) => {
    t.after(() => lumine.config.unset("navigation-panel.panel.traceVisible"));
    lumine.config.set("navigation-panel.panel.traceVisible", false);
    await waitForFrames(() => tree.canPatchRows, { description: "disabled viewport tracing" });
    buffer.insert([2, Infinity], " A");
    await live();
    const dock = lumine.workspace.paneContainerForItem(tree);
    const render = t.mock.method(tree, "render");
    buffer.insert([2, Infinity], " B");
    const pending = outline.refresh;
    assert.ok(pending);
    dock.hide();
    await conditionPromise(() => !outline.refresh, "hidden callback retired");
    assert.ok(!published());
    buffer.insert([2, Infinity], " C");
    assert.ok(!outline.refresh);
    request({ changes: [] });
    assert.equal(render.mock.callCount(), 0);
    dock.show();
    await waitForFrames(() => port.textContent.includes("Target A B C") && tree.canPatchRows, {
      description: "latest title on reveal",
    });
    buffer.insert([2, Infinity], " D");
    const last = outline.refresh;
    assert.ok(last);
    await lumine.packages.deactivatePackage("navigation-panel");
    assert.ok(!outline.refresh);
    outline.refreshPanel(last);
    assert.ok(!outline.cache && !outline.task, "No work after deactivation");
  });
});
