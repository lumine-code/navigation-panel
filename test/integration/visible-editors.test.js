const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { CompositeDisposable } = require("lumine");

describe("navigation markers in visible editors", () => {
  const initial = "//$// First\nconst x = 1;\n//$// Second\n";
  const edited = "// First\nconst x = 1;\n//$// Second\nconst y = 2;\n//$// Third\n";
  let directory, main, subscriptions, first, second;

  beforeEach(async () => {
    subscriptions = new CompositeDisposable();
    directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "navigation-"));
    const workspace = lumine.workspace.getElement();
    workspace.style.cssText = "width: 1100px; height: 500px;";
    globalThis.attachToDOM(workspace);
    const grammar = await lumine.packages.activatePackage("language-javascript");
    await grammar.resourceLoadPromise;
  });

  afterEach(async () => {
    subscriptions.dispose();
    await lumine.packages.deactivatePackage("navigation-panel");
    first?.destroy();
    second?.destroy();
    first = second = null;
    lumine.config.unset("navigation-panel.editor.markLines");
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  });

  async function waitForOutline(editor, title) {
    await conditionPromise(
      () =>
        main.editor === editor &&
        editor.getElement().isVisible() &&
        main.headers?.[0]?.text === title &&
        !main.navigationTree.initializing &&
        main.navigationTree.element.querySelector(".navigation-text")?.textContent.trim() === title,
      `visible editor and panel showing ${title}`,
    );
  }

  async function openFirst(markLines = true) {
    lumine.config.set("navigation-panel.editor.markLines", markLines);
    main = (await lumine.packages.activatePackage(path.resolve(__dirname, "../.."))).mainModule;
    const file = path.join(directory, "first.js");
    fs.writeFileSync(file, initial);
    first = await lumine.workspace.open(file);
    main.open();
    await waitForOutline(first, "First");
  }

  async function openOther(split) {
    const file = path.join(directory, "other.js");
    fs.writeFileSync(file, "//$// Other\n");
    second = await lumine.workspace.open(file, { split });
    await waitForOutline(second, "Other");
    await conditionPromise(
      () => first.getElement().isVisible() === Boolean(split),
      "first tab visibility",
    );
  }

  function attachOverview(t, editor) {
    const provider = main.provideMarkerLayer();
    const layer = {
      editor,
      cache: new Map(),
      disposables: new CompositeDisposable(),
      update: t.mock.fn(),
    };
    subscriptions.add(layer.disposables);
    provider.initialize(layer);
    const rows = () => provider.getItems(layer).map((item) => item.row);
    return {
      rows,
      update: layer.update,
      waitForRows: (expected) =>
        conditionPromise(
          () => rows().join() === expected.join(),
          `overview rows ${expected} in ${editor.getTitle()}`,
        ),
    };
  }

  function lineRows(editor) {
    return Object.values(editor.decorationsStateForScreenRowRange(0, editor.getScreenLineCount()))
      .filter(({ properties }) => properties.class?.split(" ").includes("navigation-marker"))
      .map(({ bufferRange }) => bufferRange.start.row)
      .sort((a, b) => a - b);
  }

  function trackScans(t) {
    const { ScannerAbstract } = require("../../lib/scanner-abstract");
    return t.mock.method(ScannerAbstract.prototype, "getHeaders");
  }

  async function changeFirst(change) {
    let stopped;
    subscriptions.add(first.onDidStopChanging((event) => (stopped = event)));
    change();
    await conditionPromise(() => stopped && first.getText() === edited, "settled source change");
    return stopped.origin;
  }

  it("refreshes a visible inactive file on disk reload without publishing it as the active outline", async (t) => {
    await openFirst();
    const overview = attachOverview(t, first);
    assert.deepEqual(overview.rows(), [0, 2]);
    assert.deepEqual(lineRows(first), [0, 2]);
    await openOther("right");
    await first.getBuffer().getFileWatchStartPromise();
    const service = main.provideNavigationHeaders();
    const published = t.mock.fn();
    subscriptions.add(service.onDidUpdateHeaders(published));
    const rendered = t.mock.method(main.navigationTree, "update");
    const scans = trackScans(t);
    overview.update.mock.resetCalls();

    const origin = await changeFirst(() => fs.writeFileSync(first.getPath(), edited));
    assert.equal(origin, "reload");
    await overview.waitForRows([2, 4]);
    assert.equal(first.getElement().isVisible(), true);
    assert.deepEqual(lineRows(first), [2, 4]);
    assert.deepEqual(overview.rows(), [2, 4]);
    assert.ok(overview.update.mock.callCount() > 0);
    assert.equal(service.getEditor(), second);
    assert.deepEqual(
      service.getFlattenHeaders().map((header) => header.text),
      ["Other"],
    );
    assert.equal(published.mock.callCount(), 0);
    assert.equal(rendered.mock.callCount(), 0);
    assert.equal(scans.mock.callCount(), 1);

    lumine.workspace.paneForItem(first).activate();
    await waitForOutline(first, "Second");
    assert.equal(scans.mock.callCount(), 1);
  });

  it("shares one local scan and one set of line markers across copies of a buffer", async (t) => {
    await openFirst();
    const left = attachOverview(t, first);
    const scans = trackScans(t);
    const { ScannerAbstract } = require("../../lib/scanner-abstract");
    const local = t.mock.method(ScannerAbstract.prototype, "scanEditedRows");
    const { pane } = await lumine.workspace.copyPaneItem(first, {
      sourcePane: lumine.workspace.paneForItem(first),
      splitDirection: "right",
    });
    second = pane.getActiveItem();
    await waitForOutline(second, "First");
    assert.ok(second.getBuffer() === first.getBuffer(), "The copies share one buffer");
    const right = attachOverview(t, second);
    assert.deepEqual(right.rows(), [0, 2]);
    assert.equal(scans.mock.callCount(), 0);

    await changeFirst(() => first.setText(edited));
    await waitForOutline(second, "Second");
    await Promise.all([left.waitForRows([2, 4]), right.waitForRows([2, 4])]);
    assert.equal(scans.mock.callCount(), 0);
    assert.equal(local.mock.callCount(), 1);
    assert.deepEqual(lineRows(first), [2, 4]);
    assert.deepEqual(lineRows(second), [2, 4]);
    assert.deepEqual(left.rows(), [2, 4]);
    assert.deepEqual(right.rows(), [2, 4]);
  });

  it("defers changes in a hidden tab until reveal even with an attached overview", async (t) => {
    await openFirst();
    const overview = attachOverview(t, first);
    await openOther();
    const scans = trackScans(t);
    await changeFirst(() => first.setText(edited));
    await waitForFrames(() => true);
    assert.equal(scans.mock.callCount(), 0);

    lumine.workspace.paneForItem(first).activateItem(first);
    await waitForOutline(first, "Second");
    await overview.waitForRows([2, 4]);
    assert.equal(scans.mock.callCount(), 1);
    assert.deepEqual(lineRows(first), [2, 4]);
    assert.deepEqual(overview.rows(), [2, 4]);
  });

  it("keeps the overview current without line decorations or an active outline for that file", async (t) => {
    await openFirst(false);
    await openOther("right");
    const overview = attachOverview(t, first);
    await overview.waitForRows([0, 2]);
    assert.deepEqual(overview.rows(), [0, 2]);
    await changeFirst(() => first.setText(edited));
    await overview.waitForRows([2, 4]);
    assert.deepEqual(lineRows(first), []);
    assert.deepEqual(overview.rows(), [2, 4]);
    assert.equal(main.editor, second);
  });

  it("catches up when a tab becomes visible in a pane that stays inactive", async (t) => {
    await openFirst();
    const pane = lumine.workspace.paneForItem(first);
    const overview = attachOverview(t, first);
    await openOther("right");
    const temporary = lumine.workspace.buildTextEditor();
    try {
      pane.activateItem(temporary);
      await conditionPromise(() => !first.getElement().isVisible(), "hidden tab in the left pane");
      const scans = trackScans(t);
      await changeFirst(() => first.setText(edited));
      await waitForFrames(() => true);
      assert.equal(scans.mock.callCount(), 0);

      pane.activateItem(first);
      await overview.waitForRows([2, 4]);
      assert.equal(first.getElement().isVisible(), true);
      assert.deepEqual(lineRows(first), [2, 4]);
      assert.equal(scans.mock.callCount(), 1);
      assert.equal(main.editor, second);
      assert.equal(main.headers[0].text, "Other");
    } finally {
      temporary.destroy();
    }
  });

  it("updates the current header without requesting new overview items", async (t) => {
    await openFirst();
    const overview = attachOverview(t, first);
    overview.update.mock.resetCalls();
    first.setCursorBufferPosition([2, 0]);
    await conditionPromise(() => main.headers[1].currentCount === 1, "current second header");
    assert.equal(overview.update.mock.callCount(), 0);
  });

  it("uses cached headings for marker toggles and leaves the overview enabled", async (t) => {
    await openFirst();
    await openOther("right");
    const overview = attachOverview(t, first);
    overview.update.mock.resetCalls();
    const scans = trackScans(t);
    const toggle = () =>
      lumine.commands.dispatch(lumine.workspace.getElement(), "navigation-panel:markers-toggle");
    await toggle();
    assert.deepEqual(lineRows(first), []);
    assert.deepEqual(lineRows(second), []);
    assert.deepEqual(overview.rows(), [0, 2]);
    await toggle();
    assert.deepEqual(lineRows(first), [0, 2]);
    assert.deepEqual(lineRows(second), [0]);
    assert.equal(scans.mock.callCount(), 0);
    assert.equal(overview.update.mock.callCount(), 0);
  });

  it("clears a hidden file on None and waits for reveal before restoring its markers", async (t) => {
    await openFirst();
    const overview = attachOverview(t, first);
    const grammar = first.getGrammar();
    await openOther();
    const scans = trackScans(t);
    lumine.grammars.assignGrammar(first, lumine.grammars.nullGrammar);
    assert.equal(main.markers.getLayer(first, 1), undefined);
    assert.deepEqual(overview.rows(), []);
    lumine.grammars.assignGrammar(first, grammar);
    await waitForFrames(() => true);
    assert.equal(scans.mock.callCount(), 0);
    lumine.workspace.paneForItem(first).activateItem(first);
    await waitForOutline(first, "First");
    assert.equal(scans.mock.callCount(), 1);
    assert.deepEqual(overview.rows(), [0, 2]);
  });

  it("cancels a queued scan after a rapid return to None", async (t) => {
    await openFirst();
    const overview = attachOverview(t, first);
    const grammar = first.getGrammar();
    const scans = trackScans(t);
    lumine.grammars.assignGrammar(first, lumine.grammars.nullGrammar);
    lumine.grammars.assignGrammar(first, grammar);
    lumine.grammars.assignGrammar(first, lumine.grammars.nullGrammar);
    await waitForFrames(() => true);
    assert.equal(scans.mock.callCount(), 0);
    assert.equal(main.headers, null);
    assert.deepEqual(overview.rows(), []);
    assert.deepEqual(lineRows(first), []);
  });

  it("keeps an adapter's positions until withdrawal, including when it owns line decorations", async (t) => {
    await openFirst();
    const overview = attachOverview(t, first);
    const scans = trackScans(t);
    const lease = main.consumeNavigationAdapter({
      handlesItem: (item) => item === first,
      managesEditorMarkers: true,
      observeHeaders: (_item, publish) => {
        publish([{ text: "Owned", level: 1, startPoint: { row: 1, column: 0 }, children: [] }]);
      },
    });
    subscriptions.add(lease);
    assert.deepEqual(overview.rows(), [1]);
    assert.deepEqual(lineRows(first), []);
    await changeFirst(() => first.setText(edited));
    await waitForFrames(() => true);
    assert.equal(scans.mock.callCount(), 0);
    assert.deepEqual(overview.rows(), [1]);
    lease.dispose();
    await waitForOutline(first, "Second");
    assert.deepEqual(overview.rows(), [2, 4]);
    assert.deepEqual(lineRows(first), [2, 4]);
    assert.equal(scans.mock.callCount(), 1);
  });
});
