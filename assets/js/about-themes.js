(() => {
  const exhibit = document.querySelector("[data-about-exhibit]");
  if (!exhibit) return;
  const control = exhibit.querySelector("[data-about-switch]");
  const choices = [...control.querySelectorAll("button")].map((button) => ({
    button,
    panel: document.getElementById(button.getAttribute("aria-controls"))
  }));

  function select(selected) {
    exhibit.dataset.theme = selected;
    for (const {button, panel} of choices) {
      const active = panel.id === selected;
      if (!active && !panel.hidden) panel.dispatchEvent(new Event("about:hide"));
      panel.hidden = !active;
      button.setAttribute("aria-pressed", active);
    }
  }

  const storageKey = "about-exhibit-theme";
  try {
    const saved = localStorage.getItem(storageKey);
    if (choices.some(({panel}) => panel.id === saved)) select(saved);
  } catch {
    // The switch still works when storage is unavailable.
  }

  for (const {button, panel} of choices) {
    button.addEventListener("click", () => {
      select(panel.id);
      try {
        localStorage.setItem(storageKey, panel.id);
      } catch {
        // A theme can still be chosen for the current visit.
      }
    });
  }
  control.hidden = false;
})();
