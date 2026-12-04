(() => {
  const browser = document.querySelector("[data-tag-browser]");
  if (!browser) return;

  const normalize = (value) => value.trim().normalize("NFKC").toLowerCase();
  const query = normalize(new URLSearchParams(location.search).get("tag") || "");
  if (!query) return;

  let shown = 0;
  for (const card of browser.querySelectorAll("[data-article-tags]")) {
    const tags = JSON.parse(card.dataset.articleTags) || [];
    card.hidden = !tags.some((tag) => normalize(tag) === query);
    if (!card.hidden) shown += 1;
  }
  for (const link of browser.querySelectorAll("[data-cloud-tag]")) {
    if (normalize(link.dataset.cloudTag) === query) {
      link.setAttribute("aria-current", "true");
      const group = link.closest("details");
      if (group) group.open = true;
    }
  }

  browser.querySelector("[data-tag-status]").textContent = shown ? browser.dataset.count.replace("%d", shown) : browser.dataset.empty;
  browser.querySelector("[data-tag-controls]").hidden = false;
})();
