const { ScannerAbstract } = require("./scanner-abstract");

const GREEK_COMMANDS = Object.freeze({
  alpha: "α",
  Alpha: "Α",
  beta: "β",
  Beta: "Β",
  gamma: "γ",
  Gamma: "Γ",
  delta: "δ",
  Delta: "Δ",
  epsilon: "ϵ",
  varepsilon: "ε",
  Epsilon: "Ε",
  zeta: "ζ",
  Zeta: "Ζ",
  eta: "η",
  Eta: "Η",
  theta: "θ",
  vartheta: "ϑ",
  Theta: "Θ",
  iota: "ι",
  Iota: "Ι",
  kappa: "κ",
  Kappa: "Κ",
  varkappa: "ϰ",
  lambda: "λ",
  Lambda: "Λ",
  mu: "μ",
  Mu: "Μ",
  nu: "ν",
  Nu: "Ν",
  xi: "ξ",
  Xi: "Ξ",
  omicron: "ο",
  Omicron: "Ο",
  // Preserve the misspelling accepted by the old scanner.
  omnikron: "ο",
  Omikron: "Ο",
  pi: "π",
  varpi: "ϖ",
  Pi: "Π",
  rho: "ρ",
  varrho: "ϱ",
  Rho: "Ρ",
  sigma: "σ",
  varsigma: "ς",
  Sigma: "Σ",
  tau: "τ",
  Tau: "Τ",
  upsilon: "υ",
  Upsilon: "Υ",
  phi: "ϕ",
  varphi: "φ",
  Phi: "Φ",
  chi: "χ",
  Chi: "Χ",
  psi: "ψ",
  Psi: "Ψ",
  omega: "ω",
  Omega: "Ω",
});

const SYMBOL_COMMANDS = Object.freeze({
  cdot: "⋅",
  times: "×",
  div: "÷",
  pm: "±",
  mp: "∓",
  equiv: "≡",
  approx: "≈",
  aprox: "≈",
  sim: "∼",
  simeq: "≃",
  neq: "≠",
  ne: "≠",
  le: "≤",
  leq: "≤",
  leqslant: "≤",
  ge: "≥",
  geq: "≥",
  geqslant: "≥",
  ll: "≪",
  gg: "≫",
  propto: "∝",
  parallel: "∥",
  perp: "⟂",
  nabla: "∇",
  partial: "∂",
  infty: "∞",
  sum: "∑",
  prod: "∏",
  int: "∫",
  iint: "∬",
  iiint: "∭",
  sqrt: "√",
  in: "∈",
  notin: "∉",
  ni: "∋",
  subset: "⊂",
  subseteq: "⊆",
  supset: "⊃",
  supseteq: "⊇",
  cup: "∪",
  cap: "∩",
  emptyset: "∅",
  varnothing: "∅",
  forall: "∀",
  exists: "∃",
  neg: "¬",
  land: "∧",
  lor: "∨",
  oplus: "⊕",
  leftarrow: "←",
  rightarrow: "→",
  leftrightarrow: "↔",
  Leftarrow: "⇐",
  Rightarrow: "⇒",
  Leftrightarrow: "⇔",
  uparrow: "↑",
  downarrow: "↓",
  dagger: "†",
  permil: "‰",
  circ: "∘",
  textdegree: "°",
  limits: "",
});

const SPECIAL_GREEK_COMMANDS = Object.freeze({
  straightepsilon: "ϵ",
  textepsilon: "ε",
  straighttheta: "θ",
  texttheta: "ϑ",
  straightphi: "ϕ",
  textphi: "φ",
});

const CONVERTED_SYMBOLS = new Set([
  ...Object.values(GREEK_COMMANDS),
  ...Object.values(SYMBOL_COMMANDS),
  ...Object.values(SPECIAL_GREEK_COMMANDS),
]);

function symbolForCommand(command) {
  if (Object.hasOwn(SYMBOL_COMMANDS, command)) return SYMBOL_COMMANDS[command];
  if (Object.hasOwn(SPECIAL_GREEK_COMMANDS, command)) return SPECIAL_GREEK_COMMANDS[command];
  if (Object.hasOwn(GREEK_COMMANDS, command)) return GREEK_COMMANDS[command];

  const prefixedGreek = command.match(/^(?:text|up)(.+)$/);
  if (prefixedGreek && Object.hasOwn(GREEK_COMMANDS, prefixedGreek[1])) {
    return GREEK_COMMANDS[prefixedGreek[1]];
  }
  return null;
}

