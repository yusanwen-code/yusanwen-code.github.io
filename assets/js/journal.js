const clock = document.querySelector("[data-journal-clock]");
const clockTime = clock.querySelector("time");
const beijingTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function updateClock() {
  const now = new Date();
  clockTime.dateTime = now.toISOString();
  clockTime.textContent = beijingTime.format(now);
}

updateClock();
clock.hidden = false;
setInterval(updateClock, 1_000);

const cover = document.querySelector(".journal-cover");
const dragHint = document.querySelector("[data-journal-drag-hint]");
const desktopNotes = matchMedia("(min-width: 901px)");

dragHint.hidden = false;
for (const note of document.querySelectorAll("[data-journal-note]")) {
  let x = 0;
  let y = 0;
  let drag;

  note.addEventListener("pointerdown", (event) => {
    if (!desktopNotes.matches || !event.isPrimary || event.button !== 0) return;

    const bounds = cover.getBoundingClientRect();
    const card = note.getBoundingClientRect();
    drag = {
      startX: event.clientX - x,
      startY: event.clientY - y,
      minX: x + bounds.left + 12 - card.left,
      maxX: x + bounds.right - 12 - card.right,
      minY: y + bounds.top + 12 - card.top,
      maxY: y + bounds.bottom - 12 - card.bottom,
    };
    note.setPointerCapture(event.pointerId);
    note.classList.add("is-dragging");
  });

  note.addEventListener("pointermove", (event) => {
    if (!drag || !note.hasPointerCapture(event.pointerId)) return;

    x = Math.max(drag.minX, Math.min(drag.maxX, event.clientX - drag.startX));
    y = Math.max(drag.minY, Math.min(drag.maxY, event.clientY - drag.startY));
    note.style.translate = `${x}px ${y}px`;
  });

  note.addEventListener("lostpointercapture", () => {
    drag = undefined;
    note.classList.remove("is-dragging");
  });

  window.addEventListener("resize", () => {
    x = 0;
    y = 0;
    drag = undefined;
    note.style.removeProperty("translate");
    note.classList.remove("is-dragging");
  });
}
