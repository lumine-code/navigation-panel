const { boundedLine } = require("./scanner-abstract");

const MAX_EDIT_ROWS = 16;
const MAX_EDIT_UNITS = 65536;

// Keep only the outer bounds of a contiguous history of edits. The start
// is common to both snapshots; the two ends are in their own coordinates.
// No reads or compaction of the change text on the synchronous input path.
class OutlineEdit {
  constructor(result, source, trigger) {
    this.result = result;
    this.source = source;
    this.trigger = trigger;
    this.revision = result.snapshot.revision;
    this.first = Infinity;
    this.last = -1;
    this.delta = 0;
  }

  record({ origin, oldRange, newRange }, revision) {
    if (
      origin === "reload" ||
      revision !== this.revision + 1 ||
      oldRange.start.row !== newRange.start.row
    )
      return false;
    this.first = Math.min(this.first, oldRange.start.row);
    this.last = Math.max(this.last, oldRange.end.row - this.delta);
    this.delta += newRange.end.row - oldRange.end.row;
    this.revision = revision;
    return this.last + Math.max(0, this.delta) - this.first < MAX_EDIT_ROWS;
  }

  preservesHeadings(snapshot, source) {
    const previous = this.result.snapshot;
    if (
      !Number.isFinite(this.first) ||
      this.revision !== snapshot.revision ||
      previous.grammar !== snapshot.grammar ||
      previous.config !== snapshot.config ||
      this.source.lineCount + this.delta !== source.lineCount
    )
      return false;
    // Test both complete spans: removing a fence or joining two pieces of
    // a delimiter can change headings far beyond the edited rows.
    return this.isBody(this.source, this.last) && this.isBody(source, this.last + this.delta);
  }

  isBody(source, last) {
    let remaining = MAX_EDIT_UNITS;
    for (let row = this.first; row <= last; row++) {
      const text = boundedLine(source, row);
      if (text == null || text.length > remaining || this.trigger.test(text)) return false;
      remaining -= text.length;
    }
    return true;
  }
}

// Only single-line scanners opt in. No heading overlaps the checked
// spans, so each endpoint below the edit moves by the same row count.
function shiftHeadings({ headers, first, delta }) {
  const shift = (point) => ({ row: point.row + delta, column: point.column });
  function move(items) {
    let result = items;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const children = item.children.length ? move(item.children) : item.children;
      if (item.lastRow < first && children === item.children) continue;
      if (result === items) result = items.slice();
      const moved = item.startPoint.row >= first;
      result[i] = {
        ...item,
        children,
        startPoint: moved ? shift(item.startPoint) : item.startPoint,
        endPoint: moved ? shift(item.endPoint) : item.endPoint,
        lastRow: item.lastRow < first ? item.lastRow : item.lastRow + delta,
      };
    }
    return result;
  }
  const result = move(headers);
  if (result !== headers && headers.outlineStatus)
    Object.defineProperty(result, "outlineStatus", { value: headers.outlineStatus });
  return result;
}

module.exports = { OutlineEdit, shiftHeadings };
