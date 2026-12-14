window.arcadeWorld.connectFC = (wallet) => {
  const door = document.getElementById("meadowCoinHud");
  const dialog = document.getElementById("fcArcade");
  const screen = dialog.querySelector("[data-fc-screen]");
  const status = dialog.querySelector("[data-fc-status]");
  const start = dialog.querySelector("[data-fc-start]");
  const controls = dialog.querySelector("[data-fc-controls]");
  const keys = controls.querySelectorAll("[data-fc-key]");
  const standby = dialog.querySelector("[data-fc-standby]");
  const balance = dialog.querySelector("[data-fc-balance]");
  const options = dialog.querySelector("[data-fc-cartridge]");
  const chooser = dialog.querySelector("[data-fc-file]");
  const libraryPanel = dialog.querySelector("[data-fc-library]");
  const progressPanel = dialog.querySelector("[data-fc-progress]");
  const saveToggle = progressPanel.querySelector("[data-fc-save]");
  const saveError = progressPanel.querySelector("[data-fc-save-error]");
  const highScore = progressPanel.querySelector("[data-fc-best]");
  const historyEmpty = progressPanel.querySelector("[data-fc-history-empty]");
  const historyList = progressPanel.querySelector("[data-fc-history]");
  const dateFormat = new Intl.DateTimeFormat(document.documentElement.lang, {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Shanghai",
  });
  const catalog = dialog.querySelector("[data-fc-catalog]");
  const list = catalog.querySelector("[data-fc-catalog-list]");
  const search = catalog.querySelector("[data-fc-search]");
  const more = catalog.querySelector("[data-fc-more]");
  const results = catalog.querySelector("[data-fc-results]");
  const pageSize = 24;
  let entries;
  let catalogPending = false;
  let shown = pageSize;
  let library;
  let round;

  function setPower(on) {
    dialog.toggleAttribute("data-fc-powered", on);
    for (const key of keys) key.disabled = !on;
  }

  const resize = new ResizeObserver(() => {
    if (!screen.hidden) round?.browser?.fitInParent();
  });
  resize.observe(screen);

  function updateBalance() {
    balance.textContent = "×" + wallet.balance();
    start.disabled = Boolean(round);
    options.disabled = Boolean(round);
    chooser.disabled = Boolean(round);
    if (!round && wallet.balance() < wallet.cost) status.textContent = dialog.dataset.insufficient;
  }

  function renderProgress() {
    const { saving, best, history, storageError } = wallet.progress();
    saveToggle.checked = saving;
    saveError.hidden = !storageError;
    if (!progressPanel.open) return;
    highScore.textContent = best;
    historyEmpty.hidden = history.length > 0;
    historyList.replaceChildren(...history.map(({ score, at }) => {
      const item = document.createElement("li");
      const points = document.createElement("strong");
      const date = document.createElement("time");
      points.textContent = score;
      date.dateTime = new Date(at).toISOString();
      date.textContent = dateFormat.format(at);
      item.append(points, date);
      return item;
    }));
  }

  progressPanel.addEventListener("toggle", renderProgress);
  saveToggle.addEventListener("change", async () => {
    saveToggle.disabled = true;
    try {
      await wallet.setSaving(saveToggle.checked);
    } finally {
      saveToggle.disabled = false;
    }
  });

  function renderCatalog() {
    const query = search.value.trim().toLowerCase();
    const filtered = entries.filter(({ title }) => title.toLowerCase().includes(query));
    results.textContent = filtered.length ? String(filtered.length) : dialog.dataset.catalogEmpty;
    more.hidden = shown >= filtered.length;
    list.replaceChildren(...filtered.slice(0, shown).map(({ title, status: release }) => {
      const item = document.createElement("li");
      const link = document.createElement("a");
      const badge = document.createElement("span");
      link.href = dialog.dataset.catalogSource + "#:~:text=" + encodeURIComponent(title);
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = title;
      badge.textContent = list.dataset[release];
      item.append(link, badge);
      return item;
    }));
  }

  catalog.addEventListener("toggle", async () => {
    if (!catalog.open || entries || catalogPending) return;
    catalogPending = true;
    try {
      const response = await fetch(dialog.dataset.catalog);
      if (!response.ok) throw Error("Catalog unavailable");
      entries = await response.json();
      catalog.querySelector("[data-fc-catalog-total]").textContent = `· ${entries.length}`;
      renderCatalog();
    } catch {
      results.textContent = dialog.dataset.catalogError;
    } finally {
      catalogPending = false;
    }
  });
  search.addEventListener("input", () => {
    shown = pageSize;
    if (entries) renderCatalog();
  });
  more.addEventListener("click", () => {
    shown += pageSize;
    renderCatalog();
  });
  options.addEventListener("change", () => {
    chooser.closest("label").hidden = options.value !== "local";
    screen.hidden = true;
    standby.textContent = options.selectedOptions[0].textContent;
  });

  async function loadCartridge(selection, file, signal) {
    if (selection === "local") {
      if (file.size > 8 * 1024 * 1024) throw Error("Cartridge exceeds size limit");
      return new Uint8Array(await file.arrayBuffer());
    }
    const response = await fetch(selection, { signal });
    if (!response.ok) throw Error("Cartridge unavailable");
    return new Uint8Array(await response.arrayBuffer());
  }

  function loadEmulator() {
    library ??= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = dialog.dataset.emulator;
      script.onload = () => window.jsnes?.Browser ? resolve(window.jsnes) : reject(Error("JSNES unavailable"));
      script.onerror = () => {
        script.remove();
        reject(Error("JSNES unavailable"));
      };
      document.head.append(script);
    }).catch((error) => {
      library = undefined;
      throw error;
    });
    return library;
  }

  function finish(message, keepScreen = false) {
    if (!round) return;
    const current = round;
    round = undefined;
    current.abort.abort();
    const lastFrame = keepScreen && screen.querySelector("canvas");
    current.browser?.destroy();
    if (lastFrame) screen.append(lastFrame);
    setPower(false);
    dialog.removeAttribute("data-fc-starting");
    libraryPanel.hidden = false;
    screen.hidden = !lastFrame;
    updateBalance();
    status.textContent = message;
  }

  function bootPixelViper(nes, controller) {
    // The bundled ROM enables NMI during startup and stores its round state at $06.
    const stateAddress = 0x06;
    const titleScreen = 0;
    const playing = 1;
    for (let frame = 0; frame < 24; frame += 1) {
      nes.frame();
      if (nes.cpu.mem[stateAddress] === titleScreen && nes.cpu.mem[0x00] > 0) break;
    }
    nes.buttonDown(1, controller.BUTTON_START);
    try {
      for (let frame = 0; frame < 16; frame += 1) {
        nes.frame();
        if (nes.cpu.mem[stateAddress] === playing) return;
      }
      throw Error("Pixel Viper did not enter the round");
    } finally {
      nes.buttonUp(1, controller.BUTTON_START);
    }
  }

  async function waitForGamePicture(current) {
    const canvas = screen.querySelector("canvas");
    const context = canvas.getContext("2d");
    const deadline = performance.now() + 4000;
    while (round === current && dialog.open && performance.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 80));
      if (round !== current || !dialog.open) return false;

      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      const pixels = new Uint32Array(data.buffer);
      // The canvas starts as a solid color. Wait for the emulator to draw a picture.
      if (pixels.some((pixel) => pixel !== pixels[0])) return true;
    }
    if (round === current && dialog.open) finish(dialog.dataset.noPicture);
    return false;
  }

  function isolateGameAudio(browser) {
    // JSNES 3.1 starts its audio worklet without awaiting it. Rendering can
    // continue silently if the browser blocks the worklet or closes it early.
    const speakers = browser._speakers;
    const startAudio = speakers.start.bind(speakers);
    speakers.start = () => startAudio().catch(() => speakers.stop());
    speakers.onBufferUnderrun = null;
  }

  async function play() {
    if (round) return;
    if (wallet.balance() < wallet.cost) {
      updateBalance();
      return;
    }

    const selection = options.value;
    const file = chooser.files[0];
    if (selection === "local" && !file) {
      status.textContent = dialog.dataset.fileNeeded;
      chooser.focus();
      return;
    }

    const pixelViper = options.selectedOptions[0].dataset.roundState === "pixel-viper";
    const current = { abort: new AbortController() };
    catalog.open = false;
    round = current;
    dialog.setAttribute("data-fc-starting", "");
    updateBalance();
    status.textContent = dialog.dataset.loading;

    try {
      const [emulator, rom] = await Promise.all([
        loadEmulator(),
        loadCartridge(selection, file, current.abort.signal),
      ]);
      if (round !== current || !dialog.open) return;
      if (rom[0] !== 0x4e || rom[1] !== 0x45 || rom[2] !== 0x53 || rom[3] !== 0x1a) {
        throw Error("Invalid iNES cartridge");
      }

      screen.replaceChildren();
      screen.hidden = false;
      const browser = new emulator.Browser({
        container: screen,
        onError: () => {
          if (round === current) finish(dialog.dataset.error);
        },
      });
      current.browser = browser;
      isolateGameAudio(browser);
      current.controller = emulator.Controller;
      const nes = browser.nes;
      nes.loadROM(Array.from(rom, (byte) => String.fromCharCode(byte)).join(""));
      const audioSample = nes.opts.onAudioSample;
      nes.opts.onAudioSample = (left, right) => {
        const audible = window.arcadeWorld.sound.isEnabled();
        audioSample(audible ? left : 0, audible ? right : 0);
      };
      if (pixelViper) bootPixelViper(nes, emulator.Controller);

      browser.start();
      if (!(await waitForGamePicture(current))) return;

      const paid = await wallet.spend(() => round === current && dialog.open);
      if (!paid) {
        if (round === current) finish(dialog.dataset.insufficient);
        return;
      }
      if (round !== current || !dialog.open) {
        await wallet.refund();
        return;
      }

      // Pixel Viper stores its round state in zero-page RAM at $06.
      const runFrame = nes.frame.bind(nes);
      let gameOverFrames = 0;
      nes.frame = () => {
        if (round !== current) return;
        if (gameOverFrames) {
          for (const key of ["A", "START"]) nes.buttonUp(1, emulator.Controller["BUTTON_" + key]);
        }
        runFrame();
        if (pixelViper && nes.cpu.mem[0x06] === 2 && ++gameOverFrames === 3) {
          requestAnimationFrame(() => {
            if (round === current) finish(dialog.dataset.finished, true);
          });
        }
      };
      dialog.removeAttribute("data-fc-starting");
      libraryPanel.hidden = true;
      setPower(true);
      status.textContent = pixelViper ? dialog.dataset.steer : dialog.dataset.playing;
    } catch {
      if (round === current) finish(dialog.dataset.error);
    }
  }

  function sendKey(button, down) {
    if (!round?.browser || button.disabled) return;
    const key = round.controller["BUTTON_" + button.dataset.fcKey];
    const nes = round.browser.nes;
    if (down) nes.buttonDown(1, key);
    else nes.buttonUp(1, key);
  }

  for (const button of keys) {
    button.addEventListener("pointerdown", (event) => {
      button.setPointerCapture(event.pointerId);
      sendKey(button, true);
    });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      button.addEventListener(type, () => sendKey(button, false));
    }
    button.addEventListener("click", (event) => {
      if (event.detail !== 0) return;
      const current = round;
      sendKey(button, true);
      setTimeout(() => { if (round === current) sendKey(button, false); }, 85);
    });
  }

  door.addEventListener("click", () => {
    status.textContent = "";
    screen.hidden = true;
    dialog.showModal();
    updateBalance();
    renderProgress();
  });
  dialog.addEventListener("close", () => finish(""));
  document.addEventListener("arcade:progress", () => {
    updateBalance();
    renderProgress();
  });
  start.addEventListener("click", play);
};
