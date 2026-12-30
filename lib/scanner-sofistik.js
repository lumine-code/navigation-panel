const { ScannerAbstract, boundedLine } = require("./scanner-abstract");

class ScannerSofistik extends ScannerAbstract {
  getRegex() {
    this.trigger = /[!#pP$]/;
    // HEAD is read by the preceding program even if this line has no marker.
    this.editTrigger = /[!#p$]|^ *head +/i;
    this.inBlock = lumine.config.get("navigation-panel.sofistik.showInBlock");
    return /^ *(#define [^\n=]+$|#enddef)|^!([+-\\#\\$])!(?:chapter|kapitel) (.*)|(^(?! *\$)[^!\n]*)!(\$+)!(.*)|^ *([+-])?prog +([^\n]*)|^ *!.! +(.*)|^\$ graphics +(\d+) +\| +picture +(\d+) +\| +layer +(\d+) +: *(.*)/gim;
  }

  beforeScan() {
    this.defineCount = 0;
  }

  *omittedRow(source, start, end) {
    if (this.inBlock) return;
    let offset = start;
    for (const chunk of source.subtext(start, end).chunks()) {
      yield;
      const first = chunk.search(/[^ ]/);
      if (first >= 0) {
        offset += first;
        break;
      }
      offset += chunk.length;
    }
    const prefix = source.slice(offset, Math.min(end, offset + 8)).toLowerCase();
    if (prefix.startsWith("#enddef")) this.defineCount--;
    else if (prefix === "#define " && offset + 8 < end) {
      for (const chunk of source.subtext(offset + 8, end).chunks()) {
        yield;
        if (chunk.includes("=")) return;
      }
      this.defineCount++;
    }
  }

  parse({ match, range, source }) {
    let level, text, sofistik, test;
    if (!this.inBlock) {
      if (match[1]) {
        if (match[1].charAt(1).toLowerCase() === "d") {
          this.defineCount++;
        } else {
          this.defineCount--;
        }
        return;
      }
    } else if (match[1]) {
      return;
    }
    if (this.defineCount > 0) {
      return;
    } else if (match[5]) {
      level = match[5].length;
      text = `${match[4].trim()} ${match[6].trim()}`.trim();
    } else if (match[3]) {
      level = 4;
      text = match[3].trim();
      if ((test = text.match(/^(?:-+|=+|\*+) (.+?) (?:-+|=+|\*+)$/))) {
        text = test[1];
      }
      sofistik = { kind: "chapter", sign: match[2], column: 1 };
    } else if (match[8]) {
      level = 5;
      sofistik = { kind: "program", sign: match[7] ?? "", column: match[0].search(/[^ ]/) };
      text = match[8].replace(/urs:.+/i, "").trim();

      const next = boundedLine(source, range.end.row + 1);
      const head = next?.match(/^ *head +(.+)/i);
      if (head) text = `${text}: ${head[1]}`.trim();
    } else if (match[9]) {
      level = 6;
      text = match[9].trim();
      if ((test = text.match(/^(?:-+|=+|\*+) (.+?) (?:-+|=+|\*+)$/))) {
        text = test[1];
      }
    } else if (match[10]) {
      level = 7;
      text = `${match[10]}-${match[11]}-${match[12]}: ${match[13] ?? ""}`.trim();
    } else {
      return;
    }
    return { level, text, classList: [], sofistik };
  }
}

module.exports = { ScannerSofistik };
