// SelectList keeps its snapshot after the dialog closes. Keep the editor,
// adapter metadata and navigation closures out of those retained rows.
class HeaderRow {
  constructor(header, text, index) {
    this.index = index;
    this.id = header.id;
    this.text = text;
    this.classList = header.classList;
    this.badge = header.badge;
    this.filePath = header.filePath;
    this.row = header.startPoint?.row;
  }
}

class NavigationList {
  constructor({ getItems, hasHeaders, didConfirmSelection, didScrollSelection }) {
    this.getItems = getItems;
    this.hasHeaders = hasHeaders;
    this.didConfirmSelection = didConfirmSelection;
    this.didScrollSelection = didScrollSelection;
    this.snapshot = null;

    this.selectListHost = lumine.workspace.addSelectList(
      {
        emptyMessage: "No headers found",
        getItemId: (item) => item.id,
        search: {
          getFilterText: (item) => this.primaryTextForItem(item),
          algorithm: "fuzzaldrin",
          ignoreDiacritics: true,
        },
        renderItem: (item, options) => this.renderItem(item, options),
        source: {
          mode: "snapshot",
          load: ({ signal }) => this.loadItems(signal),
        },
        commands: {
          "navigation-panel:open-selected-header": {
            description: "Scroll the editor to the selected header.",
            didDispatch: (event) => this.confirmSelection(event.detail.item),
          },
          "navigation-panel:scroll": {
            description: "Scroll the editor to the selected header, keeping the list open.",
            didDispatch: (event) => this.scrollSelection(event.detail.item),
          },
        },
        actions: [
          {
            command: "navigation-panel:open-selected-header",
            context: "item",
            primary: true,
            group: "Open",
            disposition: "close",
            dispatch: "local",
          },
          {
            command: "navigation-panel:scroll",
            context: "item",
            group: "Open",
            disposition: "stay",
            dispatch: "local",
          },
        ],
      },
      { className: "navigation-panel-list", crumb: "Headers" },
    );
    this.selectList = this.selectListHost.getModel();
    this.resume = this.selectListHost.onDidResume(() => {
      if (!this.snapshot) this.selectList.reload();
    });
  }

  toggle() {
    return this.selectListHost.toggle();
  }

  markDirty() {
    this.snapshot = null;
    if (this.selectListHost.isVisible()) {
      this.selectList.reload();
    }
  }

  loadItems(signal) {
    if (this.snapshot) return undefined;
    const targets = [];
    const items = this.getItems((header, text) => {
      const row = new HeaderRow(header, text, targets.length);
      targets.push(header);
      return row;
    });
    const snapshot = { items, targets };
    this.snapshot = snapshot;
    // Closing before the asynchronous source publication must retry on open.
    signal?.addEventListener(
      "abort",
      () => {
        if (this.snapshot === snapshot) this.snapshot = null;
      },
      { once: true },
    );
    // An unsupported grammar is why the list is empty, so it belongs in the
    // empty message rather than the resting info line — which is what a
    // reader sees where the rows would have been.
    return {
      items,
      emptyMessage: this.hasHeaders() ? "No headers found" : "This grammar is not supported",
    };
  }

  renderItem(item, { highlight }) {
    const primary = document.createDocumentFragment();
    primary.appendChild(highlight(this.primaryTextForItem(item)));

    return {
      primary,
      secondary: this.secondaryTextForItem(item),
      className: item.classList,
    };
  }

  secondaryTextForItem(item) {
    if (item.badge != null) {
      return `Page ${item.badge}`;
    } else if (item.filePath) {
      return item.filePath;
    }
    const row = item instanceof HeaderRow ? item.row : item.startPoint?.row;
    if (row != null) return `Line ${row + 1}`;
  }

  primaryTextForItem(item) {
    return item.text.trim();
  }

  targetFor(item) {
    if (!(item instanceof HeaderRow)) return item;
    // Both the ID and the index may be reused by the next document.
    if (this.snapshot?.items[item.index] === item) return this.snapshot.targets[item.index];
  }

  confirmSelection(item) {
    const target = this.targetFor(item);
    if (target) return this.didConfirmSelection(target);
  }

  scrollSelection(item) {
    const target = this.targetFor(item);
    if (target) return this.didScrollSelection(target);
  }

  destroy() {
    this.snapshot = null;
    this.resume.dispose();
    return this.selectListHost.destroy();
  }
}

module.exports = { NavigationList };
