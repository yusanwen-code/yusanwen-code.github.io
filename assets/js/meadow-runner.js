window.arcadeWorld.connectRunner = ({ awardCoin, recordScore }) => {
  const runner = document.getElementById("meadowRunner");
  const launch = document.getElementById("meadowGrassStrip");
  const game = runner.querySelector(".meadow-runner__game");
  const robot = runner.querySelector(".meadow-runner__robot");
  const lane = runner.querySelector(".meadow-runner__obstacles");
  const status = runner.querySelector("[data-runner-status]");
  const scoreLabel = runner.querySelector("[data-runner-score]");
  const title = launch.getAttribute("aria-label");
  const { sound } = window.arcadeWorld;
  const gravity = 1480;
  const jumpSpeed = 395;
  const pointsPerCoin = 50;
  // The robot covers x=44–70. Use slightly inset bounds for collisions.
  const robotLeft = 48;
  const robotRight = 66;
  const obstacles = [];
  let score = 0;
  let distance = 0;
  let altitude = 0;
  let velocity = 0;
  let nextGap = 0;
  let lastTime;
  let frame;

  function setState(state, action, message = "") {
    runner.dataset.state = state;
    launch.setAttribute("aria-label", action);
    status.textContent = message;
  }

  function addObstacle(x) {
    const tuft = Math.random() < 0.52;
    const width = tuft ? 26 : 24;
    const height = tuft ? 19 : 29;
    const sprite = document.createElement("span");
    sprite.className = "meadow-runner__obstacle";
    if (tuft) sprite.classList.add("meadow-runner__obstacle--tuft");
    sprite.style.width = `${width}px`;
    sprite.style.height = `${height}px`;
    sprite.style.transform = `translateX(${x}px)`;
    lane.append(sprite);
    obstacles.push({ sprite, x, width, height });
    nextGap = 245 + Math.random() * 135;
  }

  function tick(now) {
    const dt = Math.min((now - (lastTime ?? now)) / 1000, 0.033);
    lastTime = now;
    const width = game.clientWidth;
    const speed = Math.min(222 + distance / 28, 440, width * 0.98);
    const step = speed * dt;
    distance += step;
    const points = Math.floor(distance / 18);
    if (points !== score) {
      scoreLabel.textContent = score = points;
      if (score % pointsPerCoin === 0) {
        awardCoin().then((awarded) => {
          if (awarded) sound.coin();
        });
      }
    }

    if (altitude > 0 || velocity > 0) {
      velocity -= gravity * dt;
      altitude = Math.max(0, altitude + velocity * dt);
      if (altitude === 0) velocity = 0;
      robot.style.transform = `translateY(${-altitude}px)`;
    }
    runner.style.setProperty("--runner-ground-x", `${-(distance % 24)}px`);

    for (const obstacle of obstacles) {
      obstacle.x -= step;
      obstacle.sprite.style.transform = `translateX(${obstacle.x}px)`;
      if (obstacle.x + 4 < robotRight && obstacle.x + obstacle.width - 4 > robotLeft
          && altitude + 5 < obstacle.height) {
        setState("over", runner.dataset.retry, `${runner.dataset.over} ${scoreLabel.parentElement.textContent.trim()}`);
        recordScore(score);
        sound.runnerCrash();
        return;
      }
    }

    const first = obstacles[0];
    if (first && first.x + first.width < 0) obstacles.shift().sprite.remove();
    if (!obstacles.length || width - obstacles.at(-1).x >= nextGap) addObstacle(width);
    frame = requestAnimationFrame(tick);
  }

  function run() {
    lastTime = undefined;
    setState("running", runner.dataset.jump);
    frame = requestAnimationFrame(tick);
  }

  function start() {
    game.hidden = false;
    score = distance = altitude = velocity = 0;
    scoreLabel.textContent = "0";
    robot.style.transform = "";
    obstacles.length = 0;
    lane.replaceChildren();
    addObstacle(Math.min(game.clientWidth - 26, 430));
    run();
    sound.runnerStart();
  }

  function pause() {
    if (runner.dataset.state !== "running") return;
    cancelAnimationFrame(frame);
    setState("paused", runner.dataset.resume, runner.dataset.paused);
  }

  function close() {
    cancelAnimationFrame(frame);
    setState("idle", title);
    runner.style.removeProperty("--runner-ground-x");
    game.hidden = true;
  }

  function act() {
    if (["idle", "over"].includes(runner.dataset.state)) start();
    else if (runner.dataset.state === "paused") run();
    else if (runner.dataset.state === "running" && altitude === 0 && velocity === 0) {
      velocity = jumpSpeed;
      sound.runnerJump();
    }
  }

  launch.addEventListener("click", act);
  launch.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && runner.dataset.state !== "idle") {
      close();
      return;
    }
    if (![" ", "ArrowUp", "Enter"].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    if (!event.repeat) act();
  });
  runner.addEventListener("focusout", (event) => {
    if (!runner.contains(event.relatedTarget)) pause();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pause();
  });
  new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) pause();
  }).observe(game);
};
