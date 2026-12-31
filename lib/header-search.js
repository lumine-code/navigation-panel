const { flatten } = require("./header-tree");

// The public matcher prepares candidates synchronously. Keep both the
// number of rows and the amount of Unicode text in one call small.
const MAX_ROWS = 256;
const MAX_UNITS = 8192;
const MAX_RETURN_PAGES = 64;
const MAX_INLINE_CHANGES = 16;
const NO_CHILDREN = Object.freeze([]);

function syncState(result) {
  const source = result.sourceItem;
  result.filterRow = source.startPoint?.row;
  result.currentCount = source.currentCount;
  result.stackCount = source.stackCount;
  result.visibility = source.visibility;
}

function compareMatches(a, b) {
  return b.score - a.score || a.index - b.index;
}

function rankOf(matches, match) {
  let low = 0,
    high = matches.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (compareMatches(matches[mid], match) < 0) low = mid + 1;
    else high = mid;
  }
  return low;
}

function searchRow(item, index, score, renderMatch, matcher, candidate) {
  return {
    index,
    score,
    matcher,
    candidate,
    renderMatch,
    sourceItem: item,
    id: item.id,
    text: item.text,
    display: item.display,
    badge: item.badge,
    classList: item.classList,
    filterRow: item.startPoint?.row,
    navigate: item.navigate,
    toggleProg: item.toggleProg,
    children: NO_CHILDREN,
    currentCount: item.currentCount,
    stackCount: item.stackCount,
    visibility: item.visibility,
  };
}

// In a query without digits the values of ASCII digits cannot affect a
// match, its case, word boundaries or offsets. Require the exact same
// character at every other position, including punctuation and whitespace.
function sameNumberedTitle(left, right) {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    const a = left.charCodeAt(i);
    const b = right.charCodeAt(i);
    if (a !== b && (a < 48 || a > 57 || b < 48 || b > 57)) return false;
  }
  return true;
}

function containsDigits(text, digits) {
  let position = -1;
  for (let i = 0; i < digits.length; i++) {
    position = text.indexOf(digits[i], position + 1);
    if (position === -1) return false;
  }
  return true;
}

