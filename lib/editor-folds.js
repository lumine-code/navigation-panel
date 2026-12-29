function foldSectionByRows(editor, startRow, endRow) {
  if (endRow <= startRow) {
    return;
  }
  editor.setSelectedBufferRange([
    [startRow, 1e10],
    [endRow, 1e10],
  ]);
  editor.foldSelectedLines();
}

function foldSectionAt(editor, headers, foldRevel) {
  if (!canFold(editor) || !headers) {
    return;
  }
  const curPos = editor.getCursorBufferPosition();
  let header1 = null;
  let header2 = null;
  const { flatHeaders, lastRow } = getSections(editor, headers);
  if (curPos.row > lastRow) return;
  for (let i = flatHeaders.length - 1; i >= 0; i--) {
    if (flatHeaders[i].startPoint.row > curPos.row) continue;
    if (foldRevel && flatHeaders[i].revel < foldRevel) break;
    if (!foldRevel || flatHeaders[i].revel === foldRevel) {
      header1 = flatHeaders[i];
      for (let j = i + 1; j < flatHeaders.length; j++) {
        if (
          flatHeaders[j].startPoint.row > header1.startPoint.row &&
          flatHeaders[j].revel <= header1.revel
        ) {
          header2 = flatHeaders[j];
          break;
        }
      }
      break;
    }
  }
  if (!header1) {
    return;
  }
  const startRow = header1.startPoint.row;
  const endRow = header2 ? header2.startPoint.row - 1 : lastRow;
  foldSectionByRows(editor, startRow, endRow);
}

function unfold(editor, headers) {
  if (!canFold(editor) || !headers || typeof editor.unfoldBufferRow !== "function") {
    return;
  }
  const currentRow = editor.getCursorBufferPosition().row;
  editor.unfoldBufferRow(currentRow);
  editor.scrollToCursorPosition({ mode: "nearest" });
}

function toggleSection(editor, headers) {
  if (!canFold(editor) || !headers || typeof editor.isFoldedAtBufferRow !== "function") {
    return;
  }
  const currentRow = editor.getCursorBufferPosition().row;
  if (editor.isFoldedAtBufferRow(currentRow)) {
    unfold(editor, headers);
  } else {
    foldSectionAt(editor, headers);
  }
}

function unfoldAll(editor, headers) {
  if (!canFold(editor) || !headers || typeof editor.unfoldBufferRow !== "function") {
    return;
  }
  if (typeof editor.unfoldAll === "function") {
    editor.unfoldAll();
    return;
  }
  const lastRow = editor.getLastBufferRow();
  for (let row = 0; row < lastRow; row++) {
    editor.unfoldBufferRow(row);
  }
  editor.scrollToCursorPosition({ mode: "nearest" });
}

function foldAsTable(editor, headers, naviClass = null) {
  if (!canFold(editor) || !headers) {
    return;
  }
  const { flatHeaders, lastRow } = getSections(editor, headers);
  if (!flatHeaders.length) return;
  const ranges = [];
  const first = flatHeaders[0].startPoint.row;
  const buffer = editor.getBuffer?.();
  if (!naviClass && (first > 1 || (first === 1 && buffer?.lineLengthForRow(0) !== 0))) {
    ranges.push([
      [0, 0],
      [first - 1, Infinity],
    ]);
  }
  for (let i = 0; i < flatHeaders.length;) {
    const start = flatHeaders[i].startPoint.row;
    let matches = !naviClass;
    // Several entries from an adapter can describe the same line.
    while (flatHeaders[i]?.startPoint.row === start) {
      matches ||= flatHeaders[i].classList?.includes(naviClass);
      i++;
    }
    const end = i < flatHeaders.length ? flatHeaders[i].startPoint.row - 1 : lastRow;
    if (matches && start < end)
      ranges.push([
        [start, Infinity],
        [end, Infinity],
      ]);
  }

  const revision = buffer?.getTextRevision?.();
  // Unfold also cancels pending syntax folds. Apply the whole table in one
  // projection, without publishing a temporary selection for every section.
  unfoldAll(editor, headers);
  const isCurrent = () => !editor.isDestroyed?.() && buffer?.getTextRevision?.() === revision;
  if (!isCurrent()) return;
  if (buffer && editor.displayLayer?.replaceFoldRanges) {
    editor.displayLayer.replaceFoldRanges(ranges, isCurrent);
    return;
  }
  const curPos = editor.getCursorBufferPosition();
  for (const range of ranges) {
    editor.setSelectedBufferRange(range);
    editor.foldSelectedLines();
  }
  editor.setCursorBufferPosition(curPos);
}

function getSections(editor, headers) {
  const flatHeaders = [];
  let lastRow = editor.getLastBufferRow();
  function collect(items) {
    for (const item of items) {
      const row = item.startPoint?.row;
      if (Number.isInteger(row) && row >= 0 && row <= lastRow) flatHeaders.push(item);
      if (item.children?.length) collect(item.children);
    }
  }
  collect(headers);
  flatHeaders.sort((a, b) => a.startPoint.row - b.startPoint.row);
  if (headers.outlineStatus?.headingLimit)
    lastRow = Math.min(lastRow, flatHeaders.at(-1)?.lastRow ?? lastRow);
  return { flatHeaders, lastRow };
}

function canFold(editor) {
  return (
    editor &&
    typeof editor.getCursorBufferPosition === "function" &&
    typeof editor.setSelectedBufferRange === "function" &&
    typeof editor.foldSelectedLines === "function"
  );
}

module.exports = {
  foldSectionAt,
  foldAsTable,
  toggleSection,
  unfold,
  unfoldAll,
};
