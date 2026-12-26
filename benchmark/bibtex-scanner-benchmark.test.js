const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
// Run manually from this repository with:
//   lumine --test benchmark/bibtex-scanner-benchmark.test.js

const path = require("path");
const { TextBuffer } = require("lumine");
const { ScannerAbstract } = require("../lib/scanner-abstract");
const { ScannerBibtex } = require("../lib/scanner-bibtex");

const HEADING_LIMIT = 5000;
const SAMPLE_COUNT = 30;
const WARMUP_COUNT = 5;
const BATCH_SIZES = new Map([
  [10, 100],
  [1000, 5],
  [HEADING_LIMIT, 1],
  [10000, 1],
]);

class RegexBaselineScanner extends ScannerAbstract {
  getRegex() {
    return /([^%\n]*)%(\$+)([*+\-!_]?)%(.*)|^[ ]*@(\w*)[ ]*{[ ]*([^,]*)/gim;
  }

  parse({ match }) {
    let level, text;
    const classList = [];
    if (match[2]) {
      level = match[2].length;
      text = `${match[1].trim()} ${match[4].trim()}`.trim();
    } else {
      level = 4;
      text = `${match[5].trim()}: ${match[6].trim()}`;
    }
    if (match[3] === "*") {
      classList.push("info");
    } else if (match[3] === "+") {
      classList.push("success");
    } else if (match[3] === "-") {
      classList.push("warning");
    } else if (match[3] === "!") {
      classList.push("error");
    } else if (match[3] === "_") {
      classList.push("separator");
    }
    return { level, text, classList };
  }
}

function sourceWithEntries(count) {
  const types = ["article", "book", "inproceedings", "misc"];
  const entries = new Array(count);
  for (let index = 0; index < count; index++) {
    const type = types[index % types.length];
    entries[index] =
      `@${type}{entry-${index},\n  title = {A {nested} title ${index}},\n  note = "quoted value ${index}"\n}`;
  }
  return entries.join("\n\n");
}

function sourceWithBrokenComments(count) {
  const comments = Array.from({ length: count }, (_, index) => `@comment{broken-${index}`);
  comments.push('@book{recovered, title = "Recovered"}');
  return comments.join("\n");
}

function percentile(samples, fraction) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
}

function summarize(samples) {
  return {
    medianMs: Number(percentile(samples, 0.5).toFixed(3)),
    p95Ms: Number(percentile(samples, 0.95).toFixed(3)),
  };
}

async function measureInterleaved(runs, batchSize) {
  const measurements = Object.fromEntries(
    Object.keys(runs).map((name) => [name, { samples: [], checksum: 0 }]),
  );
  const names = Object.keys(runs);

  for (let sample = -WARMUP_COUNT; sample < SAMPLE_COUNT; sample++) {
    for (let offset = 0; offset < names.length; offset++) {
      const name = names[(sample + WARMUP_COUNT + offset) % names.length];
      const measurement = measurements[name];
      const started = performance.now();
      for (let batch = 0; batch < batchSize; batch++) {
        measurement.checksum += await runs[name]();
      }
      if (sample >= 0) {
        measurement.samples.push((performance.now() - started) / batchSize);
      }
    }
  }

  return Object.fromEntries(
    Object.entries(measurements).map(([name, measurement]) => [
      name,
      { ...summarize(measurement.samples), checksum: measurement.checksum },
    ]),
  );
}

function countCitationDefinitions(groups) {
  let count = 0;
  for (const { captures } of groups) {
    for (const capture of captures) {
      if (capture.name === "definition.constant") count++;
    }
  }
  return count;
}

function ratio(dividend, divisor) {
  return Number((dividend / divisor).toFixed(2));
}

