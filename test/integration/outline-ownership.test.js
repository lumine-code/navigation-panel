const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { Disposable, Emitter } = require("lumine");
const { OutlineRegistry } = require("../../lib/outline-registry");

describe("visible outline ownership", () => {
  function setup(t, firstVisible = true) {
    const editors = Array.from({ length: 3 }, () => lumine.workspace.buildTextEditor());
    const [first, second, third] = editors;
    for (const editor of editors)
      t.mock.method(editor.getElement(), "isVisible", () => editor !== first || firstVisible);
    const visibility = new Emitter();
    t.mock.method(first.getElement(), "onDidChangeVisibility", (callback) =>
      visibility.on("visible", callback),
    );
    const events = new Emitter();
    let active = first;
    const pane = {
      getActiveItem: () => active,
      onDidChangeActiveItem: (callback) => events.on("active", callback),
      observeActiveItem(callback) {
        callback(active);
        return this.onDidChangeActiveItem(callback);
      },
      onDidDestroy: (callback) => events.on("destroy", callback),
    };
    const activate = (item) => {
      active = item;
      events.emit("active", item);
    };
    const registry = new OutlineRegistry();
    t.mock.method(lumine.workspace.getCenter(), "observePanes", (callback) => {
      callback(pane);
      return new Disposable();
    });
    t.after(() => {
      registry.destroy();
      events.dispose();
      visibility.dispose();
      for (const editor of editors) editor.destroy();
    });
    const owners = () =>
      editors.map(
        (editor) => registry.outlines.get(editor.getBuffer())?.visible.has(editor) ?? false,
      );
    return { registry, first, second, third, activate, visibility, events, owners };
  }

  it("ignores a visibility notification whose preceding listener changed tabs", (t) => {
    const { registry, second, activate, visibility, events, owners } = setup(t, false);
    visibility.on("visible", () => activate(second));
    registry.observeWorkspace();
    visibility.emit("visible", true);
    assert.deepEqual(owners(), [false, true, false]);
    events.emit("destroy");
    assert.deepEqual(owners(), [false, false, false]);
  });

  it("keeps the newer observation after a nested pane activation", (t) => {
    const { registry, second, third, activate, events, owners } = setup(t);
    events.on("active", (item) => {
      if (item === second) activate(third);
    });
    registry.observeWorkspace();
    activate(second);
    assert.deepEqual(owners(), [false, false, true]);
  });

  it("listens for switches before announcing the initially visible editor", (t) => {
    const { registry, first, second, activate, owners } = setup(t);
    const setVisible = registry.setVisible.bind(registry);
    t.mock.method(registry, "setVisible", (editor, visible) => {
      setVisible(editor, visible);
      if (editor === first && visible) activate(second);
    });
    registry.observeWorkspace();
    assert.deepEqual(owners(), [false, true, false]);
  });
});
