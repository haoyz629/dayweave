export type CodeTokenKind = "keyword" | "direction" | "string" | "operator" | "comment" | "number" | "property";

export interface CodeHighlightToken {
  from: number;
  to: number;
  kind: CodeTokenKind;
}

export interface CodeFenceLineMatch {
  ticksFrom: number;
  ticksTo: number;
  langFrom: number;
  langTo: number;
  query: string;
}

const MAX_HIGHLIGHT_CHARS = 12_000;

/**
 * Detect a standalone leading triple-backtick fence line (` ``` ` or ` ```lang `)
 * so ProseMirror can decorate the fence ticks with Typora-style spread feedback
 * without altering the document text.
 */
export function matchCodeFenceLine(lineText: string): CodeFenceLineMatch | null {
  const match = lineText.match(/^(```)([a-zA-Z0-9_+#\u4e00-\u9fff-]*)$/);
  if (!match) return null;
  const query = match[2] ?? "";
  return {
    ticksFrom: 0,
    ticksTo: 3,
    langFrom: 3,
    langTo: 3 + query.length,
    query,
  };
}

const MERMAID_KEYWORD_RE =
  /^(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie|quadrantChart|requirementDiagram|gitGraph|mindmap|timeline|sankey-beta|xychart-beta|block-beta|packet-beta|architecture-beta|kanban|subgraph|end|participant|actor|activate|deactivate|loop|alt|else|opt|par|and|critical|option|break|rect|note|over|right of|left of|autonumber|classDef|class|style|linkStyle|click|direction|state|section|title|dateFormat|axisFormat|excludes|includes|todayMarker|accTitle|accDescr)\b/i;

const MERMAID_DIRECTION_RE = /\b(TD|TB|BT|RL|LR)\b/g;

const MERMAID_ARROW_RE = /<-->|-\.->|-\.-|===>|==>|===|-->|---|-->>|->>|--x|-x|--\)|-\)|<->|->|:::/g;

function pushRangeIfFree(
  tokens: CodeHighlightToken[],
  occupied: Uint8Array,
  from: number,
  to: number,
  kind: CodeTokenKind,
) {
  if (to <= from) return;
  for (let i = from; i < to; i += 1) {
    if (occupied[i]) return;
  }
  for (let i = from; i < to; i += 1) {
    occupied[i] = 1;
  }
  tokens.push({ from, to, kind });
}

function tokenizeMermaidLine(line: string, out: CodeHighlightToken[]) {
  if (!line.trim()) return;
  const len = line.length;
  const occupied = new Uint8Array(len);

  // 1. Comments: %% ...
  const commentIdx = line.indexOf("%%");
  const codeEnd = commentIdx >= 0 ? commentIdx : len;
  if (commentIdx >= 0) {
    pushRangeIfFree(out, occupied, commentIdx, len, "comment");
  }

  const codePart = line.slice(0, codeEnd);

  // 2. Leading Mermaid keyword
  const leadWsMatch = codePart.match(/^(\s*)/);
  const leadWs = leadWsMatch ? leadWsMatch[1].length : 0;
  const trimmedStart = codePart.slice(leadWs);
  const kwMatch = trimmedStart.match(MERMAID_KEYWORD_RE);
  if (kwMatch) {
    const kwFrom = leadWs;
    const kwTo = leadWs + kwMatch[0].length;
    pushRangeIfFree(out, occupied, kwFrom, kwTo, "keyword");

    // Direction right after flowchart / graph / direction
    if (/^(?:flowchart|graph|direction)$/i.test(kwMatch[1])) {
      MERMAID_DIRECTION_RE.lastIndex = kwTo;
      const dirMatch = MERMAID_DIRECTION_RE.exec(codePart);
      if (dirMatch) {
        pushRangeIfFree(out, occupied, dirMatch.index, dirMatch.index + dirMatch[0].length, "direction");
      }
    }
  }

  // 3. Quoted strings and node label shapes: ([...]), [[...]], ((...)), {{...}}, [...], {...}, (...)
  let i = 0;
  while (i < codeEnd) {
    if (occupied[i]) {
      i += 1;
      continue;
    }
    const ch = codePart[i];
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < codeEnd) {
        if (codePart[j] === "\\" && j + 1 < codeEnd) {
          j += 2;
          continue;
        }
        if (codePart[j] === ch) {
          j += 1;
          break;
        }
        j += 1;
      }
      pushRangeIfFree(out, occupied, i, j, "string");
      i = j;
      continue;
    }

    // Mermaid node shapes & edge labels: [...], {...}, (...), |...|
    if (ch === "[" || ch === "{" || ch === "(") {
      const closeCh = ch === "[" ? "]" : ch === "{" ? "}" : ")";
      let depth = 0;
      let j = i;
      while (j < codeEnd) {
        const c = codePart[j];
        if (c === ch) depth += 1;
        else if (c === closeCh) {
          depth -= 1;
          if (depth === 0) {
            j += 1;
            break;
          }
        }
        j += 1;
      }
      if (depth === 0 && j > i + 1) {
        pushRangeIfFree(out, occupied, i, j, "string");
        i = j;
        continue;
      }
    }

    if (ch === "|") {
      const endPipe = codePart.indexOf("|", i + 1);
      if (endPipe > i + 1 && endPipe < codeEnd) {
        pushRangeIfFree(out, occupied, i, endPipe + 1, "string");
        i = endPipe + 1;
        continue;
      }
    }

    i += 1;
  }

  // 4. Arrows & link operators
  MERMAID_ARROW_RE.lastIndex = 0;
  let arrowMatch: RegExpExecArray | null;
  while ((arrowMatch = MERMAID_ARROW_RE.exec(codePart)) !== null) {
    pushRangeIfFree(out, occupied, arrowMatch.index, arrowMatch.index + arrowMatch[0].length, "operator");
  }

  // 5. Edge text between `-- text -->` or `-. text .->`
  const edgeLabelRe = /--\s+([^->\n]+?)\s+(?=-->|---)/g;
  let edgeMatch: RegExpExecArray | null;
  while ((edgeMatch = edgeLabelRe.exec(codePart)) !== null) {
    const labelStart = edgeMatch.index + edgeMatch[0].indexOf(edgeMatch[1]);
    pushRangeIfFree(out, occupied, labelStart, labelStart + edgeMatch[1].length, "operator");
  }
}

const GENERIC_KEYWORDS_BY_LANG: Record<string, Set<string>> = {
  js: new Set([
    "const", "let", "var", "function", "return", "if", "else", "for", "while", "switch", "case", "break",
    "continue", "default", "import", "export", "from", "async", "await", "try", "catch", "finally", "throw",
    "new", "class", "extends", "typeof", "instanceof", "true", "false", "null", "undefined", "this", "super",
  ]),
  ts: new Set([
    "const", "let", "var", "function", "return", "if", "else", "for", "while", "switch", "case", "break",
    "continue", "default", "import", "export", "from", "async", "await", "try", "catch", "finally", "throw",
    "new", "class", "extends", "implements", "interface", "type", "enum", "readonly", "as", "keyof", "typeof",
    "true", "false", "null", "undefined", "this", "void", "never", "unknown", "any",
  ]),
  python: new Set([
    "def", "class", "return", "if", "elif", "else", "for", "while", "in", "not", "and", "or", "is", "import",
    "from", "as", "with", "try", "except", "finally", "raise", "pass", "break", "continue", "lambda", "yield",
    "async", "await", "True", "False", "None", "self",
  ]),
  rust: new Set([
    "fn", "let", "mut", "const", "pub", "struct", "enum", "impl", "trait", "for", "while", "loop", "if", "else",
    "match", "return", "use", "mod", "crate", "self", "Self", "async", "await", "move", "ref", "where", "type",
    "true", "false", "Some", "None", "Ok", "Err",
  ]),
  go: new Set([
    "func", "var", "const", "type", "struct", "interface", "package", "import", "return", "if", "else", "for",
    "range", "switch", "case", "default", "go", "defer", "select", "chan", "map", "make", "true", "false", "nil",
  ]),
  java: new Set([
    "public", "private", "protected", "class", "interface", "enum", "extends", "implements", "static", "final",
    "void", "return", "if", "else", "for", "while", "switch", "case", "new", "try", "catch", "finally", "throw",
    "import", "package", "true", "false", "null", "this", "super",
  ]),
  cpp: new Set([
    "auto", "const", "constexpr", "static", "struct", "class", "enum", "namespace", "using", "template",
    "typename", "return", "if", "else", "for", "while", "switch", "case", "break", "continue", "public",
    "private", "protected", "virtual", "override", "void", "int", "bool", "true", "false", "nullptr", "include",
  ]),
  csharp: new Set([
    "public", "private", "protected", "internal", "class", "struct", "record", "interface", "enum", "static",
    "readonly", "async", "await", "var", "void", "return", "if", "else", "for", "foreach", "while", "switch",
    "case", "new", "using", "namespace", "try", "catch", "finally", "true", "false", "null", "this",
  ]),
  sql: new Set([
    "select", "from", "where", "join", "left", "right", "inner", "outer", "on", "group", "by", "order", "having",
    "limit", "offset", "insert", "into", "values", "update", "set", "delete", "create", "alter", "drop", "table",
    "index", "view", "as", "and", "or", "not", "in", "is", "null", "distinct", "case", "when", "then", "else", "end",
  ]),
  bash: new Set([
    "if", "then", "else", "elif", "fi", "for", "in", "do", "done", "while", "case", "esac", "function", "export",
    "local", "return", "exit", "echo", "cd", "git", "npm", "pnpm", "cargo", "node", "curl", "sudo", "true", "false",
  ]),
};

function tokenizeGenericCode(code: string, lang: string): CodeHighlightToken[] {
  const tokens: CodeHighlightToken[] = [];
  const len = code.length;
  const keywords = GENERIC_KEYWORDS_BY_LANG[lang];
  const isSql = lang === "sql";
  const isHashComment = lang === "python" || lang === "bash" || lang === "yaml";
  const isJson = lang === "json";
  const isYaml = lang === "yaml";
  const isCss = lang === "css";
  const isHtml = lang === "html";

  let i = 0;
  while (i < len) {
    const ch = code[i];
    const next = i + 1 < len ? code[i + 1] : "";

    // Line comments: //, #, --
    if (
      (!isJson && !isHtml && ch === "/" && next === "/") ||
      (isHashComment && ch === "#") ||
      (isSql && ch === "-" && next === "-")
    ) {
      let j = code.indexOf("\n", i);
      if (j === -1) j = len;
      tokens.push({ from: i, to: j, kind: "comment" });
      i = j;
      continue;
    }

    // Block comments: /* ... */ or <!-- ... -->
    if (!isJson && ch === "/" && next === "*") {
      let j = code.indexOf("*/", i + 2);
      j = j === -1 ? len : j + 2;
      tokens.push({ from: i, to: j, kind: "comment" });
      i = j;
      continue;
    }
    if (isHtml && ch === "<" && code.startsWith("<!--", i)) {
      let j = code.indexOf("-->", i + 4);
      j = j === -1 ? len : j + 3;
      tokens.push({ from: i, to: j, kind: "comment" });
      i = j;
      continue;
    }

    // Strings: "...", '...', `...`
    if (ch === '"' || ch === "'" || (ch === "`" && (lang === "js" || lang === "ts" || lang === "bash"))) {
      let j = i + 1;
      while (j < len) {
        if (code[j] === "\\" && j + 1 < len) {
          j += 2;
          continue;
        }
        if (code[j] === ch || (ch !== "`" && code[j] === "\n")) {
          if (code[j] === ch) j += 1;
          break;
        }
        j += 1;
      }
      // JSON property keys: `"key":`
      let kind: CodeTokenKind = "string";
      if (isJson && ch === '"') {
        let look = j;
        while (look < len && (code[look] === " " || code[look] === "\t")) look += 1;
        if (code[look] === ":") kind = "property";
      }
      tokens.push({ from: i, to: j, kind });
      i = j;
      continue;
    }

    // HTML tags: </tag or <tag
    if (isHtml && ch === "<" && (next === "/" || /[a-zA-Z]/.test(next))) {
      let j = i + 1;
      if (code[j] === "/") j += 1;
      const startTag = j;
      while (j < len && /[a-zA-Z0-9:-]/.test(code[j])) j += 1;
      if (j > startTag) {
        tokens.push({ from: startTag, to: j, kind: "keyword" });
        i = j;
        continue;
      }
    }

    // YAML keys at start of line
    if (isYaml && (i === 0 || code[i - 1] === "\n")) {
      let j = i;
      while (j < len && (code[j] === " " || code[j] === "\t" || code[j] === "-")) j += 1;
      const keyStart = j;
      while (j < len && /[a-zA-Z0-9_.-]/.test(code[j])) j += 1;
      if (j > keyStart && code[j] === ":") {
        tokens.push({ from: keyStart, to: j, kind: "property" });
        i = j + 1;
        continue;
      }
    }

    // CSS property names or at-rules
    if (isCss && ch === "@") {
      let j = i + 1;
      while (j < len && /[a-zA-Z-]/.test(code[j])) j += 1;
      if (j > i + 1) {
        tokens.push({ from: i, to: j, kind: "keyword" });
        i = j;
        continue;
      }
    }

    // Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !/[a-zA-Z0-9_$]/.test(code[i - 1]))) {
      let j = i + 1;
      while (j < len && /[0-9a-fA-FxXoObB._]/.test(code[j])) j += 1;
      tokens.push({ from: i, to: j, kind: "number" });
      i = j;
      continue;
    }

    // Identifiers / Keywords / JSON booleans
    if (/[a-zA-Z_$]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[a-zA-Z0-9_$-]/.test(code[j])) j += 1;
      const word = code.slice(i, j);
      if (isJson && (word === "true" || word === "false" || word === "null")) {
        tokens.push({ from: i, to: j, kind: "keyword" });
      } else if (keywords && (keywords.has(word) || (isSql && keywords.has(word.toLowerCase())))) {
        tokens.push({ from: i, to: j, kind: "keyword" });
      }
      i = j;
      continue;
    }

    i += 1;
  }

  return tokens;
}

