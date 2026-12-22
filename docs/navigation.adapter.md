# navigation.adapter

Supplies the navigation panel's outline for a pane item, including grammar-specific text editors, PDF bookmarks, notebook cells and images in a folder.

|             |                                                                       |
| ----------- | --------------------------------------------------------------------- |
| Version     | `1.0.0`                                                               |
| Provided by | `provideNavigationAdapter()` returning one adapter                    |
| Consumed by | `consumeNavigationAdapter(adapter)` returning a `Disposable`          |
| Owner       | [`navigation-panel`](https://github.com/lumine-code/navigation-panel) |

The panel normally builds headers by scanning a buffer. An adapter takes that job over for items it claims, so the same panel, the same list, and the same click-to-jump behavior work for something that has no text.

## Registration

In your `package.json`:

```json
{
  "providedServices": {
    "navigation.adapter": {
      "versions": { "1.0.0": "provideNavigationAdapter" }
    }
  }
}
```

## Contract

```ts
type NavigationAdapter = {
  handlesItem(item: object): boolean;
  observeHeaders(
    item: object,
    callback: (
      headers: Header[] | null,
      options?: {
        loading?: boolean;
        instant?: boolean;
        synchronous?: boolean;
        scrollDirection?: number;
        scrollBoundary?: "start" | null;
        stateChanges?: Array<{
          path: number[];
          currentCount?: number;
          stackCount?: number;
          visibility?: number;
        }>;
      },
    ) => void,
  ): Disposable;
  navigateTo(
    item: object,
    header: Header,
    options?: { focus?: boolean; addCursor?: boolean },
  ): unknown;
};

type Header = {
  id?: string;
  text: string;
  level: number;
  children: Header[];
  classList?: string[];
  currentCount?: number;
  stackCount?: number;
  filePath?: string;
  startPoint?: { row: number; column: number };
  endPoint?: { row: number; column: number };
  visibility?: number;
};
```

| Member                              | Description                                                                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `handlesItem(item)`                 | Whether this adapter owns the pane item. Asked on every active-item change.                                                                       |
| `observeHeaders(item, callback)`    | Start reporting headers for that item. Call the callback with the current list, and again whenever it changes.                                    |
| `navigateTo(item, header, options)` | Reveal the selected header in the pane item; `focus: false` keeps the panel focused and `addCursor: true` requests another cursor when supported. |

A header needs `text`, `level`, and `children` (use `[]` for a leaf). Nesting comes from `children`, rather than `level`. An optional `id` identifies the same logical entry across updates and must be unique across the entire tree, including descendants. The panel uses it for tree rendering, flattened search results, and modal-list selection. When omitted, the panel generates a unique ID from the entry's location or label and its occurrence in tree order; provide an explicit ID when entries can move or share a location.

`currentCount` marks the current entry; `stackCount` marks its active ancestors as well, so the panel can expand the current branch. The adapter supplies both. Global next/previous navigation moves relative to the current entry, falling back to the deepest active ancestor when none is current, and wraps at either end.

`startPoint` and `endPoint` are optional real positions in the pane item's own document. Omit them when an entry has no document position; the panel does not invent one. Multiple entries can share a position. `filePath` is display metadata; navigation is delegated to `navigateTo`, which receives the augmented header and its original metadata.

## Minimal example

```js
const { Disposable } = require("lumine");

module.exports = {
  provideNavigationAdapter() {
    return {
      handlesItem: (item) => item instanceof MyViewer,
      observeHeaders: (item, callback) => {
        const refresh = () => {
          const entries = item.getEntries();
          callback(
            entries.map((entry, index) => ({
              id: entry.path,
              text: entry.title,
              level: 1,
              children: [],
              classList: [],
              filePath: entry.path,
              currentCount: item.currentIndex === index ? 1 : 0,
              stackCount: item.currentIndex === index ? 1 : 0,
            })),
            { instant: true },
          );
        };
        refresh();
        return item.onDidChange(refresh);
      },
      navigateTo: (item, header, options) => item.revealEntry(header.filePath, options),
    };
  },
};
```

## Behavior

`observeHeaders` is a **push**: call the callback once immediately with the current list, then again on every change. The panel does not poll.

The panel positions a newly observed outline immediately. Subsequent tracking updates animate by default. Pass `{ instant: true }` for an intentional immediate reveal after initialization; it controls scrolling rather than whether the headers were computed synchronously.

When a document changes its layout in a single operation, pass `{ synchronous: true, instant: true }` with the complete header snapshot to update the outline and reveal the current entry in the same turn. Leave `synchronous` unset for frequent updates so the panel can combine them.

An adapter that loads an outline in stages sends `{ loading: true }` with its first callback, including an empty placeholder, and `{ loading: false }` with the completed snapshot. While loading, omitted `loading` fields retain the previous value. The panel keeps all initial positioning immediate through the partial snapshots, current-entry updates and final DOM update, then enables smooth tracking. A later `loading: true` starts a new initialization, for example after replacing the document in an existing pane item. Adapters with a complete first snapshot can omit `loading` entirely.

The final callback may use `stateChanges: []` when only the loading state changed. Initialization still waits for pending outline rendering and automatic expansion. Switching items or retiring a provider cancels the previous observation's initialization; its late results cannot move the new outline.

When only current, ancestor or visible state changes, reuse the current header tree and pass `stateChanges`. Each change names an entry by its zero-based `path` through the nested arrays and supplies the changed state fields. The panel updates those rows and their ancestors without rebuilding the outline or its search results. Publish a full tree when its hierarchy or other metadata changes. A numeric `scrollDirection` can carry the source viewport's scroll delta so tracking follows its leading or trailing visible heading. The panel honors reduced-motion preferences and cancels its animation when the user scrolls or presses the pointer in the panel.

Set `scrollBoundary: "start"` when the source viewport lies entirely before the first outline header. This scrolls the panel to exactly `0`, taking precedence over visible and current entries; the current entry can still follow a cursor elsewhere in the document. Send `scrollBoundary: null` to resume normal heading tracking when the viewport reaches the first header. The boundary follows the same initialization, `instant` and reduced-motion rules as heading tracking.

A full header snapshot defaults `scrollBoundary` to `null` when omitted. An incremental `stateChanges` publication preserves the previous boundary when omitted and clears it only with an explicit `null`. Pass `null` for the headers argument with incremental changes. An empty `stateChanges: []` still updates scroll metadata and follows the viewport without rebuilding any rows, so an adapter can report boundary or direction changes even when no header state changed. Switching pane items or providers resets the boundary.

An adapter that is registered while its item is already active is **subscribed immediately**, so a package activating late still populates the panel without the user switching tabs.

The panel keeps the existing tree when a pane split produces a new item sharing the same buffer, so a split does not flash an empty outline. An adapter for a non-buffer item does not benefit from that and should return its headers promptly.

Adapters are consulted in registration order. The first whose `handlesItem` returns `true` wins. A change of grammar on the active text editor repeats this selection, falling back to the built-in scanner when no adapter matches. Include exact buffer positions on text editor entries so the panel can display markers and fold sections.

## Teardown

Return a `Disposable` from `observeHeaders` that stops your own watching — it is disposed when the item is deactivated or the panel moves on. `consumeNavigationAdapter` separately returns a `Disposable` that unregisters the adapter entirely.

Withdrawing the active adapter also stops its current header observer and refreshes the outline from another matching adapter or the built-in editor scanner. If the current item has no remaining adapter, its previous outline is cleared.

## Versioning

`1.0.0` provided, `^1.0.0` consumed. A change that breaks this shape gets a new service name rather than a new major version, and both sides move in the same release.
