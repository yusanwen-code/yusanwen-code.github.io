(() => {
  const { preference } = window.arcadeWorld;
  window.arcadeWorld.sound = (() => {
    let ctx = null;
    let enabled = preference.getItem("yyl_sound") !== "off";

    function ensureCtx() {
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) ctx = new AC();
      }
      if (ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
      return ctx;
    }

    function tone(freq, offset, dur, type = "square", vol = 0.06, slideTo = null) {
      if (!enabled) return;
      const audio = ensureCtx();
      if (!audio) return;
      const t0 = audio.currentTime + offset;
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t0);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
      gain.gain.setValueAtTime(vol, t0);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
      osc.connect(gain);
      gain.connect(audio.destination);
      osc.start(t0);
      osc.stop(t0 + dur);
    }

    return {
      isEnabled: () => enabled,
      toggle() {
        enabled = !enabled;
        preference.setItem("yyl_sound", enabled ? "on" : "off");
        return enabled;
      },
      worldSwitch(worldId) {
        if (worldId === "meadow") { tone(988, 0, 0.045, "square", 0.05); tone(1319, 0.045, 0.08, "square", 0.05); }
        else if (worldId === "breezy") { tone(660, 0, 0.1, "sine", 0.05, 880); }
        else { tone(115, 0, 0.12, "sine", 0.08, 48); }
      },
      coin() { tone(784, 0, 0.045, "triangle", 0.08, 990); tone(1480, 0.045, 0.13, "square", 0.035); },
      oneUp() { [392, 587, 494, 740, 880].forEach((f, i) => tone(f, i * 0.07, 0.09, "square", 0.055)); },
      star() { [523, 659, 784, 1046, 784, 1046, 1318].forEach((f, i) => tone(f, i * 0.055, 0.085, "triangle", 0.07)); },
      flagpole() { [392, 523, 659, 784, 659, 784, 1046].forEach((f, i) => tone(f, i * 0.065, 0.11, "square", 0.055)); },
      note(idx) {
        const scale = [523.25, 587.33, 659.25, 698.46, 783.99, 880, 987.77, 1046.5];
        tone(scale[idx % scale.length], 0, 0.14, "square", 0.055);
      },
      runnerStart() {
        tone(440, 0, 0.055, "square", 0.035);
        tone(660, 0.055, 0.085, "triangle", 0.06);
      },
      runnerJump() { tone(360, 0, 0.085, "square", 0.035, 680); },
      runnerCrash() { tone(230, 0, 0.16, "triangle", 0.08, 85); },
      avatarTransform() {
        tone(170, 0, 0.34, "triangle", 0.1, 720);
        tone(880, 0.31, 0.18, "sine", 0.09, 1320);
        tone(1320, 0.46, 0.23, "triangle", 0.055);
      },
      avatarTakeoff() {
        tone(230, 0, 0.29, "triangle", 0.12, 1200);
        tone(1175, 0.2, 0.33, "sine", 0.06, 410);
      },
      pentatonic() {
        const scale = [523.25, 587.33, 659.25, 783.99, 880, 1046.5];
        const f = scale[Math.floor(Math.random() * scale.length)];
        tone(f, 0, 0.36, "sine", 0.04);
        tone(f * 1.5, 0.08, 0.32, "sine", 0.025);
      },
      paperRustle() {
        tone(340, 0, 0.05, "triangle", 0.025, 190);
        tone(520, 0.03, 0.04, "sine", 0.02, 260);
      },
      singularityPulse() {
        tone(92, 0, 0.48, "sine", 0.095, 38);
        tone(184, 0.04, 0.32, "triangle", 0.03, 64);
      },
      sonarPing() {
        tone(1046, 0, 0.24, "sine", 0.038, 988);
      },
    };
  })();
})();
