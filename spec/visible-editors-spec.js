const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { CompositeDisposable } = require("lumine");

describe("navigation markers in visible editors", () => {
  const initial = "//$// First\nconst x = 1;\n//$// Second\n";
  const edited = "// First\nconst x = 1;\n//$// Second\nconst y = 2;\n//$// Third\n";
  let directory, main, subscriptions, first, second;

  beforeEach(async () => {
    jasmine.useRealClock();
    subscriptions = new CompositeDisposable();
    directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "navigation-"));
    const workspace = lumine.workspace.getElement();
    workspace.style.cssText = "width: 1100px; height: 500px;";
    jasmine.attachToDOM(workspace);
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
    main = (await lumine.packages.activatePackage(path.resolve(__dirname, ".."))).mainModule;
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

  function attachOverview(editor) {
    const provider = main.provideMarkerLayer();
    const layer = {
      editor,
      cache: new Map(),
      disposables: new CompositeDisposable(),
      update: jasmine.createSpy("update"),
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

  function trackScans() {
    const { ScannerAbstract } = require("../lib/scanner-abstract");
    return spyOn(ScannerAbstract.prototype, "getHeaders").and.callThrough();
  }

  async function changeFirst(change) {
    let stopped;
    subscriptions.add(first.onDidStopChanging((event) => (stopped = event)));
    change();
    await conditionPromise(() => stopped && first.getText() === edited, "settled source change");
    return stopped.origin;
  }

  it("refreshes a visible inactive file on disk reload without publishing it as the active outline", async () => {
    await openFirst();
    const overview = attachOverview(first);
    expect(overview.rows()).toEqual([0, 2]);
    expect(lineRows(first)).toEqual([0, 2]);
    await openOther("right");
    await first.getBuffer().getFileWatchStartPromise();
    const service = main.provideNavigationHeaders();
    const published = jasmine.createSpy("headers");
    subscriptions.add(service.onDidUpdateHeaders(published));
    const rendered = spyOn(main.navigationTree, "update").and.callThrough();
    const scans = trackScans();
    overview.update.calls.reset();

    const origin = await changeFirst(() => fs.writeFileSync(first.getPath(), edited));
    expect(origin).toBe("reload");
    await overview.waitForRows([2, 4]);
    expect(first.getElement().isVisible()).toBeTrue();
    expect(lineRows(first)).toEqual([2, 4]);
    expect(overview.rows()).toEqual([2, 4]);
    expect(overview.update).toHaveBeenCalled();
    expect(service.getEditor()).toBe(second);
    expect(service.getFlattenHeaders().map((header) => header.text)).toEqual(["Other"]);
    expect(published).not.toHaveBeenCalled();
    expect(rendered).not.toHaveBeenCalled();
    expect(scans).toHaveBeenCalledTimes(1);

    lumine.workspace.paneForItem(first).activate();
    await waitForOutline(first, "Second");
    expect(scans).toHaveBeenCalledTimes(1);
  });

  it("shares one scan and one set of line markers across copies of a buffer", async () => {
    await openFirst();
    const left = attachOverview(first);
    const scans = trackScans();
    const { pane } = await lumine.workspace.copyPaneItem(first, {
      sourcePane: lumine.workspace.paneForItem(first),
      splitDirection: "right",
    });
    second = pane.getActiveItem();
    await waitForOutline(second, "First");
    expect(second.getBuffer()).toBe(first.getBuffer());
    const right = attachOverview(second);
    expect(right.rows()).toEqual([0, 2]);
    expect(scans).not.toHaveBeenCalled();

    await changeFirst(() => first.setText(edited));
    await waitForOutline(second, "Second");
    await Promise.all([left.waitForRows([2, 4]), right.waitForRows([2, 4])]);
    expect(scans).toHaveBeenCalledTimes(1);
    expect(lineRows(first)).toEqual([2, 4]);
    expect(lineRows(second)).toEqual([2, 4]);
    expect(left.rows()).toEqual([2, 4]);
    expect(right.rows()).toEqual([2, 4]);
  });

  it("defers changes in a hidden tab until reveal even with an attached overview", async () => {
    await openFirst();
    const overview = attachOverview(first);
    await openOther();
    const scans = trackScans();
    await changeFirst(() => first.setText(edited));
    await waitForFrames(() => true);
    expect(scans).not.toHaveBeenCalled();

    lumine.workspace.paneForItem(first).activateItem(first);
    await waitForOutline(first, "Second");
    await overview.waitForRows([2, 4]);
    expect(scans).toHaveBeenCalledTimes(1);
    expect(lineRows(first)).toEqual([2, 4]);
    expect(overview.rows()).toEqual([2, 4]);
  });

  it("keeps the overview current without line decorations or an active outline for that file", async () => {
    await openFirst(false);
    await openOther("right");
    const overview = attachOverview(first);
    await overview.waitForRows([0, 2]);
    expect(overview.rows()).toEqual([0, 2]);
    await changeFirst(() => first.setText(edited));
    await overview.waitForRows([2, 4]);
    expect(lineRows(first)).toEqual([]);
    expect(overview.rows()).toEqual([2, 4]);
    expect(main.editor).toBe(second);
  });

  it("catches up when a tab becomes visible in a pane that stays inactive", async () => {
    await openFirst();
    const pane = lumine.workspace.paneForItem(first);
    const overview = attachOverview(first);
    await openOther("right");
    const temporary = lumine.workspace.buildTextEditor();
    try {
      pane.activateItem(temporary);
      await conditionPromise(() => !first.getElement().isVisible(), "hidden tab in the left pane");
      const scans = trackScans();
      await changeFirst(() => first.setText(edited));
      await waitForFrames(() => true);
      expect(scans).not.toHaveBeenCalled();

      pane.activateItem(first);
      await overview.waitForRows([2, 4]);
      expect(first.getElement().isVisible()).toBeTrue();
      expect(lineRows(first)).toEqual([2, 4]);
      expect(scans).toHaveBeenCalledTimes(1);
      expect(main.editor).toBe(second);
      expect(main.headers[0].text).toBe("Other");
    } finally {
      temporary.destroy();
    }
  });

  it("updates the current header without requesting new overview items", async () => {
    await openFirst();
    const overview = attachOverview(first);
    overview.update.calls.reset();
    first.setCursorBufferPosition([2, 0]);
    await conditionPromise(() => main.headers[1].currentCount === 1, "current second header");
    expect(overview.update).not.toHaveBeenCalled();
  });

  it("uses cached headings for marker toggles and leaves the overview enabled", async () => {
    await openFirst();
    await openOther("right");
    const overview = attachOverview(first);
    overview.update.calls.reset();
    const scans = trackScans();
    const toggle = () =>
      lumine.commands.dispatch(lumine.workspace.getElement(), "navigation-panel:markers-toggle");
    await toggle();
    expect(lineRows(first)).toEqual([]);
    expect(lineRows(second)).toEqual([]);
    expect(overview.rows()).toEqual([0, 2]);
    await toggle();
    expect(lineRows(first)).toEqual([0, 2]);
    expect(lineRows(second)).toEqual([0]);
    expect(scans).not.toHaveBeenCalled();
    expect(overview.update).not.toHaveBeenCalled();
  });

  it("clears a hidden file on None and waits for reveal before restoring its markers", async () => {
    await openFirst();
    const overview = attachOverview(first);
    const grammar = first.getGrammar();
    await openOther();
    const scans = trackScans();
    lumine.grammars.assignGrammar(first, lumine.grammars.nullGrammar);
    expect(main.markers.getLayer(first, 1)).toBeUndefined();
    expect(overview.rows()).toEqual([]);
    lumine.grammars.assignGrammar(first, grammar);
    await waitForFrames(() => true);
    expect(scans).not.toHaveBeenCalled();
    lumine.workspace.paneForItem(first).activateItem(first);
    await waitForOutline(first, "First");
    expect(scans).toHaveBeenCalledTimes(1);
    expect(overview.rows()).toEqual([0, 2]);
  });

  it("cancels a queued scan after a rapid return to None", async () => {
    await openFirst();
    const overview = attachOverview(first);
    const grammar = first.getGrammar();
    const scans = trackScans();
    lumine.grammars.assignGrammar(first, lumine.grammars.nullGrammar);
    lumine.grammars.assignGrammar(first, grammar);
    lumine.grammars.assignGrammar(first, lumine.grammars.nullGrammar);
    await waitForFrames(() => true);
    expect(scans).not.toHaveBeenCalled();
    expect(main.headers).toBeNull();
    expect(overview.rows()).toEqual([]);
    expect(lineRows(first)).toEqual([]);
  });

  it("keeps an adapter's positions until withdrawal, including when it owns line decorations", async () => {
    await openFirst();
    const overview = attachOverview(first);
    const scans = trackScans();
    const lease = main.consumeNavigationAdapter({
      handlesItem: (item) => item === first,
      managesEditorMarkers: true,
      observeHeaders: (_item, publish) => {
        publish([{ text: "Owned", level: 1, startPoint: { row: 1, column: 0 }, children: [] }]);
      },
    });
    subscriptions.add(lease);
    expect(overview.rows()).toEqual([1]);
    expect(lineRows(first)).toEqual([]);
    await changeFirst(() => first.setText(edited));
    await waitForFrames(() => true);
    expect(scans).not.toHaveBeenCalled();
    expect(overview.rows()).toEqual([1]);
    lease.dispose();
    await waitForOutline(first, "Second");
    expect(overview.rows()).toEqual([2, 4]);
    expect(lineRows(first)).toEqual([2, 4]);
    expect(scans).toHaveBeenCalledTimes(1);
  });
});
