const { ScannerAbstract } = require("./scanner-abstract");

class ScannerTasklist extends ScannerAbstract {
  getRegex() {
    this.trigger = /[#:]/;
    this.useHeaders = lumine.config.get("navigation-panel.tasklist.useHeaders");
    // Keep padding in the capture; the common scanner trims each label.
    return /^(#+) (.+)$|^ *([^▷☐✔✘• \n].*): *$/g;
  }

  parse(object) {
    let match = object.match;
    if (match[1]) {
      return { level: match[1].length, text: match[2], classList: [] };
    } else if (this.useHeaders) {
      return { level: 5, text: match[3], classList: [] };
    }
  }
}

module.exports = { ScannerTasklist };
