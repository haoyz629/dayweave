(function () {
  try {
    if (window.__DAYWEAVE_FLOATING_WINDOW__ || window.location.search.indexOf("window=floating") !== -1) {
      document.documentElement.classList.add("dw-floating-doc");
      return;
    }
    var raw = window.localStorage.getItem("dayweave.theme_boot");
    if (!raw) return;
    var parsed = JSON.parse(raw);
    var mode = parsed && typeof parsed.mode === "string" ? parsed.mode : "";
    var resolved = parsed && parsed.resolved === "dark" ? "dark" : "light";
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
