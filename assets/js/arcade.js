(() => {
  const japanese = document.documentElement.lang.startsWith("ja");
  const WORLDS = [
    {
      id: "meadow",
      code: "01",
      name: (japanese ? "青空" : "晴空"),
      subtitle: (japanese ? "青空 / 洞窟 / 星空" : "晴空 / 洞窟 / 星夜"),
      swatches: ["oklch(81% 0.11 230)", "oklch(56% 0.22 27)", "oklch(81% 0.165 86)"]
    },
    {
      id: "breezy",
      code: "02",
      name: (japanese ? "そよ風" : "清风"),
      subtitle: (japanese ? "和紙に線画 · シンプルな読書" : "和纸白描 · 极简阅读"),
      swatches: ["oklch(97.5% 0.008 85)", "oklch(54% 0.06 168)", "oklch(52% 0.17 26)"]
    },
    {
      id: "blackhole",
      code: "03",
      name: (japanese ? "ブラックホール" : "黑洞"),
      subtitle: (japanese ? "深宇宙 · 重力マップ" : "瑞士深空 · 引力图谱"),
      swatches: ["oklch(13% 0.012 255)", "oklch(76% 0.14 72)", "oklch(92% 0.008 245)"]
    }
  ];

  const MARIO_SUBS = [
    { id: "overworld", label: (japanese ? "青空の草原" : "晴空草原") },
    { id: "underground", label: (japanese ? "地下洞窟" : "地下洞窟") },
    { id: "starlight", label: (japanese ? "星空の城" : "星夜城堡") }
  ];

  const { preference, sound: Sound, getWorldByBeijingHour } = window.arcadeWorld;
  const articleDialog = document.getElementById("readerModal");
  const ARTICLES = [...document.querySelectorAll("[data-article]")].map((row) => ({
    id: row.dataset.article,
    idx: row.dataset.idx,
    row,
    link: row.querySelector("[data-open-article]"),
    reaction: row.querySelector("[data-like-article]"),
    likes: 0,
    folded: false,
    resonated: false,
  }));
  const state = {
    world: preference.getItem("yyl_world") || "meadow",
    meadowSub: preference.getItem("yyl_sub_meadow") || "overworld",
    autoTime: preference.getItem("yyl_auto_time") === "on",
    drawerOpen: false,
    avatarClicks: [],
    nameClicked: new Set(),
    starClicks: 0,
    activeArticleId: null
  };

  if (!WORLDS.some((w) => w.id === state.world)) state.world = "meadow";

  function spawnFx(x, y, html) {
    const el = document.createElement("div");
    el.className = "fx-particle";
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    el.innerHTML = html;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 860);
  }

  const progressKey = "yyl_arcade_progress";
  const historyLimit = 20;
  const roundCost = 10;
  const coinCount = document.getElementById("meadowCoinCount");
  let storedProgress = preference.getItem(progressKey);
  let progress = readProgress(storedProgress);
  let storageError = false;

  function validCount(value) {
    return Number.isSafeInteger(value) && value >= 0;
  }

  function readProgress(raw) {
    let data;
    try { data = JSON.parse(raw); } catch { /* Invalid saves use the previous balance. */ }
    const legacyCoins = Number(preference.getItem("yyl_fc_coins"));
    const history = Array.isArray(data?.history) ? data.history.filter((entry) =>
      validCount(entry?.score) && validCount(entry?.at) && entry.at <= 8.64e15
    ).slice(0, historyLimit) : [];
    return {
      saving: data?.saving === true,
      coins: validCount(data?.coins) ? data.coins : (validCount(legacyCoins) ? legacyCoins : 0),
      best: Math.max(validCount(data?.best) ? data.best : 0, ...history.map((entry) => entry.score)),
      history,
    };
  }

  function syncProgress() {
    const raw = preference.getItem(progressKey);
    if (raw === storedProgress) return false;
    storedProgress = raw;
    progress = readProgress(raw);
    storageError = false;
    return true;
  }

  function saveProgress() {
    const raw = JSON.stringify(progress);
    preference.setItem(progressKey, raw);
    storageError = preference.getItem(progressKey) !== raw;
    if (storageError) progress.saving = false;
    else storedProgress = raw;
  }

  function renderProgress() {
    coinCount.textContent = String(progress.coins).padStart(2, "0");
    document.dispatchEvent(new Event("arcade:progress"));
  }

  function updateProgress(update, savePreference = false) {
    function commit() {
      const synced = syncProgress();
      const changed = update();
      if (changed && (progress.saving || savePreference)) saveProgress();
      if (changed || synced) renderProgress();
      return changed;
    }
    return navigator.locks ? navigator.locks.request(progressKey, commit) : Promise.resolve(commit());
  }

  function changeCoins(amount, allowed = () => true) {
    return updateProgress(() => {
      const next = progress.coins + amount;
      if (!allowed() || !validCount(next)) return false;
      progress.coins = next;
      return true;
    });
  }

  function recordScore(score) {
    const entry = { score, at: Date.now() };
    return updateProgress(() => {
      progress.best = Math.max(progress.best, score);
      progress.history = [entry, ...progress.history].slice(0, historyLimit);
      return true;
    });
  }

  window.addEventListener("storage", (event) => {
    if ((event.key === progressKey || event.key === null) && syncProgress()) renderProgress();
  });
  renderProgress();
  window.arcadeWorld.connectFC({
    cost: roundCost,
    balance: () => progress.coins,
    spend: (allowed) => changeCoins(-roundCost, allowed),
    refund: () => changeCoins(roundCost),
    progress: () => ({ ...progress, storageError }),
    setSaving: (enabled) => updateProgress(() => {
      progress.saving = enabled;
      return true;
    }, true),
  });
  window.arcadeWorld.connectRunner({ awardCoin: () => changeCoins(1), recordScore });

  async function addMeadowCoins(amount, x, y, label = "") {
    const prevTens = Math.floor(progress.coins / roundCost);
    await changeCoins(amount);
    const newTens = Math.floor(progress.coins / roundCost);

    if (typeof x === "number" && typeof y === "number") {
      spawnFx(
        x,
        y,
        `<div class="flex items-center gap-1 font-pixel text-[10px]">
          <svg class="w-4 h-4 coin-spin" viewBox="0 0 24 24">
            <ellipse cx="12" cy="12" rx="8" ry="10" fill="var(--accent-alt)" stroke="var(--border-strong)" stroke-width="2" />
            <rect x="10.5" y="7" width="3" height="10" rx="1" fill="var(--accent-alt-deep)" />
          </svg>
          ${label ? `<span style="color: var(--ink-primary);">${label}</span>` : ""}
        </div>`
      );
    }

    if (newTens > prevTens) {
      setTimeout(() => {
        Sound.oneUp();
        spawnFx(
          typeof x === "number" ? x : window.innerWidth / 2,
          typeof y === "number" ? Math.max(70, y - 22) : 110,
          `<span class="px-2 py-0.5 rounded-full font-pixel text-[10px] border" style="background: var(--accent-green); color: oklch(98% 0.005 150); border-color: var(--border-strong);">1-UP</span>`
        );
      }, 180);
    }
  }

  function triggerBump(el) {
    if (!el) return;
    el.classList.remove("anim-bump");
    void el.offsetWidth;
    el.classList.add("anim-bump");
  }

  function applyWorld(worldId, { playSound = true } = {}) {
    const w = WORLDS.find((x) => x.id === worldId) || WORLDS[0];
    state.world = w.id;
    preference.setItem("yyl_world", w.id);
    document.body.setAttribute("data-world", w.id);
    document.body.dataset.sub = w.id === "meadow" ? state.meadowSub : "";

    document.getElementById("brandCode").textContent = w.code;
    document.getElementById("triggerCode").textContent = w.code;
    document.getElementById("triggerName").textContent = w.name;
    document.getElementById("drawerChannelTag").textContent = `${w.code} / 03`;
    document.getElementById("triggerSwatches").innerHTML = w.swatches
      .map((c) => `<span class="w-1.5 h-3 rounded-[1px] border" style="background:${c}; border-color: var(--border-strong);"></span>`)
      .join("");

    // Adapt the main content width to the selected world.
    const main = document.getElementById("mainContent");
    const narrow = w.id === "breezy";
    main.className = narrow
      ? "max-w-[70ch] mx-auto px-4 sm:px-6 py-16 space-y-20"
      : "max-w-4xl mx-auto px-4 sm:px-6 py-16 space-y-20";

    if (playSound) Sound.worldSwitch(w.id);
    renderSwitcher();
    renderArticles();
    if (state.activeArticleId) renderModalFooter();
  }

  function renderSwitcher() {
    const list = document.getElementById("worldSlotList");
    list.innerHTML = WORLDS.map((w) => {
      const active = w.id === state.world;
      return `
        <button type="button" aria-pressed="${active}" data-wid="${w.id}" class="world-slot">
          <div class="flex items-center gap-3 min-w-0">
            <span class="font-mono text-xs font-bold" style="color: ${active ? "var(--accent)" : "var(--ink-muted)"};">${w.code}</span>
            <div class="min-w-0">
              <div class="text-xs font-bold">${w.name}</div>
              <div class="text-[11px] truncate" style="color: var(--ink-muted);">${w.subtitle}</div>
            </div>
          </div>
          <span class="inline-flex items-center gap-0.5 shrink-0" aria-hidden="true">
            ${w.swatches.map((c) => `<span class="w-2 h-3.5 rounded-[1px] border" style="background:${c}; border-color: var(--border-hairline);"></span>`).join("")}
          </span>
        </button>
      `;
    }).join("");

    list.querySelectorAll("[data-wid]").forEach((b) => {
      b.addEventListener("click", () => {
        if (state.autoTime) setAutoTime(false);
        applyWorld(b.getAttribute("data-wid"), { playSound: true });
        setDrawer(false);
      });
    });

    const subRow = document.getElementById("meadowSubRow");
    const subPills = document.getElementById("meadowSubPills");
    if (state.world === "meadow") {
      subRow.classList.remove("hidden");
      subPills.innerHTML = MARIO_SUBS.map((s) => `
        <button type="button" data-sub="${s.id}" class="px-2 py-0.5 text-[11px] rounded-md border cursor-pointer" style="border-color: ${state.meadowSub === s.id ? "var(--accent)" : "var(--border-hairline)"}; color: ${state.meadowSub === s.id ? "var(--accent)" : "var(--ink-secondary)"}; background: var(--bg-surface);">
          ${s.label}
        </button>
      `).join("");
      subPills.querySelectorAll("[data-sub]").forEach((b) => {
        b.addEventListener("click", () => {
          state.meadowSub = b.getAttribute("data-sub");
          preference.setItem("yyl_sub_meadow", state.meadowSub);
          document.body.setAttribute("data-sub", state.meadowSub);
          renderSwitcher();
        });
      });
    } else {
      subRow.classList.add("hidden");
    }
  }

  function setDrawer(open) {
    state.drawerOpen = open;
    document.getElementById("switcherDrawer").classList.toggle("is-open", open);
    document.getElementById("switcherTrigger").setAttribute("aria-expanded", String(open));
  }

  function setAutoTime(on) {
    state.autoTime = on;
    preference.setItem("yyl_auto_time", on ? "on" : "off");
    document.getElementById("autoTimeBtn").setAttribute("aria-pressed", String(on));
    if (on) applyWorld(getWorldByBeijingHour(), { playSound: true });
  }

  document.getElementById("switcherTrigger").addEventListener("click", (e) => {
    e.stopPropagation();
    setDrawer(!state.drawerOpen);
  });

  document.getElementById("quickCycleBtn").addEventListener("click", () => {
    if (state.autoTime) setAutoTime(false);
    const idx = WORLDS.findIndex((w) => w.id === state.world);
    applyWorld(WORLDS[(idx + 1) % WORLDS.length].id, { playSound: true });
  });

  document.getElementById("autoTimeBtn").addEventListener("click", () => setAutoTime(!state.autoTime));

  document.addEventListener("click", (e) => {
    const drawer = document.getElementById("switcherDrawer");
    const trig = document.getElementById("switcherTrigger");
    if (state.drawerOpen && !drawer.contains(e.target) && !trig.contains(e.target)) setDrawer(false);
  });

  function renderArticles() {
    for (const article of ARTICLES) {
      const button = article.reaction;
      button.className = state.world === "meadow" ? "q-like-btn" :
        state.world === "breezy" ? "dog-ear-btn ctrl-btn px-2.5 py-1 text-xs" : "ctrl-btn px-2.5 py-1";
      button.innerHTML = state.world === "meadow" ?
        `<span class="q-tile">✦</span><span class="text-xs font-mono font-bold">${article.likes}</span>` :
        state.world === "breezy" ?
          `<span>${article.folded ? (japanese ? "しおり済み" : "已折角") : (japanese ? "しおり" : "折角")}</span><span class="dog-ear-fold ${article.folded ? "is-folded" : ""}"></span>` :
          article.resonated ? "◉" : "◎";
      if (state.world === "meadow") button.removeAttribute("aria-pressed");
      else button.setAttribute("aria-pressed", String(state.world === "breezy" ? article.folded : article.resonated));
    }
  }

  function openModal(article) {
    state.activeArticleId = article.id;
    document.getElementById("modalMeta").textContent = article.row.querySelector(".arcade-meta").textContent;
    document.getElementById("modalTitle").textContent = article.link.textContent;
    document.getElementById("modalArticleLink").href = article.link.href;
    document.getElementById("modalBody").replaceChildren(article.row.querySelector("template").content.cloneNode(true));
    renderModalFooter();
    articleDialog.showModal();
    document.body.style.overflow = "hidden";
  }

  for (const article of ARTICLES) {
    article.link.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      openModal(article);
    });
    const button = article.reaction;
    button.hidden = false;
    button.addEventListener("click", () => {
      if (state.world === "meadow") {
        article.likes += 1;
        Sound.coin();
        const rect = button.getBoundingClientRect();
        addMeadowCoins(1, rect.left + rect.width / 2, rect.top);
        triggerBump(button);
      } else if (state.world === "breezy") {
        article.folded = !article.folded;
        Sound.paperRustle();
      } else {
        article.resonated = !article.resonated;
        Sound.sonarPing();
      }
      renderArticles();
    });
  }

  function renderModalFooter() {
    const a = ARTICLES.find((x) => x.id === state.activeArticleId);
    const footer = document.getElementById("modalFooter");
    if (!a || !footer) return;

    if (state.world === "meadow") {
      footer.innerHTML = `
        <button id="modalMeadowLikeBtn" type="button" class="q-like-btn">
          <span class="q-tile">?</span>
          <span class="text-xs font-mono font-bold">${a.likes}</span>
        </button>
        <button id="modalFlagBtn" type="button" class="bg-transparent border-0 p-0 cursor-pointer" aria-label="${japanese ? "旗ざお" : "旗杆"}">
          <svg class="w-11 h-14 overflow-visible" viewBox="0 0 48 64">
            <rect x="20" y="56" width="16" height="8" rx="1.5" fill="var(--earth-bg)" stroke="var(--border-strong)" stroke-width="2" />
            <line x1="28" y1="8" x2="28" y2="56" stroke="var(--border-strong)" stroke-width="3" />
            <circle cx="28" cy="7" r="4" fill="var(--accent-alt)" stroke="var(--border-strong)" stroke-width="1.8" />
            <g id="modalFlagBanner" class="modal-flag-banner">
              <polygon points="27,12 8,19 27,26" fill="var(--accent-green)" stroke="var(--border-strong)" stroke-width="1.8" />
            </g>
          </svg>
        </button>`;
      document.getElementById("modalMeadowLikeBtn").addEventListener("click", (e) => {
        a.likes += 1;
        Sound.coin();
        triggerBump(e.currentTarget);
        const r = e.currentTarget.getBoundingClientRect();
        addMeadowCoins(1, r.left + r.width / 2, r.top);
        renderArticles();
        renderModalFooter();
      });
      document.getElementById("modalFlagBtn").addEventListener("click", () => {
        const banner = document.getElementById("modalFlagBanner");
        if (banner && !banner.classList.contains("lowered")) {
          banner.classList.add("lowered");
          Sound.flagpole();
        }
      });
    } else if (state.world === "breezy") {
      footer.innerHTML = `
        <span class="text-xs" style="color: var(--ink-muted);">完</span>
        <button id="modalFoldBtn" type="button" class="px-2.5 py-1 text-xs border cursor-pointer" style="border-color: var(--border-hairline); color: ${a.folded ? "var(--accent-alt)" : "var(--ink-secondary)"};">
          ${a.folded ? (japanese ? "しおり済み" : "已折角") : (japanese ? "しおり" : "折角")}
        </button>`;
      document.getElementById("modalFoldBtn").addEventListener("click", () => {
        a.folded = !a.folded;
        Sound.paperRustle();
        renderArticles();
        renderModalFooter();
      });
    } else {
      footer.innerHTML = `
        <span class="text-xs font-mono" style="color: var(--ink-muted);">EOF // ${a.idx}</span>
        <button id="modalResBtn" type="button" class="bg-transparent border-0 font-mono text-sm cursor-pointer" style="color: ${a.resonated ? "var(--accent)" : "var(--ink-muted)"};">
          ${a.resonated ? "◉" : "◎"}
        </button>`;
      document.getElementById("modalResBtn").addEventListener("click", () => {
        a.resonated = !a.resonated;
        Sound.sonarPing();
        renderArticles();
        renderModalFooter();
      });
    }
  }

  document.getElementById("closeModalBtn").addEventListener("click", () => articleDialog.close());
  articleDialog.addEventListener("click", (event) => {
    if (event.target === articleDialog) articleDialog.close();
  });
  articleDialog.addEventListener("close", () => {
    document.body.style.overflow = "";
    state.activeArticleId = null;
  });

  const awakening = document.getElementById("avatarAwakening");
  const awakeningCaption = awakening.querySelector(".avatar-awakening__caption");
  let awakeningTimers = [];
  awakening.addEventListener("close", () => {
    awakeningTimers.forEach((timer) => clearTimeout(timer));
    awakeningTimers = [];
  });

  function awakenAvatar() {
    awakening.dataset.phase = "transform";
    awakeningCaption.textContent = "";
    awakening.showModal();
    Sound.avatarTransform();
    awakeningTimers = [
      setTimeout(() => {
        awakening.dataset.phase = "reveal";
        awakeningCaption.textContent = awakeningCaption.dataset.reveal;
      }, 690),
      setTimeout(() => { awakeningCaption.textContent = awakeningCaption.dataset.vow; }, 2200),
      setTimeout(() => {
        awakening.dataset.phase = "flight";
        awakeningCaption.textContent = "";
        Sound.avatarTakeoff();
      }, 4370),
      setTimeout(() => awakening.close(), 5400),
    ];
  }

  // Three quick avatar taps trigger the scene and keep the coin bonus.
  document.getElementById("meadowAvatarBtn").addEventListener("click", (e) => {
    const btn = e.currentTarget;
    triggerBump(btn);
    const r = btn.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + 4;

    const now = Date.now();
    state.avatarClicks = state.avatarClicks.filter((t) => now - t < 2400);
    state.avatarClicks.push(now);

    if (state.avatarClicks.length === 3) {
      state.avatarClicks = [];
      addMeadowCoins(2, cx, cy, "BONUS");
      awakenAvatar();
    } else {
      Sound.coin();
      addMeadowCoins(1, cx, cy);
    }
  });

  // Name chars bounce with rising notes; all 3 drops bonus coin
  document.querySelectorAll(".meadow-char").forEach((ch) => {
    ch.tabIndex = 0;
    ch.setAttribute("role", "button");
    ch.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      ch.click();
    });
    ch.addEventListener("click", () => {
      const idx = Number(ch.getAttribute("data-idx"));
      triggerBump(ch);
      Sound.note(idx);
      state.nameClicked.add(idx);
      if (state.nameClicked.size === 3) {
        state.nameClicked.clear();
        const r = ch.getBoundingClientRect();
        setTimeout(() => {
          Sound.coin();
          addMeadowCoins(1, r.left + r.width / 2, r.top);
        }, 120);
      }
    });
  });

  // Hero star 3 clicks -> 3 coins + tiny status bubble
  document.getElementById("meadowStarBtn").addEventListener("click", (e) => {
    state.starClicks += 1;
    triggerBump(e.currentTarget);
    const r = e.currentTarget.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    if (state.starClicks % 3 === 0) {
      Sound.star();
      for (let i = 0; i < 3; i++) {
        setTimeout(() => addMeadowCoins(1, cx + (i - 1) * 22, r.top, i === 1 ? "★" : ""), i * 85);
      }
    } else {
      Sound.coin();
      addMeadowCoins(1, cx, r.top);
    }
  });

  // Draggable sticky notes & underneath collectible coins
  document.querySelectorAll(".draggable-note").forEach((note) => {
    let drag = false, sx = 0, sy = 0, cx = 0, cy = 0;
    note.addEventListener("pointerdown", (e) => {
      drag = true;
      note.classList.add("is-dragging");
      sx = e.clientX - cx;
      sy = e.clientY - cy;
      note.setPointerCapture?.(e.pointerId);
    });
    note.addEventListener("pointermove", (e) => {
      if (!drag) return;
      cx = e.clientX - sx;
      cy = e.clientY - sy;
      note.style.transform = `translate3d(${cx}px, ${cy}px, 0)`;
    });
    const end = (e) => {
      if (!drag) return;
      drag = false;
      note.classList.remove("is-dragging");
      note.releasePointerCapture?.(e.pointerId);
    };
    note.addEventListener("pointerup", end);
    note.addEventListener("pointercancel", end);
  });

  document.querySelectorAll(".note-coin-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      Sound.coin();
      triggerBump(btn);
      const r = btn.getBoundingClientRect();
      addMeadowCoins(1, r.left + r.width / 2, r.top);
    });
  });

  const cloudCharm = document.getElementById("cloudCharm");
  const charmPhrase = document.getElementById("cloudCharmPhrase");
  const cloudCharms = [
    { phrase: (japanese ? "厄よけ" : "水逆退散"), kind: "ward" },
    { phrase: (japanese ? "金運上昇" : "今日必发大财"), kind: "fortune" },
    { phrase: (japanese ? "幸運到来" : "好运加身"), kind: "fortune" },
    { phrase: (japanese ? "万事順調" : "诸事皆顺"), kind: "ward" },
    { phrase: (japanese ? "ひらめきの予感" : "灵感爆棚"), kind: "spark" },
    { phrase: (japanese ? "いいことが起きそう" : "好事马上发生"), kind: "spark" },
  ];
  let lastCharm;
  let charmTimer;
  cloudCharm.addEventListener("close", () => clearTimeout(charmTimer));

  function revealCloudCharm() {
    if (cloudCharm.open || awakening.open) return;
    const choices = cloudCharms.filter((charm) => charm !== lastCharm);
    lastCharm = choices[Math.floor(Math.random() * choices.length)];
    charmPhrase.textContent = lastCharm.phrase;
    cloudCharm.dataset.kind = lastCharm.kind;
    cloudCharm.showModal();
    if (lastCharm.kind === "ward") Sound.singularityPulse();
    else Sound.flagpole();
    charmTimer = setTimeout(() => cloudCharm.close(), 3600);
  }

  // Each cloud reveals a charm after three quick taps.
  document.querySelectorAll(".meadow-cloud-btn").forEach((c) => {
    let taps = 0;
    let firstTap = 0;
    c.addEventListener("click", () => {
      c.classList.add("puff");
      Sound.note(2);
      setTimeout(() => c.classList.remove("puff"), 280);

      const now = performance.now();
      if (now - firstTap > 2000) taps = 0;
      if (taps === 0) firstTap = now;
      if (++taps === 3) {
        taps = 0;
        revealCloudCharm();
      }
    });
  });

  // Vermilion seal press + ink ripple + pentatonic chime
  document.getElementById("breezySealBtn").addEventListener("click", (e) => {
    const btn = e.currentTarget;
    btn.classList.remove("anim-seal-press");
    void btn.offsetWidth;
    btn.classList.add("anim-seal-press");
    Sound.pentatonic();

    const r = btn.getBoundingClientRect();
    const rip = document.createElement("div");
    rip.className = "ink-ripple-fx";
    rip.style.left = `${r.left + r.width / 2}px`;
    rip.style.top = `${r.top + r.height / 2}px`;
    document.body.appendChild(rip);
    setTimeout(() => rip.remove(), 780);
  });

  // Wind-chime sway + 6 drifting willow leaves/petals
  function triggerBreezeLeaves() {
    const chime = document.getElementById("breezyChimeBtn");
    chime.classList.remove("anim-chime-sway");
    void chime.offsetWidth;
    chime.classList.add("anim-chime-sway");
    Sound.pentatonic();

    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const r = chime.getBoundingClientRect();
    for (let i = 0; i < 6; i++) {
      setTimeout(() => {
        const leaf = document.createElement("div");
        leaf.className = "breezy-leaf";
        leaf.innerHTML = `<svg class="w-3.5 h-3.5" viewBox="0 0 16 16"><path d="M2 14 C3 6, 9 2, 14 2 C14 8, 10 13, 2 14 Z" fill="var(--accent)" opacity="0.65"/></svg>`;
        document.body.appendChild(leaf);

        const startX = r.left + (Math.random() - 0.5) * 80;
        const startY = r.top + 10;
        const driftX = -(140 + Math.random() * 220);
        const driftY = 180 + Math.random() * 220;
        const start = performance.now();
        const dur = 2400 + Math.random() * 900;

        function animateLeaf(now) {
          const p = (now - start) / dur;
          if (p >= 1) { leaf.remove(); return; }
          const ease = 1 - Math.pow(1 - p, 2);
          const x = startX + driftX * ease + Math.sin(p * 8) * 14;
          const y = startY + driftY * p;
          leaf.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${p * 260}deg)`;
          leaf.style.opacity = String(p < 0.15 ? p / 0.15 : Math.max(0, 1 - (p - 0.5) / 0.5));
          requestAnimationFrame(animateLeaf);
        }
        requestAnimationFrame(animateLeaf);
      }, i * 130);
    }
  }

  const breezyChimeBtn = document.getElementById("breezyChimeBtn");
  breezyChimeBtn.addEventListener("click", triggerBreezeLeaves);
  breezyChimeBtn.addEventListener("mouseenter", () => {
    breezyChimeBtn.classList.remove("anim-chime-sway");
    void breezyChimeBtn.offsetWidth;
    breezyChimeBtn.classList.add("anim-chime-sway");
  });

  const bhCanvas = document.getElementById("blackholeCanvas");
  const bhCtx = bhCanvas.getContext("2d");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const bhStars = Array.from({ length: 42 }, () => ({
    x: Math.random() * 260,
    y: Math.random() * 260,
    r: 0.6 + Math.random() * 0.9
  }));
  const bhState = { mx: 130, my: 130, active: false, angle: 0, spinDir: 1, speed: 0.008, waves: [] };
  const coordinates = document.getElementById("bhCoordinates");
  const dipper = [[29, 104], [52, 79], [77, 66], [103, 57], [127, 80], [167, 61], [151, 33]];
  let showConstellation = false;

  coordinates.addEventListener("click", () => {
    showConstellation = !showConstellation;
    coordinates.setAttribute("aria-pressed", String(showConstellation));
    Sound.sonarPing();
  });

  function drawConstellation() {
    bhCtx.strokeStyle = "oklch(81% 0.12 235 / 0.8)";
    bhCtx.fillStyle = "#d9f3ff";
    bhCtx.lineWidth = 1;
    bhCtx.beginPath();
    bhCtx.moveTo(...dipper[0]);
    for (const star of dipper.slice(1)) bhCtx.lineTo(...star);
    bhCtx.lineTo(...dipper[3]);
    bhCtx.stroke();
    for (const [x, y] of dipper) {
      bhCtx.beginPath();
      bhCtx.arc(x, y, 2.7, 0, Math.PI * 2);
      bhCtx.fill();
    }
  }

  bhCanvas.addEventListener("pointermove", (e) => {
    const r = bhCanvas.getBoundingClientRect();
    bhState.mx = e.clientX - r.left;
    bhState.my = e.clientY - r.top;
    bhState.active = true;
  });
  bhCanvas.addEventListener("pointerleave", () => { bhState.active = false; });

  bhCanvas.addEventListener("click", (e) => {
    const r = bhCanvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    if (Math.hypot(x - 130, y - 130) <= 38) {
      bhState.waves.push({ r: 24, alpha: 0.9 });
      Sound.singularityPulse();
    }
  });

  function toggleBhSpin() {
    bhState.spinDir *= -1;
    bhState.speed = bhState.speed === 0.008 ? 0.02 : 0.008;
    Sound.sonarPing();
  }
  bhCanvas.addEventListener("dblclick", toggleBhSpin);
  document.getElementById("bhFormulaBtn").addEventListener("click", toggleBhSpin);

  function drawBlackhole() {
    if (bhCtx && state.world === "blackhole") {
      bhCtx.clearRect(0, 0, 260, 260);
      const cx = 130, cy = 130;
      if (!reducedMotion.matches) bhState.angle += bhState.speed * bhState.spinDir;

      // Subtle coordinate crosshairs
      bhCtx.strokeStyle = "oklch(92% 0.008 245 / 0.1)";
      bhCtx.lineWidth = 0.7;
      bhCtx.beginPath();
      bhCtx.moveTo(cx, 12); bhCtx.lineTo(cx, 248);
      bhCtx.moveTo(12, cy); bhCtx.lineTo(248, cy);
      bhCtx.stroke();

      // Sparse pinpoint stars with gravitational lensing bend
      bhStars.forEach((s) => {
        let sx = s.x, sy = s.y;
        if (bhState.active) {
          const dx = sx - bhState.mx;
          const dy = sy - bhState.my;
          const d = Math.hypot(dx, dy);
          if (d < 70 && d > 4) {
            const push = (70 - d) * 0.12;
            sx += (dx / d) * push;
            sy += (dy / d) * push;
          }
        }
        if (Math.hypot(sx - cx, sy - cy) > 28) {
          bhCtx.fillStyle = "oklch(92% 0.008 245 / 0.55)";
          bhCtx.beginPath();
          bhCtx.arc(sx, sy, s.r, 0, Math.PI * 2);
          bhCtx.fill();
        }
      });

      // Thin accretion rings tilted slightly by cursor
      const tilt = -0.34 + (bhState.active ? (bhState.my - cy) * 0.0012 : 0);
      const shiftX = bhState.active ? (bhState.mx - cx) * 0.04 : 0;
      const shiftY = bhState.active ? (bhState.my - cy) * 0.04 : 0;

      for (let i = 1; i <= 5; i++) {
        const rx = 30 + i * 16;
        const ry = rx * 0.36;
        bhCtx.beginPath();
        bhCtx.ellipse(cx + shiftX * i * 0.2, cy + shiftY * i * 0.2, rx, ry, tilt, 0, Math.PI * 2);
        bhCtx.strokeStyle = i === 2 ? "oklch(76% 0.14 72 / 0.85)" : `oklch(92% 0.008 245 / ${0.26 - i * 0.035})`;
        bhCtx.lineWidth = i === 2 ? 1.3 : 0.75;
        bhCtx.stroke();

        // Orbiting telemetry dot
        const a = bhState.angle * (6 - i) * 0.5 + i;
        const ox = cx + shiftX * i * 0.2 + Math.cos(a) * rx * Math.cos(tilt) - Math.sin(a) * ry * Math.sin(tilt);
        const oy = cy + shiftY * i * 0.2 + Math.cos(a) * rx * Math.sin(tilt) + Math.sin(a) * ry * Math.cos(tilt);
        bhCtx.fillStyle = i === 2 ? "oklch(76% 0.14 72)" : "oklch(92% 0.008 245 / 0.5)";
        bhCtx.beginPath();
        bhCtx.arc(ox, oy, 1.4, 0, Math.PI * 2);
        bhCtx.fill();
      }

      // Expanding gravitational wave rings on singularity click
      bhState.waves = bhState.waves.filter((w) => w.alpha > 0.02);
      bhState.waves.forEach((w) => {
        w.r += 2.2;
        w.alpha *= 0.94;
        bhCtx.beginPath();
        bhCtx.arc(cx, cy, w.r, 0, Math.PI * 2);
        bhCtx.strokeStyle = `oklch(76% 0.14 72 / ${w.alpha})`;
        bhCtx.lineWidth = 1.1;
        bhCtx.stroke();
      });

      // Schwarzschild Event Horizon Core
      bhCtx.beginPath();
      bhCtx.arc(cx, cy, 24, 0, Math.PI * 2);
      bhCtx.fillStyle = "oklch(9% 0.01 255)";
      bhCtx.fill();
      bhCtx.strokeStyle = "oklch(76% 0.14 72 / 0.75)";
      bhCtx.lineWidth = 1.2;
      bhCtx.stroke();
      if (showConstellation) drawConstellation();
    }
    requestAnimationFrame(drawBlackhole);
  }
  requestAnimationFrame(drawBlackhole);

  const noticeBoard = document.getElementById("noticeBoard");
  document.getElementById("noticeBoardTrigger").addEventListener("click", () => {
    if (state.drawerOpen) setDrawer(false);
    noticeBoard.showModal();
  });
  noticeBoard.addEventListener("click", (event) => {
    if (event.target === noticeBoard) noticeBoard.close();
  });
  const noticeMessages = noticeBoard.querySelector("[data-notice-messages]");
  const noticePause = noticeBoard.querySelector("[data-notice-pause]");
  if (noticePause) {
    const messages = [...noticeMessages.children];
    let currentNote = 0;
    let rotating = !reducedMotion.matches;

    function moveNote(step) {
      messages[currentNote].hidden = true;
      currentNote = (currentNote + step + messages.length) % messages.length;
      messages[currentNote].hidden = false;
    }

    function setNoteRotation(on) {
      rotating = on;
      noticePause.textContent = on ? "Ⅱ" : "▶";
      noticePause.setAttribute("aria-label", on ? noticePause.dataset.pause : noticePause.dataset.resume);
      noticeMessages.setAttribute("aria-live", on ? "off" : "polite");
    }

    for (const [selector, step] of [["[data-notice-prev]", -1], ["[data-notice-next]", 1]]) {
      noticeBoard.querySelector(selector).addEventListener("click", () => {
        setNoteRotation(false);
        moveNote(step);
      });
    }
    noticePause.addEventListener("click", () => setNoteRotation(!rotating));
    setNoteRotation(rotating);
    setInterval(() => {
      if (!rotating || !noticeBoard.open || document.hidden || noticeMessages.parentElement.matches(":hover, :focus-within")) return;
      moveNote(1);
    }, 6500);
  }

  function syncSoundUi() {
    const on = Sound.isEnabled();
    document.getElementById("soundToggleBtn").setAttribute("aria-pressed", String(on));
    document.getElementById("soundDot").style.backgroundColor = on ? "var(--accent)" : "var(--ink-muted)";
    document.getElementById("soundLabel").textContent = on ? (japanese ? "効果音" : "音效") : (japanese ? "消音" : "静音");
  }
  document.getElementById("soundToggleBtn").addEventListener("click", () => {
    Sound.toggle();
    syncSoundUi();
  });

  window.addEventListener("keydown", (e) => {
    if (cloudCharm.open || awakening.open || noticeBoard.open) return;
    if (e.target && ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) return;
    if (e.key === "Escape") {
      if (state.drawerOpen) setDrawer(false);
      return;
    }
    if (articleDialog.open || document.getElementById("fcArcade").open || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    if (e.key.toLowerCase() === "t") {
      e.preventDefault();
      setDrawer(!state.drawerOpen);
      return;
    }
    if (["1", "2", "3"].includes(e.key)) {
      if (state.autoTime) setAutoTime(false);
      applyWorld(WORLDS[Number(e.key) - 1].id, { playSound: true });
    }
  });

  function updateClock() {
    const el = document.getElementById("beijingClock");
    if (!el) return;
    try {
      el.textContent = new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false
      }).format(new Date());
    } catch {
      el.textContent = new Date().toTimeString().slice(0, 8);
    }
  }

  // Boot
  updateClock();
  setInterval(() => {
    updateClock();
    if (state.autoTime && state.world !== getWorldByBeijingHour()) {
      applyWorld(getWorldByBeijingHour(), { playSound: false });
    }
  }, 1000);
  syncSoundUi();
  document.getElementById("autoTimeBtn").setAttribute("aria-pressed", String(state.autoTime));
  if (state.autoTime) {
    applyWorld(getWorldByBeijingHour(), { playSound: false });
  } else {
    applyWorld(state.world, { playSound: false });
  }

})();