describe("BibTeX scanner benchmark", () => {
  it(
    "compares the lexer with a regex baseline and a warm tags query",
    { timeout: 180000 },
    async () => {
      await lumine.packages.activatePackage(path.join(__dirname, "./", ".."));
      const grammarPackageRoot =
        lumine.packages.resolvePackagePath("language-bibtex") ??
        path.join(__dirname, "./", "..", "..", "language-bibtex");
      const grammarPackage = await lumine.packages.activatePackage(grammarPackageRoot);
      await grammarPackage.resourceLoadPromise;
      const editor = await lumine.workspace.open();
      const malformedBuffer = new TextBuffer();
      const rows = [];
      try {
        editor.setGrammar(lumine.grammars.grammarForScopeName("text.bibtex"));
        const buffer = editor.getBuffer();
        const regexScanner = new RegexBaselineScanner(buffer);
        const lexerScanner = new ScannerBibtex(buffer);
        const malformedScanner = new ScannerBibtex(malformedBuffer);
        for (const [entryCount, batchSize] of BATCH_SIZES) {
          editor.setText(sourceWithEntries(entryCount));
          malformedBuffer.setText(sourceWithBrokenComments(entryCount));
          await editor.whenGrammarSettled();

          const countRegexMatches = async (throughHook) => {
            let count = 0;
            const callback = () => {
              count += 1;
            };
            if (throughHook) {
              await regexScanner.scan(callback);
            } else {
              await editor.scan(regexScanner.regex, {}, callback);
            }
            return count;
          };
          const { regex, lexer, directScan, hookedScan, malformed, tags } =
            await measureInterleaved(
              {
                regex: async () => (await regexScanner.getHeaders()).length,
                lexer: async () => (await lexerScanner.getHeaders()).length,
                directScan: () => countRegexMatches(false),
                hookedScan: () => countRegexMatches(true),
                malformed: async () => (await malformedScanner.getHeaders()).length,
                // Parsing and query compilation are warm. Skip conversion to outline headers.
                tags: async () =>
                  countCitationDefinitions(await editor.getGrammarQueryCaptureGroups("tagsQuery")),
              },
              batchSize,
            );

          const iterations = (SAMPLE_COUNT + WARMUP_COUNT) * batchSize;
          const expectedChecksum = entryCount * iterations;
          const expectedHeaders = Math.min(entryCount, HEADING_LIMIT) * iterations;
          assert.equal(regex.checksum, expectedHeaders);
          assert.equal(lexer.checksum, expectedHeaders);
          assert.equal(directScan.checksum, expectedChecksum);
          assert.equal(hookedScan.checksum, expectedChecksum);
          assert.ok(malformed.checksum === 0);
          assert.equal(tags.checksum, expectedChecksum);

          rows.push({
            entries: entryCount,
            kib: Number((buffer.getLength() / 1024).toFixed(1)),
            regexMedianMs: regex.medianMs,
            regexP95Ms: regex.p95Ms,
            lexerMedianMs: lexer.medianMs,
            lexerP95Ms: lexer.p95Ms,
            warmTagsMedianMs: tags.medianMs,
            warmTagsP95Ms: tags.p95Ms,
            malformedMedianMs: malformed.medianMs,
            malformedP95Ms: malformed.p95Ms,
            lexerVsRegex: ratio(lexer.medianMs, regex.medianMs),
            // Compare tags and lexer throughput only when both report every entry.
            tagsVsLexer: entryCount <= HEADING_LIMIT ? ratio(tags.medianMs, lexer.medianMs) : null,
            hookVsDirect: ratio(hookedScan.medianMs, directScan.medianMs),
          });
        }
      } finally {
        malformedBuffer.destroy();
        editor.destroy();
      }

      const largest = rows[rows.length - 1];
      const largestComplete = rows.find((row) => row.entries === HEADING_LIMIT);
      const gates = {
        lexerNoSlowerThanRegex:
          largest.lexerMedianMs <= largest.regexMedianMs &&
          largest.lexerP95Ms <= largest.regexP95Ms,
        hookOverheadAtMost5Percent: largest.hookVsDirect <= 1.05,
        lexerP95Below16Ms: largest.lexerP95Ms < 16,
        malformedRecoveryP95Below16Ms: largest.malformedP95Ms < 16,
        lexerAtLeast4xFasterThanWarmTags: largestComplete.tagsVsLexer >= 4,
      };
      console.log("[navigation-panel BibTeX benchmark]", JSON.stringify(rows, null, 2));
      console.log("[navigation-panel BibTeX gates]", JSON.stringify(gates));
      assert.deepEqual(gates, {
        lexerNoSlowerThanRegex: true,
        hookOverheadAtMost5Percent: true,
        lexerP95Below16Ms: true,
        malformedRecoveryP95Below16Ms: true,
        lexerAtLeast4xFasterThanWarmTags: true,
      });
    },
  );
});
