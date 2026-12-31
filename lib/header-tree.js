// Tree operations shared by scanner snapshots, editor tracking and the public
// header model. Only the presentation trees receive state and caption writes.
function flatten(headers, items = []) {
  for (const item of headers) {
    items.push(item);
    if (item.children.length) flatten(item.children, items);
  }
  return items;
}

// Scanner output is ordered by source row. Find the last heading on an
// equal row too, matching the reverse walk used for unordered adapter data.
function headerAtOrBefore(headers, row) {
  return headers[precedingIndex(headers, row)];
}

function precedingIndex(headers, row) {
  return firstSectionAfter(headers, row, startRow) - 1;
}

function startRow(header) {
  return header.startPoint.row;
}

function firstSectionAfter(headers, row, getRow = (value) => value) {
  let low = 0;
  let high = headers.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (getRow(headers[middle]) <= row) low = middle + 1;
    else high = middle;
  }
  return low;
}

// Each affected ancestor is visited before its descendants, even when
// several cursor and viewport changes share a path.
function headerAtPath(headers, path, affected) {
  let item;
  for (const index of path) {
    item = headers?.[index];
    if (!item) return;
    affected?.add(item);
    headers = item.children;
  }
  return item;
}

function applyStateChanges(headers, { stateChanges, visibilityChanges }) {
  const affected = new Set();
  for (const change of stateChanges ?? visibilityChanges) {
    const item = headerAtPath(headers, change.path, affected);
    if (!item) continue;
    if (!stateChanges) item.visibility = change.visibility;
    else {
      for (const field of ["currentCount", "stackCount", "visibility"]) {
        if (Object.hasOwn(change, field)) item[field] = change[field];
      }
    }
  }
  return [...affected];
}

function applyHeaderEdits(headers, edits) {
  const captions = [];
  let renamed = false;
  for (const change of edits) {
    const header = headerAtPath(headers, change.path);
    const { item } = change;
    header.startPoint = item.startPoint;
    header.endPoint = item.endPoint;
    header.lastRow = item.lastRow;
    header.text = item.text;
    if (change.renamed || change.moved) captions.push(header);
    renamed ||= change.renamed;
  }
  return { captions, renamed };
}

function clearVisibleItems(headers) {
  if (!headers) return false;
  let changed = false;
  for (const header of headers) {
    if (header.visibility !== 0) {
      header.visibility = 0;
      changed = true;
    }
    if (header.children?.length && clearVisibleItems(header.children)) changed = true;
  }
  return changed;
}

function mergeStateChanges(...groups) {
  const changes = new Map();
  for (const group of groups) {
    for (const change of group) {
      const key = change.path.join(",");
      changes.set(key, { ...changes.get(key), ...change });
    }
  }
  return [...changes.values()];
}

function collectEditorStateChanges(headers, rawHeaders, path = [], changes = []) {
  if (!Array.isArray(rawHeaders) || headers.length !== rawHeaders.length) return null;
  for (let index = 0; index < headers.length; index++) {
    const header = headers[index];
    const raw = rawHeaders[index];
    if (!raw) return null;
    const { currentCount = 0, stackCount = 0, visibility = 0 } = raw;
    if (
      header.currentCount !== currentCount ||
      header.stackCount !== stackCount ||
      header.visibility !== visibility
    ) {
      changes.push({ path: [...path, index], currentCount, stackCount, visibility });
    }
    if (header.children.length || raw.children?.length) {
      path.push(index);
      if (collectEditorStateChanges(header.children, raw.children, path, changes) === null)
        return null;
      path.pop();
    }
  }
  return changes;
}

module.exports = {
  flatten,
  precedingIndex,
  headerAtOrBefore,
  firstSectionAfter,
  clearVisibleItems,
  applyHeaderEdits,
  applyStateChanges,
  collectEditorStateChanges,
  mergeStateChanges,
};
