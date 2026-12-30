// The public matcher prepares candidates synchronously. Keep both the
// number of rows and the amount of Unicode text in one call small.
const MAX_ROWS = 256;
const MAX_UNITS = 8192;
const MAX_RETURN_PAGES = 64;
const NO_CHILDREN = Object.freeze([]);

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
    this.items = [];
    this.pages = [];
    this.nextPage = 0;
    const visit = (items) => {
      for (const item of items) {
        this.items.push(item);
        if (item.children.length) visit(item.children);
      }
    };
    visit(headers);
    // Header locations and captions can now be updated in place. Compare
    // against the strings actually used to build the prepared candidates.
    this.titles = this.items.map((item) => item.text);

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

    // An insertion before the first heading moves every later candidate.
    // Reuse a page only after checking all captions in their new order.
    let start = 0;
    if (previous) {
      const shift = this.items.length - previous.items.length;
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

  addPages(start, limit) {
    while (start < limit) {
      let end = start;
      let units = 0;
      while (end < limit && end - start < MAX_ROWS) {
        const size = this.items[end].text.length;
        if (units + size > MAX_UNITS && end > start) break;
        units += size;
        end++;
      }
      this.pages.push({ start, end, units });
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
    const renderMatch = ({ matcher, candidate, text }) =>
      this.highlight(text, matcher.getMatchIndexes(candidate, query) ?? []);
    for (const page of this.pages) {
      const { matcher, starts, grouped } = this.prepare(page, digits);
      for (const { id, score } of matcher?.match(query) ?? []) {
        const first = page.start + (starts ? starts[id] : id);
        const end = grouped ? page.start + (starts[id + 1] ?? page.end - page.start) : first + 1;
        for (let index = first; index < end; index++) {
          const item = this.items[index];
          // A flat search row only needs its caption, actions and state.
          // Keep adapter metadata and subtrees on the original node.
          matches.push({
            index,
            score,
            matcher,
            candidate: id,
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
            currentCount: 0,
            stackCount: 0,
            visibility: 0,
          });
        }
      }
      if (page.end < this.items.length) yield;
    }
    matches.sort((a, b) => b.score - a.score || a.index - b.index);
    if (!digits) this.nextPage = this.pages.length;
    this.matches = matches;
    this.query = query;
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
      const source = result.sourceItem;
      result.filterRow = source.startPoint?.row;
      result.currentCount = source.currentCount;
      result.stackCount = source.stackCount;
      result.visibility = source.visibility;
      byItem.set(source, result);
    }
    return { results: this.matches, byItem };
  }
};
