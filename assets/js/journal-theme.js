(() => {
  const root = document.documentElement;
  const key = "journal-theme";

  function readMode() {
    try {
      const stored = localStorage.getItem(key);
      if (stored === "dark" || stored === "light") return stored;
    } catch {
      // The clock still works when storage is unavailable.
    }
    return "auto";
  }

  let mode = readMode();

  function applyTheme() {
    const hour = new Date().getHours();
    const afterHours = hour >= 18 || hour < 6;
    root.toggleAttribute("data-journal-dark", mode === "dark" || (mode === "auto" && afterHours));
  }

  applyTheme();
  setInterval(applyTheme, 30_000);
  window.addEventListener("pageshow", applyTheme);
  document.addEventListener("visibilitychange", applyTheme);

  document.addEventListener("DOMContentLoaded", () => {
    const control = document.querySelector("[data-journal-theme]");
    if (control) {
      control.value = mode;
      control.hidden = false;
      control.addEventListener("change", () => {
        mode = control.value;
        try {
          localStorage.setItem(key, mode);
        } catch {
          // The selected theme still works for this page.
        }
        applyTheme();
      });
    }

    window.addEventListener("storage", (event) => {
      if (event.key !== key && event.key !== null) return;
      mode = readMode();
      if (control) control.value = mode;
      applyTheme();
    });
  });
})();
