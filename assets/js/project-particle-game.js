(() => {
  const game = document.querySelector("[data-particle-game]");
  if (!game) return;

  const sound = window.arcadeWorld.sound;
  const start = game.querySelector("[data-game-start]");
  const field = game.querySelector("[data-game-field]");
  const spark = game.querySelector("[data-game-spark]");
  const score = game.querySelector("[data-game-score]");
  const timer = game.querySelector("[data-game-time]");
  const canvas = field.querySelector("canvas");
  const ink = canvas.getContext("2d");
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const goal = 10;
  const duration = 20;
  let hits = 0;
  let deadline = 0;
  let tick = 0;
  let frame = 0;
  let flecks = [];

  function moveSpark() {
    spark.style.left = `${12 + Math.random() * 76}%`;
    spark.style.top = `${18 + Math.random() * 64}%`;
  }

  function paint() {
    ink.clearRect(0, 0, canvas.width, canvas.height);
    flecks = flecks.filter((p) => p.life > 0);
    for (const p of flecks) {
      p.x += p.dx;
      p.y += p.dy;
      p.dy += 0.08;
      p.life -= 0.045;
      ink.globalAlpha = Math.max(0, p.life);
      ink.fillStyle = p.color;
      ink.fillRect(p.x, p.y, 3, 3);
    }
    ink.globalAlpha = 1;
    frame = flecks.length ? requestAnimationFrame(paint) : 0;
  }

  function burst() {
    if (!ink || motion.matches) return;
    const {width, height} = field.getBoundingClientRect();
    if (canvas.width !== Math.round(width) || canvas.height !== Math.round(height)) {
      canvas.width = Math.round(width);
      canvas.height = Math.round(height);
      flecks = [];
    }
    const x = spark.offsetLeft;
    const y = spark.offsetTop;
    const colors = ["#b0f4da", "#6bd6ee", "#ffe69d"];
    for (let i = 0; i < 24; i += 1) {
      const angle = Math.random() * 2 * Math.PI;
      const speed = 1 + Math.random() * 5;
      flecks.push({x, y, dx: Math.cos(angle) * speed, dy: Math.sin(angle) * speed, life: 1, color: colors[i % 3]});
    }
    if (!frame) frame = requestAnimationFrame(paint);
  }

  function end(won) {
    clearInterval(tick);
    deadline = 0;
    const moveFocus = document.activeElement === spark;
    spark.hidden = true;
    start.textContent = game.dataset.replay;
    score.textContent = won ? game.dataset.win : game.dataset.timeout.replace("%d", hits);
    if (moveFocus) start.focus();
  }

  function updateTime() {
    const left = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
    timer.textContent = game.dataset.time.replace("%d", left);
    if (!left) end(false);
  }

  start.addEventListener("click", (event) => {
    clearInterval(tick);
    sound.jump();
    hits = 0;
    deadline = performance.now() + duration * 1000;
    score.textContent = game.dataset.score.replace("%d", 0);
    timer.textContent = game.dataset.time.replace("%d", duration);
    start.textContent = game.dataset.restart;
    moveSpark();
    spark.hidden = false;
    if (event.detail === 0) spark.focus();
    tick = setInterval(updateTime, 150);
  });

  spark.addEventListener("click", () => {
    if (!deadline) return;
    if (performance.now() >= deadline) {
      updateTime();
      return;
    }
    burst();
    hits += 1;
    if (hits === goal) {
      sound.star();
      end(true);
      return;
    }
    sound.coin();
    score.textContent = game.dataset.score.replace("%d", hits);
    moveSpark();
  });
})();
