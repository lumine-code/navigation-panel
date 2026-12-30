const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("navigation after editing the active buffer", () => {
  let editor, main, tree, buffer, observer;

  beforeEach(async () => {
    const workspace = lumine.workspace.getElement();
    workspace.style.cssText = "width:1100px;height:520px";
    globalThis.attachToDOM(workspace);
    main = (await lumine.packages.activatePackage(path.resolve(__dirname, "../.."))).mainModule;
    await (
      await lumine.packages.activatePackage("language-javascript")
    ).resourceLoadPromise;
    editor = await lumine.workspace.open();
    buffer = editor.getBuffer();
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.js"));
    tree = main.open({ focus: false });
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("navigation-panel");
    editor?.destroy();
  });

  async function edit(change) {
    const stopped = new Promise((resolve) => {
      const subscription = buffer.onDidStopChanging(() => {
        subscription.dispose();
        resolve();
      });
    });
    change();
    await stopped;
    await waitForFrames(
      () =>
        main.editorSnapshot?.revision === buffer.getTextRevision() &&
        !tree.initializing &&
        !tree.ranking &&
        !tree.pendingView,
      { description: "outline for the edited revision" },
    );
    observer = main.builtinEditorAdapter.activeObserver;
    assert.ok(main.editorSnapshot === observer.editorSnapshot, "Panel uses the current scan");
  }

  const setup = () =>
    edit(() => {
      editor.setText("//$// Parent\nbody\n//$$// Child\ntext\n//$// Last\nend");
      editor.setCursorBufferPosition([1, 0]);
    });

  it("keeps the filtered outline, cursor index and markers for a burst on a body row", async (t) => {
    await setup();
    tree.refs.searchEditor.setText("ar");
    await waitForFrames(() => tree.searches?.length === 1);
    const headers = main.headers;
    const paths = observer.headerPaths;
    const result = tree.searches[0];
    const row = tree.element.querySelector(".navigation-block");
    const work = [
      [observer.outline, "scan"],
      [main.markers, "refresh"],
      [tree, "render"],
      [tree, "filter"],
      [main.adapterManager, "buildHeaders"],
      [main.navigationList, "markDirty"],
    ].map(([owner, name]) => t.mock.method(owner, name));
    const notices = t.mock.fn();
    const subscription = main.onDidUpdateHeaders(notices);
    try {
      await edit(() => {
        for (const char of "wielkość") editor.insertText(char);
      });
      assert.ok(main.headers === headers && observer.headerPaths === paths, "Retain the indexes");
      assert.ok(result === tree.searches[0], "Retain the matching row");
      assert.ok(tree.element.querySelector(".navigation-block") === row, "No replaced DOM");
      assert.equal(notices.mock.callCount(), 0);
      for (const spy of work) assert.equal(spy.mock.callCount(), 0);
      assert.ok(observer.outline.cache.snapshot === main.editorSnapshot, "Commit new revision");
    } finally {
      subscription.dispose();
    }
  });

  it("patches shifted boundaries, badges, fold ranges and navigation through undo", async (t) => {
    await setup();
    tree.refs.searchEditor.setText("child");
    await waitForFrames(() => tree.searches?.length === 1);
    const item = main.headers[0].children[0];
    const result = tree.searches[0];
    const block = tree.element.querySelector(".navigation-block");
    const build = t.mock.method(main.adapterManager, "buildHeaders");
    const filter = t.mock.method(tree, "filter");
    const scan = t.mock.method(
      require("../../lib/scanner-abstract").ScannerAbstract.prototype,
      "getHeaders",
    );
    const old = observer.outline.cache.headers;
    for (const [row, change] of [
      [3, () => buffer.insert([1, 0], "\n")],
      [2, () => buffer.undo()],
    ]) {
      await edit(change);
      assert.ok(item === main.headers[0].children[0], "Preserve the child");
      assert.ok(result === tree.searches[0], "Retain search ranking");
      assert.ok(block === tree.element.querySelector(".navigation-block"), "Retain mounted row");
      assert.equal(item.startPoint.row, row);
      assert.equal(item.endPoint.row, row);
      assert.equal(item.lastRow, row + 1);
      assert.equal(main.headers[0].lastRow, row - 1);
      assert.equal(old[0].children[0].startPoint.row, 2, "Previous scan remains immutable");
      assert.equal(block.querySelector(".badge").textContent, String(row + 1));
      assert.deepEqual(observer.sectionStarts, [0, row, row + 2]);
      await item.navigate({ focus: false });
      assert.equal(editor.getCursorBufferPosition().row, row);
      assert.equal(item.currentCount, 1);
    }
    assert.equal(build.mock.callCount(), 0);
    assert.equal(filter.mock.callCount(), 0);
    assert.equal(scan.mock.callCount(), 0);
  });

  it("keeps a distant badge correct through a hidden edit and a return to the same snapshot", async (t) => {
    const lines = Array.from({ length: 600 }, (_, i) => "//$// Topic " + i + "\nbody");
    await edit(() => editor.setText(lines.join("\n")));
    const search = tree.refs.searchEditor;
    search.setText("Topic");
    await waitForFrames(() => tree.searches?.length === 600);
    const original = main.headers[500];
    const id = original.id;
    const dock = lumine.workspace.paneContainerForItem(tree);
    dock.hide();
    const render = t.mock.method(tree, "render");
    await edit(() => buffer.insert([1, 0], "\n"));
    assert.equal(render.mock.callCount(), 0);
    assert.equal(original.startPoint.row, 1001);
    dock.show();
    await waitForFrames(() => !tree.rowsSuspended && !tree.ranking && !tree.pendingView);
    const result = tree.searchByItem.get(original);
    const block = tree.headerWindow.block(tree.searches.indexOf(result));
    assert.equal(block.querySelector(".badge").textContent, "1002");
    const other = await lumine.workspace.open();
    try {
      lumine.workspace.paneForItem(editor).activateItem(editor);
      await waitForFrames(() => main.editor === editor && main.headers?.length === 600);
      assert.equal(main.headers[500].id, id, "The cached revision keeps the moved heading ID");
      assert.equal(main.headers[500].startPoint.row, 1001);
    } finally {
      other.destroy();
    }
  });

  it("reconciles all live cursors when inserting rows above a section", async () => {
    await setup();
    editor.addCursorAtBufferPosition([3, 0]);
    editor.addCursorAtBufferPosition([4, 0]);
    await edit(() => {
      buffer.insert([1, 0], "one\r\n");
      buffer.insert([2, 0], "two\r\n");
      buffer.insert([1, 1], " edit");
    });
    const [parent, child, last] = main.getFlattenHeaders();
    assert.deepEqual(
      [parent, child, last].map((h) => [h.startPoint.row, h.currentCount, h.stackCount]),
      [
        [0, 1, 2],
        [4, 1, 1],
        [6, 1, 1],
      ],
    );
    assert.deepEqual(observer.sectionStarts, [0, 4, 6]);
    assert.deepEqual(
      main.navigationList.loadItems().items.map((item) => item.row),
      [0, 4, 6],
    );
  });

  it("reconciles an active column preview exactly once after each delivery", async (t) => {
    await setup();
    const preview = t.mock.method(editor, "getSelectionPreviewRows", () => ({
      bufferRows: [{ first: 0, last: 5 }],
    }));
    observer.updatePreview();
    observer.scheduleCursorEmit();
    await flushMicrotasks();
    const counts = () => main.getFlattenHeaders().map((h) => [h.currentCount, h.stackCount]);
    assert.deepEqual(counts(), [
      [2, 4],
      [2, 2],
      [2, 2],
    ]);
    await edit(() => buffer.insert([1, 0], "x"));
    assert.deepEqual(counts(), [
      [2, 4],
      [2, 2],
      [2, 2],
    ]);
    await edit(() => buffer.insert([1, 0], "\n"));
    assert.deepEqual(counts(), [
      [3, 5],
      [2, 2],
      [1, 1],
    ]);
    preview.mock.restore();
    observer.updatePreview();
    observer.scheduleCursorEmit();
    await flushMicrotasks();
    assert.deepEqual(counts(), [
      [1, 1],
      [0, 0],
      [0, 0],
    ]);
  });

  it("preserves the section hierarchy after a marker-free edit in a fenced block", async (t) => {
    const grammar = { scopeName: "source.gfm" };
    t.mock.method(editor, "getGrammar", () => grammar);
    await edit(() => editor.setText("# Title\n```\ntext\n# Hidden\n```\n# Last"));
    const scan = t.mock.method(
      require("../../lib/scanner-markdown").ScannerMarkdown.prototype,
      "getHeaders",
    );
    await edit(() => buffer.insert([2, 0], "line\n"));
    assert.deepEqual(
      main.headers.map((h) => [h.text, h.startPoint.row]),
      [
        ["Title", 0],
        ["Last", 6],
      ],
    );
    assert.equal(scan.mock.callCount(), 0);
    await edit(() =>
      buffer.delete([
        [1, 0],
        [1, 3],
      ]),
    );
    assert.equal(scan.mock.callCount(), 1);
    assert.deepEqual(
      main.headers.map((h) => h.text),
      ["Title", "Hidden"],
    );
  });

  it("rechecks a program's HEAD and refreshes actions when hidden directive text changes", async (t) => {
    const grammar = { scopeName: "source.sofistik" };
    t.mock.method(editor, "getGrammar", () => grammar);
    await edit(() => editor.setText("+prog aqua urs:1\nhead Example\nbody\nend"));
    const scan = t.mock.method(
      require("../../lib/scanner-sofistik").ScannerSofistik.prototype,
      "getHeaders",
    );
    await edit(() => buffer.insert([2, 0], "more "));
    assert.equal(scan.mock.callCount(), 0);
    const icons = "navigation-panel.sofistik.icons";
    const initial = lumine.config.get(icons);
    t.after(() => lumine.config.unset(icons));
    await edit(() => {
      buffer.insert([2, 0], "x");
      lumine.config.set(icons, !initial);
    });
    assert.equal(Boolean(main.headers[0].display), !initial);
    assert.equal(scan.mock.callCount(), 0);
    lumine.config.set(icons, initial);
    await edit(() => buffer.insert([1, 5], "New "));
    assert.match(main.headers[0].text, /New Example/);
    await edit(() => buffer.insert([0, 16], "2"));
    assert.equal(scan.mock.callCount(), 2);
    main.headers[0].toggleProg();
    assert.match(buffer.lineForRow(0), /^-prog aqua urs:12/);
  });

  it("refreshes only the renamed caption and reranks an active search against the new text", async (t) => {
    await setup();
    const block = tree.element.querySelectorAll(".navigation-block")[1];
    const build = t.mock.method(main.adapterManager, "buildHeaders");
    const render = t.mock.method(tree, "render");
    const rename = (text) =>
      edit(() =>
        buffer.setTextInRange(
          [
            [2, 0],
            [2, Infinity],
          ],
          "//$$// " + text,
        ),
      );
    await rename("Delta");
    assert.equal(block.querySelector(".navigation-text").textContent, "Delta");
    assert.equal(render.mock.callCount(), 0);
    tree.refs.searchEditor.setText("delta");
    await waitForFrames(() => tree.searches?.length === 1);
    await rename("Child");
    assert.equal(tree.searches.length, 0);
    await rename("Delta");
    assert.equal(tree.element.querySelector(".character-match")?.textContent, "Delta");
    assert.equal(build.mock.callCount(), 0);
    await edit(() => buffer.insert([2, 4], "!"));
    assert.equal(build.mock.callCount(), 1);
    assert.ok(tree.element.querySelector(".navigation-block.error"));
  });

  it("rescans when a delimiter appears, disappears or a transaction touches multiple rows", async (t) => {
    await setup();
    const scan = t.mock.method(observer.outline, "scan");
    await edit(() => buffer.insert([1, 0], "//$// "));
    assert.equal(main.headers[1].text, "body");
    await edit(() =>
      buffer.delete([
        [1, 0],
        [1, 6],
      ]),
    );
    assert.equal(main.headers[0].children[0].text, "Child");
    await edit(() =>
      buffer.transact(() => {
        buffer.insert([1, 0], "x");
        buffer.insert([3, 0], "//$// ");
      }),
    );
    assert.equal(main.headers[1].text, "text");
    assert.equal(scan.mock.callCount(), 3);
  });
});
