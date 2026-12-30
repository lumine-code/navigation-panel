const {
  boundedLine,
  omittedByDepth,
  hasIgnoredMatches,
  HEADING_LIMIT,
} = require("./scanner-abstract");

const MAX_EDIT_ROWS = 16;
const MAX_EDIT_UNITS = 65536;
const LEVEL_DELAY = 16;
const TITLE_DELAY = 52;
const STRUCTURE_DELAY = 78;
const MAX_BURST_WAIT = 120;

// Each of these scanners emits at most one heading per line. Keep multi-row
// rules and scanners with multiple matches on one line on the full scan path.
const LOCAL_SCANNERS = new Set([
  "asciidoc",
  "clike",
  "javascript",
  "markdown",
  "python",
  "sinumerik",
  "sofistik",
  "tasklist",
  "typst",
]);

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
    if (newRange.end.row !== oldRange.end.row)
      this.keepLast = oldRange.end.column === 0 && newRange.end.column === 0;
    this.delta += newRange.end.row - oldRange.end.row;
    this.revision = revision;
    return this.last + Math.max(0, this.delta) - this.first < MAX_EDIT_ROWS;
  }

  get supportsHeadingEdits() {
    const status = this.result.headers?.outlineStatus;
    return (
      status?.complete &&
      !status.labelPreviews &&
      LOCAL_SCANNERS.has(this.result.snapshot.scannerName)
    );
  }

  // Geometry is only a scheduling hint. The scanner still decides whether
  // a local edit is valid, off the synchronous input path.
  refreshDelay({ oldRange, newRange }) {
    if (!this.supportsHeadingEdits) return;
    if (this.delta || this.first !== this.last) return STRUCTURE_DELAY;
    const heading = headingAt(this.result.headers, this.first);
    if (!heading) return STRUCTURE_DELAY;
    const titleStart = heading.endPoint.column - heading.text.length;
    if (newRange.end.column === 0 && oldRange.end.column >= titleStart) return STRUCTURE_DELAY;
    return oldRange.start.column < titleStart && oldRange.end.column <= titleStart
      ? LEVEL_DELAY
      : TITLE_DELAY;
  }

  plan(snapshot, source) {
    const previous = this.result.snapshot;
    if (
      !Number.isFinite(this.first) ||
      this.revision !== snapshot.revision ||
      previous.grammar !== snapshot.grammar ||
      previous.config !== snapshot.config ||
      this.source.lineCount + this.delta !== source.lineCount
    )
      return;
    // Test both complete spans: removing a fence or joining two pieces of
    // a delimiter can change headings far beyond the edited rows.
    if (this.isBody(this.source, this.last) && this.isBody(source, this.last + this.delta))
      return { kind: "body", first: this.first, delta: this.delta, headers: this.result.headers };
    if (!this.supportsHeadingEdits) return;
    // A SOFiSTiK line can also supply HEAD to the preceding program.
    // Only standalone comments are independent of their neighbours.
    if (snapshot.scannerName === "sofistik") {
      if (
        this.first !== this.last ||
        this.delta ||
        !boundedLine(this.source, this.first)?.startsWith("!") ||
        !boundedLine(source, this.first)?.startsWith("!")
      )
        return;
    }
    if (snapshot.scannerName === "markdown" || snapshot.scannerName === "typst") {
      // The new parser rejects fence matches. Check the original rows too:
      // removing a fence changes the interpretation of later headings.
      let remaining = MAX_EDIT_UNITS;
      for (let row = this.first; row <= this.last; row++) {
        const text = boundedLine(this.source, row);
        if (
          text == null ||
          text.length > remaining ||
          text.startsWith("```") ||
          text.startsWith("~~~")
        )
          return;
        remaining -= text.length;
      }
    }
    return {
      kind: "heading",
      previous: this.result.headers,
      first: this.first,
      last: this.last,
      delta: this.delta,
      keepLast: this.keepLast,
      scannerName: snapshot.scannerName,
      points: this.result.points,
    };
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

function headingAt(items, row) {
  while (items.length) {
    const item = items[precedingIndex(items, row)];
    if (!item || item.startPoint.row === row) return item;
    items = item.children;
  }
}

// A broken delimiter or a replacement in progress can briefly hide a
// heading. Keep the last paint until the normal stop-changing notification.
function isTransient(change, inserted, scanner, query) {
  if (inserted.some((item) => !item.text)) return true;
  if (change.delta || change.first !== change.last) return false;
  const old = headingAt(change.previous, change.first);
  const next = inserted[0];
  if (!old) return !next;
  if (!next) {
    const text = boundedLine(scanner.buffer.getTextSnapshot(), change.first).trimEnd();
    // Deleting the entire prefix leaves just the caption. A partial
    // deletion leaves some of the delimiter in front of it.
    // Markdown and Typst stop matching as soon as the title is empty.
    return (
      text !== old.text && (scanner.trigger.test(text) || (!!old.text && text.endsWith(old.text)))
    );
  }
  return (
    query &&
    old.text !== next.text &&
    !lumine.tools.fuzzyMatcher.score(next.text, query, { ignoreDiacritics: true }) &&
    lumine.tools.fuzzyMatcher.score(old.text, query, { ignoreDiacritics: true })
  );
}

function precedingIndex(items, row) {
  let low = 0,
    high = items.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (items[mid].startPoint.row <= row) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

// Find the existing heading by source row, copying only the arrays and
// nodes on its path. Most single-row changes only alter the caption.
function renameHeading(headers, replacement) {
  const row = replacement.startPoint.row;
  let heading;
  function replace(items) {
    const index = precedingIndex(items, row);
    if (index < 0) return;
    const item = items[index];
    let next;
    if (item.startPoint.row === row) {
      if (
        item.sofistik ||
        item.startPoint.column !== replacement.startPoint.column ||
        item.level !== replacement.level ||
        item.classList.length !== replacement.classList.length ||
        item.classList.some((name, i) => name !== replacement.classList[i])
      )
        return;
      next = { ...item, text: replacement.text, endPoint: replacement.endPoint };
      heading = next;
    } else {
      const children = replace(item.children);
      if (!children) return;
      next = { ...item, children };
    }
    const result = items.slice();
    result[index] = next;
    return result;
  }
  const result = replace(headers);
  if (!result) return;
  Object.defineProperty(result, "outlineStatus", { value: headers.outlineStatus });
  return { headers: result, heading, previous: headers };
}

// Partition source-ordered headings at their declared levels. Reuse an
// existing node if its children, coordinates and actual depth still agree.
function rebuildHierarchy(flat, offset, change, scanner) {
  const { delta, inserted, levelChanges } = change;
  const suffix = offset + inserted.length;
  const shift = (point) => ({ row: point.row + delta, column: point.column });
  let index = 0;
  function group(parent, depth, old) {
    let rows = old;
    let count = 0;
    while (index < flat.length && flat[index].level > parent) {
      if (depth > scanner.maxDepth) return;
      const position = index++;
      const item = flat[position];
      const moved = position >= suffix && delta !== 0;
      const lastRow =
        index < flat.length
          ? flat[index].startPoint.row + (index >= suffix ? delta : 0) - 1
          : scanner.buffer.getLineCount();
      const children = group(item.level, depth + 1, item.children);
      if (!children) return;
      let updated = item;
      if (position >= offset && position < suffix) {
        item.revel = depth;
        item.lastRow = lastRow;
        item.children = children;
      } else if (
        moved ||
        item.revel !== depth ||
        item.lastRow !== lastRow ||
        children !== item.children
      ) {
        updated = { ...item, revel: depth, lastRow, children };
        if (moved) {
          updated.startPoint = shift(item.startPoint);
          updated.endPoint = shift(item.endPoint);
        }
        if (item.revel !== depth) levelChanges.push({ from: item, to: updated });
      }
      if (rows === old && old[count] !== updated) rows = old.slice(0, count);
      if (rows !== old) rows.push(updated);
      count++;
    }
    return rows === old && count !== old.length ? old.slice(0, count) : rows;
  }
  const headers = group(-Infinity, 1, change.previous);
  if (!headers || index !== flat.length || headers === change.previous) return;
  Object.defineProperty(headers, "outlineStatus", { value: change.previous.outlineStatus });
  return headers;
}

function retainEditedHeadings({ removed, inserted, last, delta, retained }, keepLast) {
  const available = new Map(inserted.map((item) => [item.startPoint.row, item]));
  const pair = (old, row) => {
    const item = available.get(row);
    if (!item || item.text !== old.text || item.startPoint.column !== old.startPoint.column)
      return false;
    available.delete(row);
    retained.set(old, item);
    return true;
  };
  // Whole-line insertions/deletions can leave an unchanged heading at the
  // trailing boundary, even when the inserted title is a duplicate.
  if (keepLast && removed.at(-1)?.startPoint.row === last) pair(removed.at(-1), last + delta);
  for (const old of removed) {
    if (retained.has(old)) continue;
    const row = old.startPoint.row;
    if (!pair(old, row) && delta) pair(old, row + delta);
  }
}

// A retained heading is known to be outside code. Even in documents with
// fences elsewhere, the gap to a nearby heading can prove an insertion
// safe. Read only short prefixes, never the text of the entire section.
function clearGap(source, start, end) {
  if (end - start > MAX_EDIT_ROWS) return false;
  for (let row = start; row < end; row++) {
    const offset = source.lineStart(row);
    const prefix = source.slice(offset, Math.min(offset + 3, source.length));
    if (prefix === "```" || prefix === "~~~") return false;
  }
  return true;
}

function editHeadings(change, scanner, query) {
  const { previous, first, last, delta, scannerName } = change;
  const inserted = scanner.scanEditedRows(first, last + delta);
  if (!inserted || (query != null && isTransient(change, inserted, scanner, query))) return;
  if (!delta && first === last && inserted.length === 1) {
    const renamed = renameHeading(previous, inserted[0]);
    if (renamed) return { headers: renamed.headers, renamed };
  }
  const status = previous.outlineStatus;
  if (scannerName === "sofistik" || omittedByDepth(status)) return;
  const flat = [],
    removed = [];
  let offset = 0;
  function collect(items) {
    for (const item of items) {
      const row = item.startPoint.row;
      if (row < first) offset++;
      if (row >= first && row <= last) removed.push(item);
      else flat.push(item);
      if (item.children.length) collect(item.children);
    }
  }
  collect(previous);
  if (flat.length + inserted.length > HEADING_LIMIT) return;
  if (
    !removed.length &&
    (scannerName === "markdown" || scannerName === "typst") &&
    hasIgnoredMatches(status)
  ) {
    const source = scanner.buffer.getTextSnapshot();
    const start = offset ? flat[offset - 1].startPoint.row + 1 : 0;
    const next = flat[offset]?.startPoint.row;
    if (
      !clearGap(source, start, first) &&
      (next == null || !clearGap(source, last + delta + 1, next + delta))
    )
      return;
  }
  if (
    !delta &&
    removed.length === inserted.length &&
    removed.every(
      (old, i) =>
        old.level === inserted[i].level && old.startPoint.row === inserted[i].startPoint.row,
    )
  )
    return;
  flat.splice(offset, 0, ...inserted);
  const structure = {
    previous,
    first,
    last,
    delta,
    inserted,
    removed,
    levelChanges: [],
    retained: new Map(),
  };
  const headers = rebuildHierarchy(flat, offset, structure, scanner);
  if (!headers) return;
  retainEditedHeadings(structure, change.keepLast);
  return { headers, structure };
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

module.exports = {
  OutlineEdit,
  shiftHeadings,
  editHeadings,
  MAX_BURST_WAIT,
};
