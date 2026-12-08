(function () {
  "use strict";

  let cache = null;
  let activeIndex = 0;
  let currentMatches = [];

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function highlight(text, terms) {
    let out = escapeHtml(text);
    terms.forEach((term) => {
      if (!term) return;
      const safe = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(new RegExp(`(${safe})`, "gi"), "<mark>$1</mark>");
    });
    return out;
  }

  function buildModal() {
    let modal = document.getElementById("blog-search-modal");
    if (modal) return modal;

    const lang = (document.documentElement.lang || "zh").toLowerCase();
    const isEn = lang.startsWith("en");
    const isJa = lang.startsWith("ja");
    const placeholder = isEn
      ? "Search articles by title, tag, or keyword..."
      : isJa
      ? "タイトル・タグ・キーワードで記事を検索..."
      : "搜索文章标题、标签或关键词...";

    modal = document.createElement("div");
    modal.id = "blog-search-modal";
    modal.className = "blog-search-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", isEn ? "Search articles" : "搜索文章");

    modal.innerHTML = `
      <div class="blog-search-panel">
        <div class="blog-search-bar">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          <input class="blog-search-input" id="blog-search-input" type="search" autocomplete="off" placeholder="${placeholder}" />
          <button class="blog-search-close" id="blog-search-close" type="button">ESC</button>
        </div>
        <div class="blog-search-meta">
          <span id="blog-search-count"></span>
          <span>↑↓ · Enter</span>
        </div>
        <div class="blog-search-results" id="blog-search-results"></div>
      </div>
    `;
    document.body.appendChild(modal);
    return modal;
  }

  function scoreItem(item, terms) {
    const title = (item.title || "").toLowerCase();
    const tags = (item.tags || []).join(" ").toLowerCase();
    const cats = (item.categories || []).join(" ").toLowerCase();
    const desc = (item.description || "").toLowerCase();
    const content = (item.content || "").toLowerCase();
    let score = 0;

    for (const term of terms) {
      let matched = false;
      if (title.includes(term)) { score += 12; matched = true; }
      if (tags.includes(term) || cats.includes(term)) { score += 8; matched = true; }
      if (desc.includes(term)) { score += 5; matched = true; }
      if (content.includes(term)) { score += 2; matched = true; }
      if (!matched) return 0;
    }
    return score;
  }

  document.addEventListener("DOMContentLoaded", () => {
    const trigger = document.getElementById("blog-search-open");
    if (!trigger) return;

    const indexUrl = trigger.getAttribute("data-search-index") || "/index.json";
    const modal = buildModal();
    const input = modal.querySelector("#blog-search-input");
    const closeBtn = modal.querySelector("#blog-search-close");
    const resultsEl = modal.querySelector("#blog-search-results");
    const countEl = modal.querySelector("#blog-search-count");

    const lang = (document.documentElement.lang || "zh").toLowerCase();
    const isEn = lang.startsWith("en");

    async function ensureData() {
      if (cache) return cache;
      try {
        const res = await fetch(indexUrl);
        if (!res.ok) throw new Error("index fetch failed");
        cache = await res.json();
      } catch (_) {
        cache = [];
      }
      return cache;
    }

    function render(query) {
      const q = (query || "").trim();
      const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
      const list = cache || [];

      if (!terms.length) {
        currentMatches = list.slice(0, 8);
        countEl.textContent = isEn
          ? `Recent ${currentMatches.length} of ${list.length} articles`
          : `共 ${list.length} 篇文章 · 最新 ${currentMatches.length} 篇`;
      } else {
        currentMatches = list
          .map((item) => ({ item, score: scoreItem(item, terms) }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, 20)
          .map((x) => x.item);
        countEl.textContent = isEn
          ? `${currentMatches.length} matches`
          : `找到 ${currentMatches.length} 篇相关文章`;
      }

      activeIndex = 0;

      if (!currentMatches.length) {
        resultsEl.innerHTML = `<div class="blog-search-empty">${
          isEn ? "No matching articles found." : "没有找到匹配的文章，换个关键词试试。"
        }</div>`;
        return;
      }

      resultsEl.innerHTML = currentMatches
        .map((item, idx) => {
          const tagsHtml = (item.tags || [])
            .slice(0, 4)
            .map((t) => `<span>${highlight(t, terms)}</span>`)
            .join("");
          const snippet = item.description || item.content || "";
          return `
            <a class="blog-search-item ${idx === 0 ? "is-active" : ""}" href="${escapeHtml(item.url)}" data-idx="${idx}">
              <div class="blog-search-item__top">
                <span class="blog-search-item__title">${highlight(item.title, terms)}</span>
                <span class="blog-search-item__date">${escapeHtml(item.date)}</span>
              </div>
              <div class="blog-search-item__excerpt">${highlight(snippet, terms)}</div>
              ${tagsHtml ? `<div class="blog-search-item__tags">${tagsHtml}</div>` : ""}
            </a>`;
        })
        .join("");
    }

    function updateActive(nextIdx) {
      const nodes = resultsEl.querySelectorAll(".blog-search-item");
      if (!nodes.length) return;
      activeIndex = (nextIdx + nodes.length) % nodes.length;
      nodes.forEach((n, i) => n.classList.toggle("is-active", i === activeIndex));
      nodes[activeIndex].scrollIntoView({ block: "nearest" });
    }

    async function openModal() {
      modal.classList.add("is-open");
      document.body.style.overflow = "hidden";
      input.focus();
      await ensureData();
      render(input.value);
    }

    function closeModal() {
      modal.classList.remove("is-open");
      document.body.style.overflow = "";
    }

    trigger.addEventListener("click", openModal);
    closeBtn.addEventListener("click", closeModal);
    modal.addEventListener("click", (e) => {
      if (e.target === modal) closeModal();
    });

    input.addEventListener("input", () => render(input.value));

    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        updateActive(activeIndex + 1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        updateActive(activeIndex - 1);
      } else if (e.key === "Enter" && currentMatches[activeIndex]) {
        e.preventDefault();
        window.location.href = currentMatches[activeIndex].url;
      }
    });

    document.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (modal.classList.contains("is-open")) closeModal();
        else openModal();
      } else if (
        e.key === "/" &&
        !modal.classList.contains("is-open") &&
        !/input|textarea|select/i.test((document.activeElement && document.activeElement.tagName) || "")
      ) {
        e.preventDefault();
        openModal();
      } else if (e.key === "Escape" && modal.classList.contains("is-open")) {
        closeModal();
      }
    });
  });
})();
