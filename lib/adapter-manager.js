const { Disposable } = require("lumine");
const NAVIGATION_TARGET = Symbol("navigationTarget");

class AdapterManager {
  constructor() {
    this.registry = new Set();
    this.snapshotIds = new WeakMap();
    this.active = null;
    this.observation = null;
    this._headersDispose = null;
  }

  consume(adapter) {
    this.registry.add(adapter);
    return new Disposable(() => this.registry.delete(adapter));
  }

  getForItem(item) {
    for (const adapter of this.registry) {
      if (adapter.handlesItem?.(item)) return adapter;
    }
    return null;
  }

  subscribe(adapter, item, { onHeaders, onWillInitialize, onDidInitialize }) {
    this.unsubscribe();
    this.active = adapter;
    const observation = {
      initializing: true,
      loading: false,
      revision: 0,
      pending: Promise.resolve(),
      onDidInitialize,
    };
    this.observation = observation;
    onWillInitialize?.();
    const subscription = adapter.observeHeaders(item, (headers, options = {}) => {
      if (this.observation !== observation) return;
      if (Object.hasOwn(options, "loading")) observation.loading = options.loading === true;
      if (observation.loading && !observation.initializing) {
        observation.initializing = true;
        onWillInitialize?.();
      }
      const update = onHeaders(headers, options);
      if (this.observation !== observation || !observation.initializing) return;
      this.trackInitialization(update);
    });
    if (this.observation === observation) this._headersDispose = subscription;
    else subscription?.dispose();
  }

  trackInitialization(update) {
    const observation = this.observation;
    if (!observation) return;
    observation.initializing = true;
    const revision = ++observation.revision;
    // A state-only completion or a newly created tree can arrive before an
    // earlier render. Initialization includes all outstanding DOM work.
    observation.pending = Promise.all([observation.pending, update]).then(() => {});
    if (observation.loading) return;
    observation.pending.then(() => {
      if (
        this.observation !== observation ||
        observation.revision !== revision ||
        observation.loading
      )
        return;
      observation.initializing = false;
      observation.onDidInitialize?.();
    });
  }

  unsubscribe() {
    this.observation = null;
    if (this._headersDispose) {
      this._headersDispose.dispose();
      this._headersDispose = null;
    }
    this.active = null;
  }

  buildHeaders(rawHeaders, paneItem, snapshot, previous, structure) {
    if (!Array.isArray(rawHeaders)) return null;
    if (!isAdapterTree(rawHeaders)) return null;
    const adapter = this.active;
    if (!adapter) return null;
    const traceByVisibility = hasAdapterVisibility(rawHeaders);
    const maxDepth = Math.min(64, lumine.config.get("navigation-panel.editor.maxHeadingDepth"));
    // A reusable scanner snapshot fixes both the tree order and depth
    // limit. Retain its IDs across tab switches, never its editor callbacks.
    const reuse = snapshot?.reusable;
    const ids = reuse && this.snapshotIds.get(snapshot);
    let index = 0;
    // Reserve all former IDs, including the removed ones. A new heading
    // can occupy the exact location of a retained or just deleted row.
    const reuseRows = structure && previous && reuse && !ids;
    const identity = ids
      ? () => ids[index++]
      : createHeaderIdentity(reuseRows ? previous : rawHeaders);
    const headers = augmentAdapterItems(
      rawHeaders,
      paneItem,
      adapter,
      traceByVisibility,
      maxDepth,
      identity,
      reuseRows ? survivingRows(previous, structure) : null,
    );
    if (reuse && !ids) {
      const assigned = [];
      const collect = (items) => {
        for (const header of items) {
          assigned.push(header.id);
          if (header.children.length) collect(header.children);
        }
      };
      collect(headers);
      this.snapshotIds.set(snapshot, assigned);
    }
    if (rawHeaders.outlineStatus)
      Object.defineProperty(headers, "outlineStatus", { value: rawHeaders.outlineStatus });
    return headers;
  }

  retainSnapshotIds(previous, snapshot) {
    const ids = this.snapshotIds.get(previous);
    if (ids) this.snapshotIds.set(snapshot, ids);
  }

