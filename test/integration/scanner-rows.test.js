const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { TextBuffer } = require("lumine");

describe("navigation scanner row traversal", () => {
  for (const [mode, suffix] of [
    ["streaming", ""],
    ["oversized line", "x".repeat(65537)],
    ["multiline", ""],
  ]) {
    it(`observes cancellation between matches in the same row in ${mode} mode`, async () => {
      await lumine.packages.activatePackage(path.resolve(__dirname, "../.."));
      const { ScannerAbstract } = require("../../lib/scanner-abstract");
      const buffer = new TextBuffer();
      try {
        buffer.setText("@one @two\n".repeat(8000) + suffix);
        const scanner = new ScannerAbstract(buffer);
        if (mode === "multiline") scanner.windowRows = 2;
        scanner.regex = /@\w+/g;
        const controller = new AbortController();
        const matched = [];
        const pending = scanner.scan(
          ({ match }) => {
            matched.push(match[0]);
            controller.abort();
          },
          { signal: controller.signal },
        );
        await assert.rejects(pending, { name: "AbortError" });
        assert.deepEqual(matched, ["@one"]);
      } finally {
        buffer.destroy();
      }
    });
  }

  it("keeps the same UTF-16 positions for streamed and individually bounded rows", async () => {
    await lumine.packages.activatePackage(path.resolve(__dirname, "../.."));
    const { ScannerAbstract } = require("../../lib/scanner-abstract");
    class TokenScanner extends ScannerAbstract {
      getRegex() {
        return /^Title$|@\w+/gm;
      }

      parse({ match }) {
        return { text: match[0], level: 1 };
      }
    }

    const buffer = new TextBuffer();
    try {
      const source = "Title\r\n😀 @one @two\r\nignored\u2028Title\nTitle\r\n";
      const scanner = new TokenScanner(buffer);
      for (const suffix of ["", "x".repeat(65537)]) {
        buffer.setText(source + suffix);
        const headers = await scanner.getHeaders();
        assert.equal(headers.outlineStatus.omittedRows, suffix ? 1 : 0);
        assert.deepEqual(
          headers.map(({ text, startPoint, endPoint }) => [
            text,
            startPoint.row,
            startPoint.column,
            endPoint.row,
            endPoint.column,
          ]),
          [
            ["Title", 0, 0, 0, 5],
            ["@one", 1, 3, 1, 7],
            ["@two", 1, 8, 1, 12],
            ["Title", 3, 0, 3, 5],
          ],
        );
      }
    } finally {
      buffer.destroy();
    }
  });
});
