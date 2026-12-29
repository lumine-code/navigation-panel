// Run manually with lumine --test benchmark/outline-search.test.js.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const frame = () => new Promise(requestAnimationFrame);
const now = () => performance.now();

function summary(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const percentile = (q) => Number(sorted[Math.ceil(sorted.length * q) - 1].toFixed(2));
  return { median: percentile(0.5), p95: percentile(0.95), max: percentile(1) };
}

function outline(numbered) {
  const words = ["rozkład", "węzła", "obciążenie", "słupa", "długość", "pręta", "ugięcie"];
  return Array.from({ length: 5000 }, (_, id) => {
    let value = id;
    const parts = [];
    for (let i = 0; i < 5; i++) {
      parts.push(words[value % words.length]);
      value = Math.floor(value / words.length);
    }
    return {
      id,
      text: numbered
        ? `Section ${id} • Długość podpór modelu`
        : `Section ${parts.join(" ")} • ${id}`,
      classList: [],
      children: [],
    };
  });
}

test("search a large mounted outline through the first correct layout", async (t) => {
  const { mainModule } = await lumine.packages.activatePackage(path.resolve(__dirname, ".."));
  t.after(() => lumine.packages.deactivatePackage("navigation-panel"));
  const tree = mainModule.getNavigationTree();
  tree.element.style.cssText = "width:200px;height:420px";
  tree.textWrap = true;
  globalThis.attachToDOM(tree.element);
  const port = tree.refs.navigationScroller;
  const editor = tree.refs.searchEditor;
  const idle = [];
  for (let i = 0; i < 21; i++) idle.push(await frame());
  const cadence = summary(idle.slice(1).map((time, i) => time - idle[i])).median;

  for (const numbered of [false, true]) {
    editor.setText("");
    await tree.update(outline(numbered), { instant: true });
    await frame();
    assert.ok(port.clientHeight > 100 && port.clientWidth > 100, "Sized viewport");
    const intervals = [];
    const measurements = [];
    let previous = await frame();
    for (let i = 0; i < 30; i++) {
      const query = "section".slice(0, 1 + (i % 6));
      const start = now();
      editor.setText(query);
      for (let count = 0; ; count++) {
        assert.ok(count < 300, "Search did not settle");
        const time = await frame();
        intervals.push(time - previous);
        previous = time;
        const hit = port.querySelector(".navigation-text .character-match");
        if (tree.rowsSuspended || hit?.textContent.toLowerCase() !== query) continue;
        assert.equal(tree.searches.length, 5000);
        const rect = hit.getBoundingClientRect();
        const bounds = port.getBoundingClientRect();
        assert.ok(rect.bottom > bounds.top && rect.top < bounds.bottom, "Match in the viewport");
        measurements.push(now() - start);
        break;
      }
    }
    console.log(
      JSON.stringify({
        numbered,
        cadence,
        focused: document.hasFocus(),
        firstMs: Number(measurements[0].toFixed(2)),
        refinementsMs: summary(measurements.slice(1, 6)),
        repeatMs: summary(measurements.slice(6)),
        framesMs: summary(intervals),
        missed: intervals.reduce((n, dt) => n + Math.max(0, Math.round(dt / cadence) - 1), 0),
      }),
    );
  }
});
