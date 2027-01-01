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

  it("observes settings once for all buffers and retires the subscription with the final buffer", (t) => {
    const { registry, first, second, third } = setup(t);
    const split = first.copy();
    t.after(() => split.destroy());
    const config = t.mock.method(lumine.config, "onDidChange");
    const calls = () =>
      config.mock.calls.filter((call) => call.arguments[0] === "navigation-panel");
    const outline = registry.forEditor(first);
    assert.ok(registry.forEditor(split) === outline, "one buffer has one outline");
    const next = registry.forEditor(second);
    assert.equal(calls().length, 1);
    const removed = t.mock.method(calls()[0].result, "dispose");
    const a = t.mock.method(outline, "settingsChanged"),
      b = t.mock.method(next, "settingsChanged");
    first.destroy();
    calls()[0].arguments.at(-1)();
    assert.equal(a.mock.callCount(), 1);
    assert.equal(b.mock.callCount(), 1);
    split.destroy();
    assert.equal(registry.outlines.size, 1);
    assert.equal(removed.mock.callCount(), 0);
    calls()[0].arguments.at(-1)();
    assert.equal(a.mock.callCount(), 1);
    assert.equal(b.mock.callCount(), 2);
    second.destroy();
    assert.equal(registry.outlines.size, 0);
    assert.equal(removed.mock.callCount(), 1);
    const last = registry.forEditor(third);
    const watch = t.mock.method(last, "settingsChanged");
    assert.equal(calls().length, 2);
    calls()[0].arguments.at(-1)();
    assert.equal(watch.mock.callCount(), 0, "a retired notification must leave new files alone");
    calls()[1].arguments.at(-1)();
    assert.equal(watch.mock.callCount(), 1);
    registry.destroy();
    assert.equal(removed.mock.callCount(), 1);
  });

  it("stops a settings walk if a callback replaces its last buffer", (t) => {
    const { registry, first, second } = setup(t);
    const config = t.mock.method(lumine.config, "onDidChange");
    const original = registry.forEditor(first);
    let updated;
    t.mock.method(original, "settingsChanged", () => {
      first.destroy();
      updated = t.mock.method(registry.forEditor(second), "settingsChanged");
    });
    const calls = () =>
      config.mock.calls.filter((call) => call.arguments[0] === "navigation-panel");
    calls()[0].arguments.at(-1)();
    assert.equal(updated.mock.callCount(), 0);
    calls()[1].arguments.at(-1)();
    assert.equal(updated.mock.callCount(), 1);
  });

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
