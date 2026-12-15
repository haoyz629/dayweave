(function () {
  try {
    var raw = window.localStorage.getItem("dayweave.theme_boot");
    var parsed = raw ? JSON.parse(raw) : null;
    var style = parsed && (parsed.style === "coral" || parsed.style === "terrazzo") ? parsed.style : "skylight";
    document.documentElement.dataset.style = style;
    if (window.__DAYWEAVE_FLOATING_WINDOW__ || window.location.search.indexOf("window=floating") !== -1) {
      document.documentElement.classList.add("dw-floating-doc");
      return;
    }
    if (!parsed) return;
    var mode = typeof parsed.mode === "string" ? parsed.mode : "";
    var resolved = parsed.resolved === "dark" ? "dark" : "light";
    if (mode === "system" && window.matchMedia) {
      resolved = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    } else if (mode === "dark" || mode === "light") {
      resolved = mode;
    }
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
  } catch (_err) {
    // Ignore storage or matchMedia errors during early boot
  }
})();