/**
 * Lightweight, zero-dependency syntax tokenizer for Mermaid and common code languages.
 * Returns sorted, non-overlapping character ranges within `code`.
 */
export function tokenizeCodeBlock(code: string, normalizedLanguage: string): CodeHighlightToken[] {
  if (!code || !normalizedLanguage || code.length > MAX_HIGHLIGHT_CHARS) {
    return [];
  }

  if (normalizedLanguage === "mermaid") {
    const result: CodeHighlightToken[] = [];
    const lines = code.split("\n");
    let offset = 0;
    for (let li = 0; li < lines.length; li += 1) {
      const line = lines[li];
      const lineTokens: CodeHighlightToken[] = [];
      tokenizeMermaidLine(line, lineTokens);
      lineTokens.sort((a, b) => a.from - b.from);
      for (const tok of lineTokens) {
        result.push({
          from: offset + tok.from,
          to: offset + tok.to,
          kind: tok.kind,
        });
      }
      offset += line.length + 1;
    }
    return result;
  }

  if (
    normalizedLanguage === "js" ||
    normalizedLanguage === "ts" ||
    normalizedLanguage === "json" ||
    normalizedLanguage === "python" ||
    normalizedLanguage === "rust" ||
    normalizedLanguage === "go" ||
    normalizedLanguage === "java" ||
    normalizedLanguage === "cpp" ||
    normalizedLanguage === "csharp" ||
    normalizedLanguage === "sql" ||
    normalizedLanguage === "bash" ||
    normalizedLanguage === "yaml" ||
    normalizedLanguage === "css" ||
    normalizedLanguage === "html"
  ) {
    return tokenizeGenericCode(code, normalizedLanguage);
  }

  return [];
}
