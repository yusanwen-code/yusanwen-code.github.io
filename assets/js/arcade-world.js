(() => {
  const preference = {
    getItem(key) {
      try { return localStorage.getItem(key); } catch { return null; }
    },
    setItem(key, value) {
      try { localStorage.setItem(key, value); } catch { /* Preferences are optional. */ }
    },
  };

  const beijingHour = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai",
    hour: "numeric",
    hourCycle: "h23",
  });

  function getWorldByBeijingHour() {
    const hour = Number(beijingHour.format(new Date()));
    if (hour < 6 || hour >= 19) return "blackhole";
    return hour < 12 ? "breezy" : "meadow";
  }

  window.arcadeWorld = { preference, getWorldByBeijingHour };

  const body = document.body;
  const worlds = ["meadow", "breezy", "blackhole"];
  const stored = preference.getItem("yyl_world");
  const auto = preference.getItem("yyl_auto_time") === "on";
  const world = auto ? getWorldByBeijingHour() : worlds.includes(stored) ? stored : "meadow";
  body.dataset.world = world;
  body.dataset.sub = preference.getItem(`yyl_sub_${world}`) || "";
  if (body.classList.contains("journal-home")) return;

  document.addEventListener("DOMContentLoaded", () => {
    const tools = document.querySelector("[data-arcade-tools]");
    const theme = tools.querySelector("[data-arcade-theme]");
    const soundButton = tools.querySelector("[data-arcade-sound]");
    const { sound } = window.arcadeWorld;
    theme.value = auto ? "auto" : world;
    tools.hidden = false;

    function applyTheme() {
      const current = theme.value === "auto" ? getWorldByBeijingHour() : theme.value;
      body.dataset.world = current;
      body.dataset.sub = preference.getItem(`yyl_sub_${current}`) || "";
    }

    function updateSound() {
      const enabled = sound.isEnabled();
      soundButton.setAttribute("aria-pressed", String(enabled));
      soundButton.querySelector("[data-sound-on]").hidden = !enabled;
      soundButton.querySelector("[data-sound-off]").hidden = enabled;
    }

    theme.addEventListener("change", () => {
      preference.setItem("yyl_auto_time", theme.value === "auto" ? "on" : "off");
      applyTheme();
      preference.setItem("yyl_world", body.dataset.world);
      sound.worldSwitch(body.dataset.world);
    });
    soundButton.addEventListener("click", () => {
      sound.toggle();
      updateSound();
    });
    updateSound();
    setInterval(() => {
      if (theme.value === "auto") applyTheme();
    }, 30_000);
  });
})();
