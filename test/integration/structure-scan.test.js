const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("incremental heading structure", () => {
  let editor, buffer, outline, markers, createScanner, scan, published;

  beforeEach(async (t) => {
    await lumine.packages.activatePackage(path.resolve(__dirname, "../.."));
    const { BufferOutline } = require("../../lib/buffer-outline");
    const { ScannerAbstract } = require("../../lib/scanner-abstract");
    ({ createScanner } = require("../../lib/editor-snapshot"));
    editor = lumine.workspace.buildTextEditor();
    buffer = editor.getBuffer();
    markers = {
      markLines: true,
      refreshStructure: t.mock.fn(() => true),
      refresh: t.mock.fn(),
      isCurrent: () => false,
    };
    outline = new BufferOutline(buffer, markers);
    scan = t.mock.method(ScannerAbstract.prototype, "getHeaders");
    published = t.mock.fn();
  });

  afterEach(() => {
    outline.destroy();
    editor.destroy();
  });

  function settled() {
    return waitForFrames(() => outline.cache?.snapshot.revision === buffer.getTextRevision(), {
      description: "outline after editing the heading structure",
    });
  }

  async function start(t, scopeName, text) {
    const grammar = { scopeName };
    t.mock.method(editor, "getGrammar", () => grammar);
    editor.setText(text);
    outline.observePanel(editor, published);
    await settled();
    return outline.cache.headers;
  }

  async function compare(edit, fullScan = false) {
    const previous = outline.cache.headers;
    const original = JSON.stringify(previous);
    for (const fn of [scan, published, markers.refreshStructure]) fn.mock.resetCalls();
    edit();
    outline.request();
    await settled();
    const { headers, snapshot } = outline.cache;
    assert.equal(scan.mock.callCount(), Number(fullScan));
    assert.equal(published.mock.callCount(), 1);
    const [result, , renamed, structure] = published.mock.calls[0].arguments;
    assert.ok(result === outline.cache, "Publish the current revision");
    assert.ok(!result.structure, "The cached result must not retain the previous tree");
    assert.ok(!renamed);
    assert.equal(markers.refreshStructure.mock.callCount(), Number(!fullScan));
    if (fullScan) assert.ok(!structure);
    else {
      assert.ok(structure.previous === previous, "Identify the unmodified source");
      const [, hint, target, signal] = markers.refreshStructure.mock.calls[0].arguments;
      assert.ok(hint === structure && target === headers, "Share the change with marker updates");
      assert.ok(!signal.aborted);
    }
    assert.equal(JSON.stringify(previous), original);
    const expected = await createScanner(snapshot).getHeaders();
    assert.deepEqual(headers, expected);
    assert.deepEqual(headers.outlineStatus, expected.outlineStatus);
    return structure;
  }

  it("reparents descendants while retaining unrelated branches and the previous revision", async (t) => {
    const old = await start(t, "source.gfm", "# Top\n## Nested\n### Leaf\nbody\n# Last");
    const nested = old[0].children[0];
    const leaf = nested.children[0];
    const hint = await compare(() =>
      buffer.delete([
        [1, 0],
        [1, 1],
      ]),
    );
    const next = outline.cache.headers;
    assert.ok(next[2] === old[1], "Unchanged top-level sibling");
    assert.ok(hint.retained.get(nested) === next[1], "The promoted heading is the same entry");
    assert.equal(hint.levelChanges.length, 1);
    const [{ from, to }] = hint.levelChanges;
    assert.ok(from === leaf && to === next[1].children[0], "Report the affected child");
    assert.equal(to.revel, 2);
    await compare(() => buffer.undo());
    const cached = t.mock.fn();
    outline.observePanel(editor, cached);
    assert.equal(cached.mock.calls[0].arguments[3], undefined);
  });

  it("distinguishes a new duplicate from a surviving line through insertion, removal and undo", async (t) => {
    const old = await start(t, "source.js", "//$// A\r\n//$// B\r\n//$$// Child");
    const added = await compare(() => buffer.insert([1, 0], "//$// B\r\n"));
    const next = outline.cache.headers;
    assert.ok(added.retained.get(old[1]) === next[2], "Keep the original second B");
    const removed = await compare(() =>
      buffer.delete([
        [1, 0],
        [2, 0],
      ]),
    );
    assert.ok(removed.retained.get(next[2]) === outline.cache.headers[1], "Keep the surviving B");
    assert.ok(!removed.retained.has(next[1]));
    await compare(() => buffer.undo());
    await compare(() => buffer.insert([3, Infinity], "\r\n//$// End"));
  });

  it("handles the first and last heading and nearby edits in one publication", async (t) => {
    await start(t, "source.python", "body\ntext\nend");
    await compare(() => buffer.insert([1, 0], "#$# "));
    await compare(() =>
      buffer.delete([
        [1, 0],
        [1, 4],
      ]),
    );
    assert.equal(outline.cache.headers.length, 0);
    const hint = await compare(() => {
      buffer.insert([0, 0], "#$# ");
      buffer.insert([2, 0], "#$$# ");
    });
    assert.equal(hint.inserted.length, 2);
    assert.equal(outline.cache.headers[0].children.length, 1);
  });

  for (const [scope, fence, marker] of [
    ["source.gfm", "~~~", "#"],
    ["source.typst", "```", "="],
  ]) {
    it(`only updates known visible headings locally when ${scope} has code blocks`, async (t) => {
      await start(t, scope, [fence, "body", fence, marker + " Last"].join("\n"));
      await compare(() => buffer.insert([3, 0], marker));
      await compare(() => buffer.insert([3, Infinity], "\nparagraph\n" + marker + " Next"));
      await compare(() => buffer.insert([4, 0], marker + " "));
      assert.equal(outline.cache.headers[1].text, "paragraph");
      await compare(() => buffer.undo());
      await compare(() => buffer.undo());
      await compare(() => buffer.insert([1, 0], marker + " "), true);
      assert.equal(outline.cache.headers.length, 1);
      await compare(
        () =>
          buffer.delete([
            [0, 0],
            [1, 0],
          ]),
        true,
      );
      assert.equal(outline.cache.headers[0].text, "body");
    });
  }

  it("rescans when changing the depth would hide or reveal omitted headings", async (t) => {
    const setting = "navigation-panel.editor.maxHeadingDepth";
    const depth = lumine.config.get(setting);
    t.after(() => lumine.config.set(setting, depth));
    lumine.config.set(setting, 2);
    await start(t, "source.gfm", "# Parent\n# Second\n### Leaf");
    await compare(() => buffer.insert([1, 0], "#"), true);
    assert.equal(outline.cache.headers[0].children[0].children.length, 0);
    assert.equal(outline.cache.headers.outlineStatus.complete, true);
    await compare(() => buffer.undo(), true);
    assert.equal(outline.cache.headers[1].children[0].text, "Leaf");
  });

  it("rescans when the next insertion crosses the heading limit", async (t) => {
    await start(t, "source.gfm", "# A\n".repeat(5000));
    await compare(() => buffer.insert([0, 0], "# B\n"), true);
    assert.ok(outline.cache.headers.outlineStatus.headingLimit);
    await compare(() => buffer.undo(), true);
  });
});
