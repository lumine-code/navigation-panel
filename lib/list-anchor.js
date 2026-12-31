function headerKey(item) {
  return item.id ?? item.sourceItem ?? item;
}

function blockKey(block) {
  return headerKey(block.closest(".navigation-tree").navigationTreeView.item);
}

// Chromium rounds scroll writes to physical pixels. Snap both endpoints
// independently so removing and reinserting a half-pixel row cancel out.
function offset(port, block) {
  const scale = port.ownerDocument.defaultView.devicePixelRatio;
  const top = block.getBoundingClientRect().top - port.getBoundingClientRect().top - port.clientTop;
  return Math.round(top * scale) / scale;
}

function readListAnchor(tree, moving) {
  const port = tree.refs.navigationScroller;
  const top = port.scrollTop;
  if (!top) return;
  const viewport = tree.headerWindow?.viewport;
  let index, key, item, block;
  if (viewport) {
    const anchor = viewport.geometry.anchor(top - viewport.origin);
    if (!anchor) return;
    index = anchor.index;
    block = viewport.elementAt(index);
    if (!block) return;
    ({ key, item } = viewport.items[index]);
  } else {
    const edge = port.getBoundingClientRect().top + port.clientTop;
    const blocks = tree.getSelectableHeaderBlocks();
    let low = 0,
      high = blocks.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (blocks[mid].getBoundingClientRect().bottom <= edge) low = mid + 1;
      else high = mid;
    }
    index = low;
    block = blocks[index];
    if (!block) return;
    item = block.closest(".navigation-tree").navigationTreeView.item;
    key = headerKey(item);
  }
  // Following the edited item to a new rank could jump thousands of rows.
  // Keep the slot in that case, and the original key for all other edits.
  const moved = moving && moving.includes(item.sourceItem);
  return {
    key: moved ? null : key,
    index,
    offset: offset(port, block),
    scrollTop: moved ? top : undefined,
  };
}

function restoreListAnchor(tree, anchor) {
  const port = tree.refs.navigationScroller;
  const viewport = tree.headerWindow?.viewport;
  let block;
  if (viewport) {
    const index = viewport.positions.get(anchor.key) ?? anchor.index;
    block = viewport.elementAt(index);
    // A previous row can now wrap differently, or a small outline can
    // have crossed the windowing threshold. Measure before the first
    // scroll event so the next resize cannot apply the same shift twice.
    if (block && offset(port, block) === anchor.offset) return;
    block = viewport.reveal(index);
  } else {
    const blocks = tree.getSelectableHeaderBlocks();
    block = blocks.find((item) => blockKey(item) === anchor.key) ?? blocks[anchor.index];
  }
  if (!block) return;
  const delta = offset(port, block) - anchor.offset;
  if (delta) port.scrollTop += delta;
  viewport?.update();
}

module.exports = { headerKey, blockKey, readListAnchor, restoreListAnchor };
