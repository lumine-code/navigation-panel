const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const scannerModule = require("../../lib/scanner-latex");
const { ScannerLatex } = scannerModule;
const normalizeLatexText = (text) => ScannerLatex.normalizeText(text);

describe("LaTeX heading text", () => {
  it("exports the scanner constructor as the adapter entry point", () => {
    assert.deepEqual(Object.values(scannerModule), [ScannerLatex]);
  });

  it("renders common commands as compact Unicode", () => {
    assert.equal(
      normalizeLatexText(
        String.raw`Stan graniczny naprężeń normalnych z -0.05 \cdot {{\tau}}_{max}`,
      ),
      "Stan graniczny naprężeń normalnych z -0.05 ⋅ τ_max",
    );
  });

  it("converts every occurrence and respects command boundaries", () => {
    assert.equal(
      normalizeLatexText(String.raw`$\alpha + \alpha \leq \beta \Rightarrow \infty$ \alphabet`),
      String.raw`α + α ≤ β ⇒ ∞ \alphabet`,
    );
  });

  it("supports Greek variants and common mathematical symbols", () => {
    assert.equal(
      normalizeLatexText(
        String.raw`\epsilon \varepsilon \vartheta \varkappa \varpi \varrho \varsigma \phi \varphi \nabla \prod \approx \pm \parallel \perp \iint \sqrt \partial \oplus`,
      ),
      "ϵ ε ϑ ϰ ϖ ϱ ς ϕ φ ∇ ∏ ≈ ± ∥ ⟂ ∬ √ ∂ ⊕",
    );
  });

  it("keeps braces required by an unknown formatting command", () => {
    assert.equal(
      normalizeLatexText(String.raw`\mathbf{{\tau}} + {{\sigma}}_{max value}`),
      String.raw`\mathbf{τ} + σ_{max value}`,
    );
  });

  it("normalizes deeply nested symbols without dropping protected groups", () => {
    const nested = "{".repeat(16000) + "\\alpha" + "}".repeat(16000);
    assert.equal(normalizeLatexText(nested), "α");
    assert.equal(normalizeLatexText("\\mathbf" + nested), "\\mathbf{α}");
    assert.equal(normalizeLatexText("x_  {a,b} + {α,β} + {β^{2}}"), "x_a,b + {α,β} + β^2");
  });
});
