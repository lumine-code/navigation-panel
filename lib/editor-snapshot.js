const SCANNERS = {
  "source.asciidoc": "./scanner-asciidoc",
  "text.bibtex": "./scanner-bibtex",
  "source.c": "./scanner-clike",
  "source.cs": "./scanner-clike",
  "source.cpp": "./scanner-clike",
  "source.js": "./scanner-javascript",
  "source.js.jsx": "./scanner-javascript",
  "source.ts": "./scanner-javascript",
  "source.tsx": "./scanner-javascript",
  "text.tex.latex": "./scanner-latex",
  "text.tex.latex.beamer": "./scanner-latex",
  "text.tex.latex.knitr": "./scanner-latex",
  "text.knitr": "./scanner-latex",
  "source.gfm": "./scanner-markdown",
  "text.md": "./scanner-markdown",
  "source.weave.md": "./scanner-markdown",
  "source.python": "./scanner-python",
  "source.python.ipy": "./scanner-python",
  "source.cython": "./scanner-python",
  "text.restructuredtext": "./scanner-rest",
  "source.sofistik": "./scanner-sofistik",
  "text.tasklist": "./scanner-tasklist",
  "source.sinumerik": "./scanner-sinumerik",
  "source.typst": "./scanner-typst",
};

function captureEditorSnapshot(editor) {
  const grammar = editor.getGrammar();
  const scopeName = grammar.scopeName;
  const scannerName = SCANNERS[scopeName]?.replace("./scanner-", "");
  const settings = {
    scopeName,
    maxDepth: Math.min(64, lumine.config.get("navigation-panel.editor.maxHeadingDepth")),
    scanner: scannerName,
    enabled:
      !!scannerName && lumine.config.get(`navigation-panel.scanners.${scannerName}`) !== false,
    latex:
      scannerName === "latex" ? lumine.config.get("navigation-panel.latex.commands") : undefined,
    sofistik:
      scannerName === "sofistik"
        ? lumine.config.get("navigation-panel.sofistik.showInBlock")
        : undefined,
    tasklist:
      scannerName === "tasklist"
        ? lumine.config.get("navigation-panel.tasklist.useHeaders")
        : undefined,
  };
  return {
    buffer: editor.getBuffer(),
    revision: editor.getBuffer().getTextRevision(),
    grammar,
    scannerName,
    scannerPath: settings.enabled ? SCANNERS[scopeName] : null,
    config: JSON.stringify(settings),
  };
}

function sameEditorSnapshot(first, second) {
  return Boolean(
    first &&
    second &&
    first.buffer === second.buffer &&
    first.revision === second.revision &&
    first.grammar === second.grammar &&
    first.config === second.config,
  );
}

function createScanner({ buffer, scannerPath }) {
  if (!scannerPath) return null;
  const Scanner = Object.values(require(scannerPath))[0];
  return new Scanner(buffer);
}

// A buffer snapshot is independent of every view. Only the active editor
// needs cursor state, editor-bound actions and mutable presentation nodes.
function presentHeaders(headers, editor) {
  let icons, source;
  const present = (items) =>
    items.map((item) => {
      const header = {
        ...item,
        editor,
        startPoint: item.startPoint && { ...item.startPoint },
        endPoint: item.endPoint && { ...item.endPoint },
        classList: item.classList?.slice(),
        children: present(item.children),
        currentCount: 0,
        stackCount: 0,
        visibility: 0,
      };
      if (item.sofistik) {
        icons ??= lumine.config.get("navigation-panel.sofistik.icons");
        source ??= editor.getBuffer().getTextSnapshot();
        header.sofistik = { ...item.sofistik };
        require("./sofistik-actions").bindSofistikActions(header, editor, icons, source);
      }
      return header;
    });
  const result = present(headers);
  if (headers.outlineStatus)
    Object.defineProperty(result, "outlineStatus", { value: { ...headers.outlineStatus } });
  return result;
}

module.exports = { captureEditorSnapshot, sameEditorSnapshot, createScanner, presentHeaders };