function removeRedundantSymbolBraces(text) {
  if (!text.includes("{")) return text;
  // Resolve inner groups first without rescanning the title once per level.
  // Keep the most recent obstacles to collapsing a group by source index.
  const groups = [];
  let output,
    blocked = -1,
    comma = -1,
    symbol = -1;
  const tokens = /(?<!\\)[_^]\s*\{|\\[A-Za-z]+\s*\{|[{},\s]|[\u0080-\uffff]/g;
  let token;
  while ((token = tokens.exec(text))) {
    const index = token.index;
    if (token[0].endsWith("{")) {
      const script = token[0][0] === "_" || token[0][0] === "^";
      const protectedGroup = token[0][0] === "\\" || text[index - 1] === "\\";
      groups.push({ index, open: tokens.lastIndex - 1, script, protectedGroup });
    } else if (token[0] === "}") {
      const group = groups.pop();
      if (
        !group ||
        group.open + 1 === index ||
        blocked > group.open ||
        (!group.script &&
          (group.protectedGroup ||
            text[index - 1] === "\\" ||
            comma > group.open ||
            symbol < group.open))
      ) {
        blocked = index;
        continue;
      }
      output ??= text.split("");
      for (let i = group.script ? group.index + 1 : group.open; i <= group.open; i++)
        output[i] = "";
      output[index] = "";
    } else if (token[0] === ",") comma = index;
    else if (/\s/.test(token[0])) blocked = index;
    else if (CONVERTED_SYMBOLS.has(token[0])) symbol = index;
  }
  return output ? output.join("") : text;
}

function normalizeLatexText(text) {
  const normalized = text
    .trim()
    .replace(/~+/g, " ")
    .replace(/--/g, "–")
    .replace(/(?<!\\)\$/g, "")
    .replace(/\\\$/g, "$")
    .replace(/\\%/g, "%")
    .replace(/\^\s*\{\s*\\circ\s*\}/g, "°")
    .replace(/\^\s*\\circ\b/g, "°")
    .replace(/\\([A-Za-z]+)(?![A-Za-z])/g, (match, command) => symbolForCommand(command) ?? match);

  return removeRedundantSymbolBraces(normalized);
}

class ScannerLatex extends ScannerAbstract {
  static normalizeText(text) {
    return normalizeLatexText(text);
  }

  getRegex() {
    this.trigger = /[%\\]/;
    const commands = [
      lumine.config.get("navigation-panel.latex.commands.4"),
      lumine.config.get("navigation-panel.latex.commands.5"),
      lumine.config.get("navigation-panel.latex.commands.6"),
      lumine.config.get("navigation-panel.latex.commands.7"),
      lumine.config.get("navigation-panel.latex.commands.8"),
      lumine.config.get("navigation-panel.latex.commands.9"),
      lumine.config.get("navigation-panel.latex.commands.10"),
    ];
    this.levels = commands.map((pattern) => pattern && new RegExp("^(?:" + pattern + ")$"));
    this.command = new RegExp("\\\\(" + commands.join("|") + ")\\*?([\\[{])", "g");
    return /%(\$+)([*+\-!_]?)%(.*)/g;
  }

  nextMatch(regex, text) {
    const from = regex.lastIndex;
    const marker = regex.exec(text);
    // Locate the marker first so plain text is scanned only once.
    if (marker) {
      const start =
        marker.index === from ? from : Math.max(from, text.lastIndexOf("%", marker.index - 1) + 1);
      marker.prefix = text.slice(start, marker.index);
      marker.index = start;
      marker[0] = text.slice(start, regex.lastIndex);
    }
    if (!from && marker?.index !== 0 && text.includes("\\") && text.includes("}")) {
      const section = this.findSection(text);
      if (section) {
        regex.lastIndex = section[0].length;
        return section;
      }
    }
    return marker;
  }

  findSection(text) {
    // Prefer the last valid command before a comment. Compute closing bounds
    // once, including for a malformed row with many unfinished short titles.
    let offset = 0,
      section;
    for (const part of text.split(/[\r\u2028\u2029]/)) {
      const percent = part.indexOf("%");
      const end = part.lastIndexOf("}");
      if (end > 0) {
        const bracket = part.lastIndexOf("]{", end - 2);
        this.command.lastIndex = 0;
        let match;
        while ((match = this.command.exec(part))) {
          if (percent >= 0 && match.index >= percent) break;
          const begin = this.command.lastIndex;
          if (!match[1] || begin > end || (match[2] === "[" && begin > bracket)) continue;
          const short = match[2] === "[" ? part.slice(begin, bracket) : null;
          section = {
            0: text.slice(0, offset + end + 1),
            index: 0,
            command: match[1],
            title: short || part.slice(short == null ? begin : bracket + 2, end),
          };
        }
      }
      if (percent >= 0) break;
      offset += part.length + 1;
    }
    return section;
  }

  parse(object) {
    let match = object.match;
    let level, text;
    let classList = [];
    if (match[1]) {
      level = match[1].length;
      text = `${match.prefix.trim()} ${match[3].trim()}`.trim().replace(/~+/g, " ");
      if (match[2] === "*") {
        classList = ["info"];
      } else if (match[2] === "+") {
        classList = ["success"];
      } else if (match[2] === "-") {
        classList = ["warning"];
      } else if (match[2] === "!") {
        classList = ["error"];
      } else if (match[2] === "_") {
        classList = ["separator"];
      }
    } else if (match.command) {
      level = 4 + this.levels.findIndex((pattern) => pattern && pattern.test(match.command));
      text = match.title;
      let count = 0;
      for (var i = 0; i < text.length; i++) {
        let char = text.charAt(i);
        if (char === "{") {
          count++;
        } else if (char === "}") {
          if (count === 0) {
            break;
          } else {
            count--;
          }
        }
      }
      text = normalizeLatexText(text.substring(0, i));
    }
    return { level, text, classList };
  }
}

module.exports = { ScannerLatex };