  retargetHeaders(headers, paneItem) {
    for (const header of headers || []) {
      const target = header[NAVIGATION_TARGET];
      if (target) {
        if (header.editor === target.item) header.editor = paneItem;
        target.item = paneItem;
      }
      this.retargetHeaders(header.children, paneItem);
    }
  }
}

// Local structural scans have at most one heading per line. Inside the
// edited span only the scanner can disambiguate equal titles and insertions
// at column zero. Beyond it the same row translation applies to all nodes.
function survivingRows(headers, { first, last, delta, rows }) {
  const survivors = new Map();
  function collect(items) {
    for (const header of items) {
      const old = header.startPoint.row;
      const row = old < first ? old : old > last ? old + delta : rows.get(old);
      if (row != null) survivors.set(row, header);
      if (header.children.length) collect(header.children);
    }
  }
  collect(headers);
  return survivors;
}

function isAdapterTree(items) {
  return items.every(
    (item) => item && Array.isArray(item.children) && isAdapterTree(item.children),
  );
}

function hasAdapterVisibility(items) {
  return items.some(
    (item) =>
      item &&
      (item.visible !== undefined ||
        item.visibility !== undefined ||
        hasAdapterVisibility(Array.isArray(item.children) ? item.children : [])),
  );
}

function createHeaderIdentity(items) {
  const usedIds = new Set();
  const occurrences = new Map();
  const reserve = (headers) => {
    for (const header of headers) {
      if (header.id != null) usedIds.add(header.id);
      reserve(header.children);
    }
  };
  reserve(items);

  return (source) => {
    if (source.id != null) return source.id;
    const base = JSON.stringify([
      source.filePath ?? "",
      source.startPoint?.row ?? null,
      source.startPoint?.column ?? null,
      source.startPoint ? "" : String(source.text || "").trim(),
    ]);
    let occurrence = occurrences.get(base) ?? 0;
    let id;
    do {
      id = `header:${base}:${occurrence++}`;
    } while (usedIds.has(id));
    occurrences.set(base, occurrence);
    usedIds.add(id);
    return id;
  };
}

function augmentAdapterItems(
  items,
  paneItem,
  adapter,
  traceByVisibility,
  maxDepth,
  identity,
  survivors,
  revel = 1,
) {
  if (maxDepth < revel) return [];

  return items.map((item) => {
    const source = item || {};
    const startPoint = source.startPoint;
    const prior = survivors?.get(startPoint.row);
    const keep =
      prior &&
      prior.text === source.text &&
      prior.classList.length === source.classList.length &&
      prior.classList.every((name, i) => name === source.classList[i]);
    const id = prior?.id ?? identity(source);
    const children = source.children?.length
      ? augmentAdapterItems(
          source.children,
          paneItem,
          adapter,
          traceByVisibility,
          maxDepth,
          identity,
          survivors,
          revel + 1,
        )
      : keep && !prior.children.length
        ? prior.children
        : [];
    if (keep) {
      prior.level = source.level;
      prior.revel = revel;
      prior.children = children;
      prior.startPoint = startPoint;
      prior.endPoint = source.endPoint;
      prior.lastRow = source.lastRow;
      prior.currentCount = source.currentCount;
      prior.stackCount = source.stackCount;
      prior.visibility = source.visibility;
      return prior;
    }
    const header = {
      ...source,
      id,
      text: String(source.text || "").trim(),
      level: source.level ?? revel,
      revel,
      classList: Array.isArray(source.classList) ? source.classList : [],
      children,
      startPoint,
      endPoint: source.endPoint || startPoint,
      lastRow: source.lastRow ?? startPoint?.row,
      currentCount: source.currentCount ?? (source.current ? 1 : 0),
      stackCount: source.stackCount ?? (source.active || source.current ? 1 : 0),
      visibility: source.visibility ?? (source.visible ? 1 : 0),
      traceByVisibility,
    };
    const target = { adapter, item: paneItem };
    Object.defineProperty(header, NAVIGATION_TARGET, { value: target });
    header.navigate = (options) => target.adapter.navigateTo(target.item, header, options);
    return header;
  });
}

module.exports = { AdapterManager };