module.exports = class HeaderSearch {
  constructor(headers, previous, highlight, sourceRevision) {
    this.headers = headers;
    this.highlight = highlight;
    this.sourceRevision = sourceRevision;
    this.indexItems(flatten(headers));

    // Keep at most one other document's prepared text. Never retain its
    // header objects, editor-bound actions, selection or rendered results.
    if (previous && sourceRevision !== previous.sourceRevision) {
      const saved = previous.returnPages;
      this.returnPages = previous.forReturn();
      if (
        saved?.titles.length === this.items.length &&
        saved.titles.every((text, index) => this.items[index].text === text)
      ) {
        this.pages = saved.pages;
        return;
      }
    } else {
      this.returnPages = previous?.returnPages;
    }

    this.buildPages(previous);
  }

  indexItems(items) {
    this.items = items;
    this.positions = new Map();
    this.pages = [];
    this.nextPage = 0;
    // Header locations and captions can now be updated in place. Compare
    // against the strings actually used to build the prepared candidates.
    this.titles = items.map((item, index) => {
      this.positions.set(item, index);
      return item.text;
    });
  }

  buildPages(previous) {
    // An insertion before the first heading moves every later candidate.
    // Reuse a page only after checking all captions in their new order.
    let start = 0;
    if (previous) {
      const shift = this.items.length - previous.titles.length;
      for (const page of previous.pages) {
        if (!page.candidates && !page.numeric) continue;
        const length = page.end - page.start;
        // Merge small fragments on the next insertion or removal.
        if (shift && length < MAX_ROWS / 2 && page.units < MAX_UNITS / 2) continue;
        let offset = page.start;
        if (offset < start || !this.sameTitles(previous, page, offset)) {
          offset += shift;
          if (!shift || offset < start || !this.sameTitles(previous, page, offset)) continue;
        }
        this.addPages(start, offset);
        start = offset + length;
        this.pages.push({ ...page, start: offset, end: start });
      }
    }
    this.addPages(start, this.items.length);
  }

  forReturn() {
    if (this.pages.length > MAX_RETURN_PAGES || this.pages.some((page) => page.units > MAX_UNITS))
      return;
    return { titles: this.titles, pages: this.pages };
  }

  get prepared() {
    // Bound speculative work even for very long titles from external adapters.
    return this.nextPage >= Math.min(MAX_RETURN_PAGES, this.pages.length);
  }

  sameTitles(previous, page, offset) {
    for (let i = page.start; i < page.end; i++) {
      if (previous.titles[i] !== this.titles[offset++]) return false;
    }
    return true;
  }

  addPages(start, limit, pages = this.pages) {
    while (start < limit) {
      let end = start;
      let units = 0;
      while (end < limit && end - start < MAX_ROWS) {
        const size = this.items[end].text.length;
        if (units + size > MAX_UNITS && end > start) break;
        units += size;
        end++;
      }
      pages.push({ start, end, units });
      start = end;
    }
  }

  prepare(page, digits = "") {
    if (page.candidates && (!digits || !page.candidates.grouped)) return page.candidates;
    if (digits && page.numeric && digits.startsWith(page.numeric.digits)) return page.numeric;

    const texts = [];
    const starts = [];
    for (let i = page.start; i < page.end; i++) {
      const { text } = this.items[i];
      if (digits) {
        // Digits are required, in order, even in a fuzzy match. A longer
        // numeric prefix can use the same subset. Core still scores each
        // original title and provides the exact highlight positions.
        if (!containsDigits(text, digits)) continue;
      } else if (texts.length && sameNumberedTitle(texts.at(-1), text)) continue;
      texts.push(text);
      starts.push(i - page.start);
    }
    const matcher = texts.length
      ? lumine.tools.fuzzyMatcher.setCandidates(texts, { ignoreDiacritics: true })
      : null;
    if (digits) return (page.numeric = { matcher, starts, digits });
    const grouped = texts.length !== page.end - page.start;
    return (page.candidates = { matcher, starts: grouped ? starts : null, grouped });
  }

  // Only install a complete order. A newer query can keep the prepared
  // pages and discard the unfinished ranking without changing the list.
  *rank(query) {
    if (this.query === query) return;
    const matches = [];
    const digits = query.replace(/\D/g, "");
    const renderMatch = ({ matcher, candidate, text }) => {
      const positions = matcher
        ? matcher.getMatchIndexes(candidate, query)
        : lumine.tools.fuzzyMatcher.match(text, query, {
            ignoreDiacritics: true,
            recordMatchIndexes: true,
          })?.matchIndexes;
      return this.highlight(text, positions ?? []);
    };
    for (const page of this.pages) {
      const { matcher, starts, grouped } = this.prepare(page, digits);
      for (const { id, score } of matcher?.match(query) ?? []) {
        const first = page.start + (starts ? starts[id] : id);
        const end = grouped ? page.start + (starts[id + 1] ?? page.end - page.start) : first + 1;
        for (let index = first; index < end; index++) {
          matches.push(searchRow(this.items[index], index, score, renderMatch, matcher, id));
        }
      }
      if (page.end < this.items.length) yield;
    }
    matches.sort(compareMatches);
    if (!digits) this.nextPage = this.pages.length;
    this.matches = matches;
    this.renderMatch = renderMatch;
    this.lastScore = null;
    this.query = query;
  }

  // A partial edit that drops a match waits for the buffer to settle.
  // The same title is normally scored again immediately at publication.
  acceptsTitle(before, after) {
    const score = this.score(after);
    return Boolean(score || !this.score(before));
  }

  score(text) {
    const { query, lastScore } = this;
    if (lastScore && lastScore.query === query && lastScore.text === text) return lastScore.score;
    const score = lumine.tools.fuzzyMatcher.score(text, query, { ignoreDiacritics: true });
    this.lastScore = { text, query, score };
    return score;
  }

  // Only for the committed query. The active results own their original
  // matchers, so a renamed representative cannot change its siblings'
  // highlights. Rebuild the affected page lazily for the next query.
  rename(item, byItem) {
    const index = this.positions.get(item);
    if (this.titles[index] === item.text) return false;
    const pageIndex = this.pages.findIndex((page) => page.end > index);
    const page = this.pages[pageIndex];
    this.titles[index] = item.text;
    const replacement = [];
    this.addPages(page.start, page.end, replacement);
    this.pages.splice(pageIndex, 1, ...replacement);
    this.nextPage = Math.min(this.nextPage, pageIndex);

    const { matches } = this;
    const score = this.score(item.text);
    const old = byItem.get(item);
    const position = old ? rankOf(matches, old) : -1;
    if (!score) {
      if (!old) return false;
      matches.splice(position, 1);
      byItem.delete(item);
      return true;
    }

    const row = old ?? searchRow(item, index, score, this.renderMatch);
    row.text = item.text;
    row.score = score;
    row.matcher = null;
    if (old) {
      if (
        (position === 0 || compareMatches(matches[position - 1], row) < 0) &&
        (position + 1 === matches.length || compareMatches(row, matches[position + 1]) < 0)
      )
        return false;
      matches.splice(position, 1);
    } else byItem.set(item, row);
    matches.splice(rankOf(matches, row), 0, row);
    return true;
  }

  // Only for the committed query. Reparenting does not change the order
  // of surviving titles. Verify this before touching the published rows,
  // since source order also breaks ties between equal fuzzy scores.
  restructure(headers, byItem) {
    if (!this.query || !byItem || byItem.size !== this.matches.length) return false;
    const items = flatten(headers);
    if (Math.abs(items.length - this.items.length) > MAX_INLINE_CHANGES) return false;
    const additions = new Map();
    let last = -1;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const position = this.items[i] === item ? i : this.positions.get(item);
      if (position === undefined) {
        if (additions.size === MAX_INLINE_CHANGES || additions.has(item)) return false;
        additions.set(item, i);
      } else {
        if (position <= last || this.titles[position] !== item.text) return false;
        last = position;
      }
    }
    const removed = this.items.length + additions.size - items.length;
    if (removed > MAX_INLINE_CHANGES) return false;

    this.headers = headers;
    const { matches } = this;
    if (!removed && !additions.size) {
      // Changing parents alone has no effect on a flat result list.
      // Track only rows whose cursor or viewport indicators changed.
      let stateChanges = [];
      for (const row of matches) {
        const source = row.sourceItem;
        if (row.filterRow !== source.startPoint?.row) stateChanges = null;
        else if (
          row.currentCount === source.currentCount &&
          row.stackCount === source.stackCount &&
          row.visibility === source.visibility
        )
          continue;
        stateChanges?.push(row);
        syncState(row);
      }
      return { stateChanges };
    }
    const previous = { pages: this.pages, titles: this.titles };
    this.indexItems(items);
    this.buildPages(previous);
    let kept = 0;
    for (const row of matches) {
      const item = row.sourceItem;
      const index = this.positions.get(item);
      if (index === undefined) {
        byItem.delete(item);
        continue;
      }
      row.index = index;
      syncState(row);
      matches[kept++] = row;
    }
    matches.length = kept;
    for (const [item, index] of additions) {
      const score = this.score(item.text);
      if (!score) continue;
      const row = searchRow(item, index, score, this.renderMatch);
      matches.splice(rankOf(matches, row), 0, row);
      byItem.set(item, row);
    }
    return { stateChanges: null };
  }

  results(query) {
    // A provider replacing the document layout synchronously needs the
    // matching outline in the same turn. Normal large queries rank ahead.
    for (const _step of this.rank(query)) {
      // Consume the remaining pages.
    }
    const byItem = new Map();
    // State can change between batches or while the query is cleared.
    for (const result of this.matches) {
      syncState(result);
      byItem.set(result.sourceItem, result);
    }
    return { results: this.matches, byItem };
  }
};
