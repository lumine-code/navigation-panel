const INPUT_LIMIT = 65536;
const HEADING_LIMIT = 5000;
const LABEL_LIMIT = 1024;
const SHORT_ROW_LIMIT = 256;
const CHECK_INTERVAL = 16;
class HeadingLimit extends Error {}

function rowPattern(source, windowRows) {
  let result = "",
    inClass = false;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === "\\") {
      result += char + (source[++index] ?? "");
      continue;
    }
    if (char === "[") inClass = true;
    if (char === "]") inClass = false;
    result +=
      !inClass && char === "^" && windowRows > 1
        ? "(?<![^\\n])"
        : !inClass && char === "$"
          ? "(?=\\r?\\n|$)"
          : char;
  }
  return result;
}

function preview(text) {
  if (text.length <= LABEL_LIMIT) return text;
  let end = LABEL_LIMIT;
  if (text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
  return text.slice(0, end) + "…";
}

function rowEnd(source, start, row) {
  const end = row + 1 < source.lineCount ? source.lineStart(row + 1) - 1 : source.length;
  return end > start && source.charCodeAt(end - 1) === 13 ? end - 1 : end;
}

function boundedLine(source, row) {
  if (row >= source.lineCount) return;
  const start = source.lineStart(row);
  const end = rowEnd(source, start, row);
  if (end - start <= INPUT_LIMIT) return source.slice(start, end);
}

function rowRange(row, match) {
  return {
    start: { row, column: match.index },
    end: { row, column: match.index + match[0].length },
  };
}

class ScannerAbstract {
  constructor(buffer) {
    this.buffer = buffer;
    this.maxDepth = Math.min(64, lumine.config.get("navigation-panel.editor.maxHeadingDepth"));
    this.regex = this.getRegex();
  }

  getRegex() {
    return;
  }

  beforeScan() {
    return;
  }

  scan(callback, options = {}) {
    const source = this.buffer.getTextSnapshot();
    return this.runSteps(this.scanRows(source, callback), source, options);
  }

  runSteps(steps, source, { signal } = {}) {
    const { buffer } = this;
    const revision = buffer.getTextRevision();
    const generation = (this.scanGeneration = (this.scanGeneration ?? 0) + 1);
    const check = () => {
      signal?.throwIfAborted();
      if (
        buffer.isDestroyed() ||
        buffer.getTextRevision() !== revision ||
        this.scanGeneration !== generation
      )
        throw new DOMException("The navigation scan was superseded.", "AbortError");
    };
    const step = () => {
      check();
      return steps.next();
    };
    if (source.length <= INPUT_LIMIT) {
      while (!step().done) {
        /* bounded synchronous inputs retain the existing API */
      }
      return;
    }
    return (async () => {
      // Allow the caller to supersede a large scan even when a fast machine
      // can finish all its rows within the first time slice.
      await Promise.resolve();
      let deadline = performance.now() + 4;
      let shortMatches = 0;
      for (let next = step(); !next.done; next = step()) {
        // Match callbacks can edit the buffer or abort the scan. Always
        // recheck validity, but batch clock reads for short matched rows.
        if (next.value < SHORT_ROW_LIMIT && ++shortMatches < CHECK_INTERVAL) continue;
        shortMatches = 0;
        if (performance.now() >= deadline) {
          await new Promise((resolve) => setImmediate(resolve));
          deadline = performance.now() + 4;
        }
      }
    })();
  }

  *scanRows(source, callback) {
    const windowRows = this.windowRows ?? 1;
    const flags = [...new Set(this.regex.flags.replace(/m/g, "") + "g")].join("");
    const regex = new RegExp(rowPattern(this.regex.source, windowRows), flags);
    // The snapshot can stream complete lines directly when its longest
    // span is bounded. UTF-16 match indices already are buffer columns.
    // Larger spans and multi-line patterns need the explicit windows below.
    if (windowRows === 1 && source.maxLineSpan <= INPUT_LIMIT) {
      let row = 0;
      for (let text of source.lines()) {
        // Limit runs of short unmatched rows between checkpoints.
        if (row % CHECK_INTERVAL === 0 || text.length >= SHORT_ROW_LIMIT) yield;
        if (row === source.lineCount - 1 && text.endsWith("\r")) text = text.slice(0, -1);
        let match;
        while ((match = regex.exec(text))) {
          callback({ range: rowRange(row, match), match, source });
          yield text.length;
          if (!match[0].length) regex.lastIndex++;
        }
        row++;
      }
      return;
    }
    let resume = 0;
    for (let row = 0; row < source.lineCount; row++) {
      yield;
      const start = source.lineStart(row);
      if (windowRows > 1 && resume > start) continue;
      const lastRow = Math.min(source.lineCount - 1, row + windowRows - 1);
      const end = rowEnd(source, start, lastRow);
      if (end - start > INPUT_LIMIT) {
        this.status.omittedRows++;
        const omitted = this.omittedRow?.(source, start, end, row);
        if (omitted) {
          const consumedEnd = yield* omitted;
          if (Number.isSafeInteger(consumedEnd)) resume = Math.max(resume, consumedEnd);
        }
        continue;
      }
      const text = source.slice(start, end);
      regex.lastIndex = Math.max(0, resume - start);
      let match;
      while ((match = regex.exec(text))) {
        const matchStart = start + match.index,
          matchEnd = matchStart + match[0].length;
        // A single oversized line can route every row through this path.
        // Ordinary rows still have direct UTF-16 columns.
        let range;
        if (windowRows === 1) range = rowRange(row, match);
        else {
          const first = source.positionAt(matchStart);
          if (first.row !== row) break;
          range = { start: first, end: source.positionAt(matchEnd) };
        }
        callback({ range, match, source });
        yield text.length;
        resume = matchEnd;
        if (!match[0].length) regex.lastIndex++;
      }
    }
  }

  getHeaders(options) {
    const headers = [];
    const closeRow = this.buffer.getLineCount();
    let lastItem = null;
    this.beforeScan();
    this.status = { complete: true, omittedRows: 0, headingLimit: false, labelPreviews: 0 };
    const status = this.status;
    let count = 0;
    const consume = (object) => {
      const item = this.parse(object);
      if (!item) {
        return;
      }
      if (count === HEADING_LIMIT) {
        if (lastItem) lastItem.lastRow = object.range.start.row - 1;
        status.headingLimit = true;
        throw new HeadingLimit();
      }
      count++;
      item.text = item.text.trim();
      if (item.text.length > LABEL_LIMIT) {
        status.labelPreviews++;
        item.text = preview(item.text);
      }
      item.children = [];
      item.startPoint = object.range.start;
      item.endPoint = object.range.end;
      item.lastRow = closeRow;
      this.stacker(headers, item, 1);
      if (lastItem) {
        lastItem.lastRow = item.startPoint.row - 1;
      }
      lastItem = item;
    };
    const finish = () => {
      status.complete = !status.omittedRows && !status.headingLimit;
      Object.defineProperty(headers, "outlineStatus", { value: status, enumerable: false });
      return headers;
    };
    const failed = (error) => {
      if (error instanceof HeadingLimit) return finish();
      throw error;
    };
    try {
      const scanned = this.scan(consume, options);
      return scanned?.then ? scanned.then(finish, failed) : finish();
    } catch (error) {
      return failed(error);
    }
  }

  stacker(stack, item, revel) {
    while (revel <= this.maxDepth) {
      item.revel = revel;
      if (!stack.length || stack.at(-1).level >= item.level) {
        stack.push(item);
        return;
      }
      stack = stack.at(-1).children;
      revel++;
    }
  }

  parse(object) {
    return {
      level: object.level,
      text: object.text,
      classList: object.classList,
    };
  }
}

module.exports = { ScannerAbstract, preview, boundedLine };
