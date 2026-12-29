const { ScannerAbstract } = require("./scanner-abstract");

class ScannerAsciiDoc extends ScannerAbstract {
  getRegex() {
    this.trigger = /[=#]/;
    // The title is trimmed by the common scanner. Only the final separator
    // before a closing delimiter needs to participate in the match.
    return /^(=+|#+)[ \t](?=.+$)[ \t]*(.+?)(?:[ \t]\1)?$/gm;
  }

  parse(object) {
    let match = object.match;
    return { level: match[1].length, text: match[2], classList: [] };
  }
}

module.exports = { ScannerAsciiDoc };
