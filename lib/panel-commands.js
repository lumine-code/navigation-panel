const { panelCategories } = require("./categories");

// Keep the command names explicit for the workspace command catalogue.
// Only navigation actions should reveal the scrollbars.
function registerPanelCommands(tree) {
  return lumine.commands.add(".navigation-panel", {
    "navigation-panel:all-categories": {
      description: "Show the headers of every category in the panel.",
      didDispatch: () => tree.categoriesChange(panelCategories, true),
    },
    "navigation-panel:none-categories": {
      description: "Hide the headers of every category from the panel.",
      didDispatch: () => tree.categoriesChange(panelCategories, false),
    },
    "navigation-panel:categories-toggle": {
      description: "Flip every category at once between shown and hidden.",
      didDispatch: () => tree.categoriesChange(panelCategories),
    },
    "navigation-panel:info-toggle": {
      description: "Show or hide the headers marked as information.",
      checked: () => tree.info,
      didDispatch: () => tree.categoriesChange(["info"]),
    },
    "navigation-panel:success-toggle": {
      description: "Show or hide the headers marked as successes.",
      checked: () => tree.success,
      didDispatch: () => tree.categoriesChange(["success"]),
    },
    "navigation-panel:warning-toggle": {
      description: "Show or hide the headers marked as warnings.",
      checked: () => tree.warning,
      didDispatch: () => tree.categoriesChange(["warning"]),
    },
    "navigation-panel:error-toggle": {
      description: "Show or hide the headers marked as errors.",
      checked: () => tree.error,
      didDispatch: () => tree.categoriesChange(["error"]),
    },
    "navigation-panel:standard-toggle": {
      description: "Show or hide the headers carrying no category at all.",
      checked: () => tree.standard,
      didDispatch: () => tree.categoriesChange(["standard"]),
    },
    "navigation-panel:collapse-mode": {
      description: "Keep every section in the panel collapsed.",
      type: "radio",
      checked: () => tree.visibility === 0,
      didDispatch: () => {
        tree.visibility = tree.collapseWork = 0;
        tree.queueView();
      },
    },
    "navigation-panel:expand-mode": {
      description: "Keep every section in the panel expanded.",
      type: "radio",
      checked: () => tree.visibility === 1,
      didDispatch: () => {
        tree.visibility = tree.collapseWork = 1;
        tree.queueView();
      },
    },
    "navigation-panel:auto-collapse": {
      description: "Collapse the sections the cursor is not in.",
      type: "radio",
      checked: () => tree.visibility === 2,
      didDispatch: () => {
        tree.visibility = 2;
        tree.queueView();
      },
    },
    "navigation-panel:focus-current": {
      description: "Expand only the section the cursor is in.",
      didDispatch: () => {
        tree.collapseWork = 2;
        tree.queueView();
      },
    },
    "navigation-panel:text-wrap-toggle": {
      description: "Wrap a long header in the panel rather than clipping it.",
      checked: () => tree.textWrap,
      didDispatch: () => {
        tree.textWrap = !tree.textWrap;
        tree.queueView();
      },
    },
    "navigation-panel:search-bar-toggle": {
      description: "Show or hide the panel's search field.",
      didDispatch: () => {
        tree.searchBar = !tree.searchBar;
        tree.queueView();
      },
    },
    "navigation-panel:category-bar-toggle": {
      description: "Show or hide the panel's row of category filters.",
      didDispatch: () => {
        tree.categoryBar = !tree.categoryBar;
        tree.queueView();
      },
    },
    "navigation-panel:search": {
      description: "Put the cursor in the panel's search field.",
      didDispatch: () => tree.focusSearch(),
    },
    "navigation-panel:copy-header-text": {
      description: "Copy the text of the header under the pointer.",
      didDispatch: (event) => tree.copyHeaderText(event.target),
    },
    ...lumine.scrollbars.navigationCommands(() => tree.refs.navigationScroller, {
      "navigation-panel:clear": {
        description: "Empty the search field and scroll back to the selection.",
        didDispatch: () => tree.clearQuery({ scrollToSelection: true }),
      },
      "navigation-panel:select-previous-header": {
        description: "Move the panel's selection to the header above.",
        didDispatch: () => tree.selectAdjacentHeader(-1),
      },
      "navigation-panel:select-next-header": {
        description: "Move the panel's selection to the header below.",
        didDispatch: () => tree.selectAdjacentHeader(1),
      },
      "navigation-panel:open-selected-header": {
        description: "Scroll the editor to the selected header.",
        didDispatch: () => tree.openSelectedHeader({ clearSearch: false }),
      },
      "navigation-panel:open-selected-header-clear-search": {
        description: "Scroll to the selected header and empty the search field.",
        didDispatch: () => tree.openSelectedHeader({ clearSearch: true }),
      },
      "navigation-panel:open-selected-header-add-cursor": {
        description: "Add a cursor at the selected header, keeping the others.",
        didDispatch: () => tree.openSelectedHeader({ addCursor: true }),
      },
      "navigation-panel:collapse-selected-header": {
        description: "Collapse the selected section in the panel.",
        didDispatch: () => tree.setSelectedHeaderCollapsed(true),
      },
      "navigation-panel:expand-selected-header": {
        description: "Expand the selected section in the panel.",
        didDispatch: () => tree.setSelectedHeaderCollapsed(false),
      },
    }),
    "navigation-panel:toggle-selected-prog": {
      description: "Switch the selected SOFiSTiK program between +PROG and -PROG.",
      didDispatch: () => tree.toggleSelectedProg(),
    },
    "navigation-panel:toggle-search-focus": {
      description: "Move focus between the search field and the header tree.",
      didDispatch: () => tree.toggleSearchFocus(),
    },
  });
}

module.exports = { registerPanelCommands };
