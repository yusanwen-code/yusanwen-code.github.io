(() => {
  const panel = document.querySelector("[data-about-cube]");
  if (!panel) return;

  const stage = panel.querySelector("[data-cube-stage]");
  const solid = panel.querySelector("[data-cube-solid]");
  const faces = [...panel.querySelectorAll("[data-cube-face]")];
  const canvas = panel.querySelector("[data-cube-party]");
  const status = panel.querySelector("[data-cube-status]");
  const context = canvas.getContext("2d");
  const discovery = panel.querySelector("[data-cube-discovery]");
  const nextNote = panel.querySelector("[data-cube-next-note]");
  const notes = [...panel.querySelectorAll("[data-cube-note]")];
  const visited = new Set([0]);
  let noteIndex = 0;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const limit = 256;
  let side = 0;
  let pitch = 0;
  let drag;
  let suppressClick = false;
  let lastTap = -Infinity;
  let taps = 0;
  let cubes = [];
  let frame = 0;
  let timeout = 0;
  let previousTime = 0;
  let joined = false;
  let pointer;

  function drawOrientation(dx = 0, dy = 0) {
    solid.style.setProperty("--cube-yaw", `${-12 - side * 90 + dx}deg`);
    solid.style.setProperty("--cube-pitch", `${pitch * 90 - 9 + dy}deg`);
  }

  function flip(horizontal, vertical) {
    if (horizontal) {
      side += horizontal;
      pitch = 0;
    }
    if (vertical) {
      pitch = Math.max(-1, Math.min(1, pitch + vertical));
      // The top and bottom are independent of the last horizontal face.
      if (pitch) side = Math.round(side / 4) * 4;
    }
    const active = pitch ? (pitch === -1 ? 4 : 5) : ((side % 4) + 4) % 4;
    for (const [index, face] of faces.entries()) {
      face.inert = index !== active;
      face.toggleAttribute("data-face-lit", index === active);
    }
    visited.add(active);
    if (visited.size === faces.length && discovery.hidden) {
      discovery.hidden = false;
      status.textContent = panel.dataset.found;
    }
    drawOrientation();
  }

  function stopParty() {
    clearTimeout(timeout);
    cancelAnimationFrame(frame);
    frame = 0;
    previousTime = 0;
    cubes = [];
    canvas.hidden = true;
    solid.classList.remove("is-split");
    taps = 0;
    lastTap = -Infinity;
    joined = false;
    pointer = undefined;
    status.textContent = "";
  }

  function resize() {
    if (!context || canvas.hidden) return;
    const density = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(innerWidth * density);
    canvas.height = Math.round(innerHeight * density);
    context.setTransform(density, 0, 0, density, 0, 0);
  }

  function polygon(points, color) {
    context.beginPath();
    for (const [i, point] of points.entries()) {
      if (i) context.lineTo(...point);
      else context.moveTo(...point);
    }
    context.closePath();
    context.fillStyle = color;
    context.fill();
  }

  function paint(time) {
    const dt = previousTime ? Math.min((time - previousTime) / 1000, .035) : 0;
    previousTime = time;
    context.clearRect(0, 0, innerWidth, innerHeight);
    for (const cube of cubes) {
      const {size} = cube;
      if (pointer) {
        const dx = cube.x - pointer.x;
        const dy = cube.y - pointer.y;
        const distance = Math.hypot(dx, dy);
        if (distance > 0 && distance < 140) {
          const force = (1 - distance / 140) * 650 * dt;
          const cap = (velocity) => Math.max(-380, Math.min(380, velocity));
          cube.vx = cap(cube.vx + dx / distance * force);
          cube.vy = cap(cube.vy + dy / distance * force);
        }
      }
      cube.x += cube.vx * dt;
      cube.y += cube.vy * dt;
      if (cube.x < size || cube.x > innerWidth - size) {
        cube.x = Math.max(size, Math.min(innerWidth - size, cube.x));
        cube.vx *= -1;
      }
      if (cube.y < size || cube.y > innerHeight - size) {
        cube.y = Math.max(size, Math.min(innerHeight - size, cube.y));
        cube.vy *= -1;
      }
      const {x, y} = cube;
      polygon([[x, y-size],[x+size, y-size/2],[x, y],[x-size, y-size/2]], "#d7eff5");
      polygon([[x-size, y-size/2],[x, y],[x, y+size],[x-size, y+size/2]], "#60a9b8");
      polygon([[x, y],[x+size, y-size/2],[x+size, y+size/2],[x, y+size]], "#367584");
    }
    frame = motion.matches ? 0 : requestAnimationFrame(paint);
  }

  function split() {
    if (!context) return;
    const count = cubes.length ? Math.min(limit, cubes.length * 4) : 4;
    const rect = solid.getBoundingClientRect();
    const center = {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
    const parents = cubes.length ? cubes : [center];
    const size = Math.max(7, 28 / Math.pow(count / 4, .22));
    cubes = Array.from({length:count}, (_, i) => {
      const parent = parents[Math.floor(i * parents.length / count)];
      const angle = (i * 2.4) + Math.random() * .4;
      const speed = 110 + Math.random() * 150;
      const scatter = motion.matches ? 28 + i % 8 * 8 : 0;
      return {size, x:parent.x + Math.cos(angle) * scatter, y:parent.y + Math.sin(angle) * scatter,
        vx:Math.cos(angle) * speed, vy:Math.sin(angle) * speed};
    });
    if (!joined) {
      canvas.hidden = false;
      solid.classList.add("is-split");
      resize();
      joined = true;
    }
    status.textContent = panel.dataset.split.replace("%d", count);
    if (!frame) paint(performance.now());
    clearTimeout(timeout);
    timeout = setTimeout(stopParty, 6500);
  }

  function tap() {
    const now = performance.now();
    taps = now - lastTap < 400 ? taps + 1 : 1;
    lastTap = now;
    if (joined || taps >= 3) split();
  }

  nextNote.addEventListener("click", () => {
    notes[noteIndex].hidden = true;
    noteIndex = (noteIndex + 1) % notes.length;
    notes[noteIndex].hidden = false;
  });

  stage.addEventListener("click", () => {
    if (!suppressClick) tap();
    suppressClick = false;
  });

  stage.addEventListener("keydown", (event) => {
    const turns = {ArrowLeft:[-1,0], ArrowRight:[1,0], ArrowUp:[0,-1], ArrowDown:[0,1]};
    const step = turns[event.key];
    if (step) {
      event.preventDefault();
      flip(...step);
    } else if ((event.key === "Enter" || event.key === " ") && !event.repeat) {
      event.preventDefault();
      tap();
    }
  });

  stage.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    drag = {id:event.pointerId, x:event.clientX, y:event.clientY};
    stage.setPointerCapture(event.pointerId);
    solid.classList.add("is-dragging");
  });
  stage.addEventListener("pointermove", (event) => {
    if (!motion.matches && event.pointerType === "mouse") {
      const bounds = stage.getBoundingClientRect();
      stage.style.setProperty("--light-x", `${(event.clientX - bounds.left) / bounds.width * 100}%`);
      stage.style.setProperty("--light-y", `${(event.clientY - bounds.top) / bounds.height * 100}%`);
    }
    if (event.pointerId !== drag?.id) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    const offset = (distance) => Math.max(-65, Math.min(65, distance * .45));
    if (Math.abs(dx) > Math.abs(dy)) drawOrientation(offset(dx), 0);
    else drawOrientation(0, -offset(dy));
  });
  function finish(event) {
    if (event.pointerId !== drag?.id) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    drag = undefined;
    solid.classList.remove("is-dragging");
    suppressClick = event.type !== "pointerup" || Math.max(Math.abs(dx), Math.abs(dy)) > 12;
    if (event.type === "pointerup" && Math.max(Math.abs(dx), Math.abs(dy)) > 36) {
      if (Math.abs(dx) > Math.abs(dy)) flip(-Math.sign(dx), 0);
      else flip(0, -Math.sign(dy));
    } else drawOrientation();
  }
  stage.addEventListener("pointerup", finish);
  stage.addEventListener("pointercancel", finish);
  stage.addEventListener("pointerleave", () => {
    stage.style.removeProperty("--light-x");
    stage.style.removeProperty("--light-y");
  });
  addEventListener("pointermove", (event) => {
    if (joined && !motion.matches) pointer = {x:event.clientX, y:event.clientY};
  }, {passive:true});
  addEventListener("resize", resize);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && joined) stopParty();
  });
})();
