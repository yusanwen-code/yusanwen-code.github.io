(() => {
  const panel = document.querySelector("[data-about-cube]");
  if (!panel) return;

  const stage = panel.querySelector("[data-cube-stage]");
  const solid = panel.querySelector("[data-cube-solid]");
  const gesture = panel.querySelector("[data-cube-gesture]");
  const scene = panel.querySelector("[data-cube-scene]");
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

  function attachField() {
    const art = panel.querySelector("[data-cube-field]");
    const ink = art.getContext("2d");
    if (!ink) return { aim() {}, turn() {}, refresh() {} };

    const colors = [[168,226,210], [121,240,255], [188,170,255], [250,187,127], [113,179,253], [234,237,145]];
    const segments = 88;
    const circle = Array.from({length:segments + 1}, (_, i) => {
      const angle = i / segments * Math.PI * 2;
      return [angle, Math.cos(angle), Math.sin(angle)];
    });
    let seed = 48271;
    function sample() {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    }
    const starColors = ["#b2d9ff", "#c5b9ff", "#ffd1b3", "#b0f2e1", "#ffb9da"];
    const stars = Array.from({length:430}, (_, i) => {
      const x = sample();
      const dust = i >= 220;
      const y = dust ? (1.05 - x * .9) + (sample() + sample() - 1) * .29 : sample();
      return {x, y, dust, depth:sample(), brightness:sample(), color:starColors[i % starColors.length]};
    });
    let width = 0, height = 0, centerX = 0, centerY = 0, radius = 0;
    let visible = false, request = 0, last = 0, pulseTime = -Infinity;
    let targetX = 0, targetY = 0, offsetX = 0, offsetY = 0;
    let color = colors[0].slice(), targetColor = colors[0];

    function draw(time) {
      if (!width || !height) return;
      const still = motion.matches;
      const phase = still ? 0 : time * .00036;
      const pulse = still ? 2 : (time - pulseTime) / 1050;
      const blend = still ? 1 : .11;
      offsetX += (targetX - offsetX) * blend;
      offsetY += (targetY - offsetY) * blend;
      for (let i = 0; i < color.length; i++) color[i] += (targetColor[i] - color[i]) * blend;
      const rgb = color.map(Math.round).join(",");
      const rotation = new DOMMatrixReadOnly(getComputedStyle(solid).transform);
      const yaw = Math.atan2(rotation.m31, rotation.m11) + 31 * Math.PI / 180;
      const pitch = Math.atan2(rotation.m23, rotation.m22) + 21 * Math.PI / 180;
      const bank = -.44 + Math.sin(yaw) * .51 - Math.sin(pitch) * .25;
      const tilt = .92 + Math.sin(pitch) * .39 + (1 - Math.cos(yaw)) * .16;
      const twist = Math.sin(yaw) * .67 + Math.sin(pitch) * .38;
      const cosBank = Math.cos(bank);
      const sinBank = Math.sin(bank);
      const focusX = centerX + radius * Math.sin(yaw) * .16;
      const focusY = centerY + radius * Math.sin(pitch) * .13;
      ink.clearRect(0, 0, width, height);
      for (const star of stars) {
        const drift = 7 + star.depth * 26;
        const x = (star.x * width + offsetX * drift + width) % width;
        const y = (star.y * height + offsetY * drift + height) % height;
        const scale = star.dust ? .35 : .5 + star.depth * .85;
        const twinkle = .88 + .12 * Math.cos(phase * 5 + star.x * 23);
        ink.globalAlpha = (star.dust ? .11 : .23 + star.brightness * .48) * twinkle;
        ink.fillStyle = star.color;
        ink.fillRect(x, y, scale, scale);
        if (!star.dust && star.brightness > .985) {
          ink.globalAlpha *= .45;
          ink.fillRect(x - 2, y + .35, 5, .55);
          ink.fillRect(x + .35, y - 2, .55, 5);
        }
      }
      ink.globalAlpha = 1;
      ink.save();
      ink.translate(focusX, focusY);
      ink.rotate(bank);
      ink.scale(1, tilt * .68);
      const glow = ink.createRadialGradient(0, 0, 0, 0, 0, radius);
      glow.addColorStop(0, `rgba(${rgb},.24)`);
      glow.addColorStop(.44, `rgba(${rgb},.12)`);
      glow.addColorStop(1, `rgba(${rgb},0)`);
      ink.fillStyle = glow;
      ink.fillRect(-radius, -radius, radius * 2, radius * 2);
      ink.restore();

      const left = focusX - radius * 1.3;
      const right = focusX + radius * 1.1;
      const bands = width < 700 ? 27 : 37;
      for (let i = 0; i < bands; i++) {
        const t = i / (bands - 1);
        const wave = Math.max(0, 1 - Math.abs(t - pulse) * 11);
        const fineLine = i % 7 === 0;
        const intensity = .09 + t * .24 + wave * .38;
        const line = ink.createLinearGradient(left, centerY + radius * .6, right, centerY - radius * .4);
        line.addColorStop(0, "transparent");
        line.addColorStop(.29, `rgba(${rgb},${intensity * .72})`);
        line.addColorStop(.58, `rgba(${rgb},${intensity})`);
        line.addColorStop(.82, `rgba(233,241,179,${intensity * (fineLine ? 1 : .38)})`);
        line.addColorStop(1, "transparent");

        ink.beginPath();
        for (const [angle, cosine, sine] of circle) {
          // Warp concentric paths through an oblique plane to form a folded ribbon.
          const flare = .95 + .17 * Math.sin(angle * 3 + phase + twist + t * 3.4);
          const x = cosine * radius * (.64 + t * .67) * flare;
          const y = (sine * radius * (.27 + t * .24)
            + radius * Math.sin(angle * 2 - phase - twist + t * 3.1) * (.08 + t * .11)) * tilt;
          const px = focusX + x * cosBank - y * sinBank + offsetX * (9 + t * 23);
          const py = focusY + x * sinBank + y * cosBank + offsetY * (9 + t * 23);
          ink.lineTo(px, py);
        }
        ink.strokeStyle = line;
        ink.lineWidth = fineLine ? 1.15 : .68;
        ink.stroke();
      }
    }

    function tick(time) {
      request = 0;
      if (!visible || document.hidden || motion.matches) return;
      if (time - last >= 30) {
        draw(time);
        last = time;
      }
      request = requestAnimationFrame(tick);
    }

    function updatePlayback() {
      if (visible && !document.hidden && !motion.matches) {
        if (!request) request = requestAnimationFrame(tick);
      } else {
        cancelAnimationFrame(request);
        request = 0;
        if (motion.matches) draw(0);
      }
    }

    function fit() {
      const bounds = scene.getBoundingClientRect();
      const anchor = stage.getBoundingClientRect();
      const density = Math.min(devicePixelRatio || 1, 1.6);
      width = bounds.width;
      height = bounds.height;
      centerX = anchor.left - bounds.left + anchor.width * .51;
      centerY = anchor.top - bounds.top + anchor.height * .50;
      radius = Math.min(width * .64, height * .80, solid.offsetWidth * 1.8);
      art.width = Math.round(width * density);
      art.height = Math.round(height * density);
      ink.setTransform(density, 0, 0, density, 0, 0);
      draw(performance.now());
    }

    new ResizeObserver(fit).observe(scene);
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      updatePlayback();
    }).observe(scene);
    document.addEventListener("visibilitychange", updatePlayback);
    motion.addEventListener("change", updatePlayback);

    return {
      aim(x, y) {
        targetX = x;
        targetY = y;
      },
      refresh() {
        if (motion.matches) draw(0);
      },
      turn(index) {
        targetColor = colors[index];
        pulseTime = performance.now();
        if (motion.matches) draw(0);
      }
    };
  }

  const field = attachField();

  function drawOrientation(dx = 0, dy = 0) {
    solid.style.setProperty("--cube-yaw", `${-31 - side * 90 + dx}deg`);
    solid.style.setProperty("--cube-pitch", `${pitch * 90 - 21 + dy}deg`);
    field.refresh();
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
    scene.dataset.channel = active;
    field.turn(active);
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

  stage.addEventListener("click", (event) => {
    if (!suppressClick && (joined || event.target === gesture)) tap();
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

  gesture.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    drag = {id:event.pointerId, x:event.clientX, y:event.clientY};
    gesture.setPointerCapture(event.pointerId);
    solid.classList.add("is-dragging");
  });
  stage.addEventListener("pointermove", (event) => {
    if (!motion.matches) {
      const bounds = stage.getBoundingClientRect();
      const x = (event.clientX - bounds.left) / bounds.width;
      const y = (event.clientY - bounds.top) / bounds.height;
      field.aim(x * 2 - 1, y * 2 - 1);
      solid.style.setProperty("--shine-x", `${x * 100}%`);
      solid.style.setProperty("--shine-y", `${y * 100}%`);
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
  gesture.addEventListener("lostpointercapture", finish);
  stage.addEventListener("pointerleave", () => {
    field.aim(0, 0);
    solid.style.removeProperty("--shine-x");
    solid.style.removeProperty("--shine-y");
  });
  addEventListener("pointermove", (event) => {
    if (joined && !motion.matches) pointer = {x:event.clientX, y:event.clientY};
  }, {passive:true});
  addEventListener("resize", resize);
  panel.addEventListener("about:hide", () => {
    if (joined) stopParty();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && joined) stopParty();
  });
})();
