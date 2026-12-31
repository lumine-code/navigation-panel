# Updating the navigation panel

The active outline is available to commands and [header consumers](navigation.headers.md) even when the dock is closed. Opening the panel creates the view and its search editor. Keep document tracking independent of that view.

## Who owns each update?

| Responsibility                                      | Module                                 | Lifetime                                                            |
| --------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------- |
| Source text, scan, and shared marker positions      | `buffer-outline.js`, `outline-edit.js` | One per buffer, shared across splits                                |
| Cursor ancestry and visible sections                | `editor-adapter.js`                    | Active editor observation                                           |
| Public header identities and navigation targets     | `adapter-manager.js`, `main.js`        | Active source, including [external adapters](navigation.adapter.md) |
| Row lookup, path updates and traversal              | `header-tree.js`                       | Stateless operations on the supplied tree                           |
| Matching, ranking and highlights                    | `header-search.js`                     | Indexed headings and the committed query                            |
| Dock visibility, selection and pending view changes | `navi-tree.js`                         | Mounted panel                                                       |
| Branch expansion and row rendering                  | `navi-item.js`, `header-window.js`     | Nested or windowed list                                             |
| First visible row and its offset                    | `list-anchor.js`                       | One synchronous edit                                                |
| Panel commands and their scrollbar behavior         | `panel-commands.js`                    | Panel registration                                                  |

## Choosing an update

- **Cursor or viewport movement** changes counts and visibility by path. Update ancestors before children because expanding a branch can mount its descendants. A viewport-only change leaves cursor counts alone.
- **Title or position edits** keep the hierarchy. Refresh the mounted captions and line numbers. The search index decides whether a replacement would temporarily drop a match and reuses the score if the same text and query reach publication.
- **Structural edits** can change parents, order and cursor ancestry. Preserve the IDs of surviving headings, even when inserting an identical title at the old row. A level change alone keeps the order of a flat search result.
- **Uncertain edits** wait for the buffer to settle. During typing, an unsuccessful local parse must never start a full scan. An explicit source change, cancellation or later edit can retire a queued write.

## Keeping the first paint stable

`NavigationTree.patchRows` handles both list layouts. Capture the first visible key and offset before changing the DOM and restore them in the same write. If the edited result itself moves to another rank, keep the visible slot. Snap the two measured offsets to physical pixels separately to avoid accumulating rounding errors on repeated edits.

Keep a pending search's previous paint inert. A hidden dock defers projection until it returns. A click cancels an earlier automatic scroll before navigating. Check the first layout and the next frames, including a scroll event before resize delivery.

The focused regression suites are `live-outline`, `filtered-title`, `filter-selection`, `structural-navigation`, `dock-scroll` and `header-scroll` under `test/integration`. The tree operations have standalone tests in `test/unit/header-tree.test.js`.
