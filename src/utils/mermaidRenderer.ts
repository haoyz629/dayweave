type MermaidApi = typeof import("mermaid")["default"];

let mermaidLoader: Promise<MermaidApi> | null = null;
let renderQueue: Promise<void> = Promise.resolve();
let renderSeq = 0;

function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidLoader) {
    mermaidLoader = import("mermaid").then((mod) => mod.default);
  }
  return mermaidLoader;
}

export function getDocumentThemeSignature(): string {
  if (typeof document === "undefined") return "light:skylight";
  const root = document.documentElement;
  const theme = root.getAttribute("data-theme") === "dark" ? "dark" : "light";
  const style = root.getAttribute("data-style") || "skylight";
  return `${theme}:${style}`;
}

export function subscribeDocumentThemeChange(onChange: (signature: string) => void): () => void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") {
    return () => {};
  }
  let current = getDocumentThemeSignature();
  const observer = new MutationObserver(() => {
    const next = getDocumentThemeSignature();
    if (next !== current) {
      current = next;
      onChange(next);
    }
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "data-style"],
  });
  return () => observer.disconnect();
}

let colorCanvas: HTMLCanvasElement | null = null;

function resolveCssColorToHex(cssExpr: string, backdropHex: string, fallbackHex: string): string {
  if (typeof document === "undefined") return fallbackHex;
  const trimmed = cssExpr.trim();
  if (!trimmed) return fallbackHex;
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed;

  try {
    if (!colorCanvas) {
      colorCanvas = document.createElement("canvas");
      colorCanvas.width = 1;
      colorCanvas.height = 1;
    }
    const ctx = colorCanvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return fallbackHex;

    // Resolve var(...) / oklch(...) / color-mix(...) via CSS engine when needed
    let resolved = trimmed;
    if (trimmed.includes("var(") || trimmed.includes("color-mix(")) {
      const probe = document.createElement("span");
      probe.style.position = "fixed";
      probe.style.visibility = "hidden";
      probe.style.pointerEvents = "none";
      probe.style.color = trimmed;
      document.documentElement.appendChild(probe);
      resolved = getComputedStyle(probe).color || trimmed;
      probe.remove();
    }

    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = backdropHex;
    ctx.fillRect(0, 0, 1, 1);
    ctx.fillStyle = resolved;
    ctx.fillRect(0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    const toHex = (n: number) => n.toString(16).padStart(2, "0");
    return `#${toHex(data[0])}${toHex(data[1])}${toHex(data[2])}`;
  } catch {
    return fallbackHex;
  }
}

function readMermaidThemeConfig() {
  const isDark =
    typeof document !== "undefined" && document.documentElement.getAttribute("data-theme") === "dark";

  const defaults = isDark
    ? {
        surface: "#1C1C1E",
        card: "#242426",
        subtle: "#2C2C2E",
        text: "#F2F2F7",
        text2: "#AEAEB2",
        border: "#3A3A3C",
        accent: "#286DF2",
        accentSoft: "#213252",
        accentBorder: "#64B5FF",
      }
    : {
        surface: "#FDFEFF",
        card: "#F8FAFD",
        subtle: "#EEF2F7",
        text: "#1F2937",
        text2: "#4B5563",
        border: "#CBD5E1",
        accent: "#2563EB",
        accentSoft: "#EAF2FF",
        accentBorder: "#60A5FA",
      };

  const readToken = (name: string, backdrop: string, fallback: string) => {
    if (typeof document === "undefined") return fallback;
    const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return resolveCssColorToHex(raw, backdrop, fallback);
  };

  const surface = readToken("--w-surface", defaults.surface, defaults.surface);
  const card = readToken("--w-card", surface, defaults.card);
  const subtle = readToken("--w-subtle", surface, defaults.subtle);
  const text = readToken("--w-text", surface, defaults.text);
  const text2 = readToken("--w-text-2", surface, defaults.text2);
  const border = readToken("--w-border-strong", surface, defaults.border);
  const accent = readToken("--w-accent", surface, defaults.accent);
  const accentSoft = readToken("--w-accent-soft", surface, defaults.accentSoft);
  const accentBorder = readToken("--w-accent-border", surface, defaults.accentBorder);
  const fontFamily =
    typeof document !== "undefined"
      ? getComputedStyle(document.documentElement).getPropertyValue("--w-font-sans").trim() ||
        '"Inter", "Segoe UI", "Microsoft YaHei UI", sans-serif'
      : '"Inter", "Segoe UI", "Microsoft YaHei UI", sans-serif';

  return {
    darkMode: isDark,
    theme: "base" as const,
    fontFamily,
    themeVariables: {
      darkMode: isDark,
      background: surface,
      fontFamily,
      fontSize: "13px",
      primaryColor: isDark ? card : accentSoft,
      primaryTextColor: text,
      primaryBorderColor: isDark ? accentBorder : accent,
      secondaryColor: subtle,
      secondaryTextColor: text,
      secondaryBorderColor: border,
      tertiaryColor: card,
      tertiaryTextColor: text,
      tertiaryBorderColor: border,
      mainBkg: isDark ? card : surface,
      nodeBkg: isDark ? card : accentSoft,
      nodeBorder: isDark ? accentBorder : accent,
      nodeTextColor: text,
      lineColor: text2,
      textColor: text,
      clusterBkg: subtle,
      clusterBorder: border,
      titleColor: text,
      edgeLabelBackground: surface,
      actorBkg: isDark ? card : accentSoft,
      actorBorder: isDark ? accentBorder : accent,
      actorTextColor: text,
      actorLineColor: border,
      signalColor: text,
      signalTextColor: text,
      labelBoxBkgColor: subtle,
      labelBoxBorderColor: border,
      labelTextColor: text,
      loopTextColor: text,
      noteBkgColor: accentSoft,
      noteTextColor: text,
      noteBorderColor: accentBorder,
      sectionBkgColor: subtle,
      altSectionBkgColor: card,
      gridColor: border,
    },
  };
}

function cleanupMermaidTempNodes(renderId: string) {
  if (typeof document === "undefined") return;
  const temp = document.getElementById(`d${renderId}`);
  if (temp) temp.remove();
  const stray = document.getElementById(renderId);
  if (stray && stray.parentElement === document.body) {
    stray.remove();
  }
}

export function formatMermaidError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "语法解析失败");
  const firstMeaningful = raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith("at "));
  const clean = (firstMeaningful || raw).trim();
  return clean.length > 220 ? `${clean.slice(0, 217)}…` : clean;
}

export interface MermaidRenderOutput {
  svg: string;
}

export function renderMermaidDiagram(source: string): Promise<MermaidRenderOutput> {
  const code = source.trim();
  if (!code) {
    return Promise.resolve({ svg: "" });
  }

  const job = renderQueue.then(async () => {
    const mermaid = await loadMermaid();
    const themeConfig = readMermaidThemeConfig();
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      ...themeConfig,
    });

    const renderId = `dw-mermaid-${++renderSeq}`;
    try {
      const result = await mermaid.render(renderId, code);
      cleanupMermaidTempNodes(renderId);
      return { svg: result.svg };
    } catch (err) {
      cleanupMermaidTempNodes(renderId);
      throw err;
    }
  });

  renderQueue = job.then(
    () => undefined,
    () => undefined,
  );
  return job;
}
