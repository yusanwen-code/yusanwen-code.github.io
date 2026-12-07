(() => {
  const print = document.querySelector("[data-tidal-art]");
  if (!print) return;

  const canvas = print.querySelector("canvas");
  const button = print.querySelector("[data-tidal-ripple]");
  const ink = canvas.getContext("2d");
  if (!ink) return;

  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const lines = 67;
  const segments = 145;
  const duration = 1900;
  const contours = Array.from({length:lines}, (_, i) => {
    const lane = i / (lines - 1);
    return Array.from({length:segments + 1}, (_, j) => {
      const x = j / segments;
      const crest = Math.exp(-(((x - .57 - lane * .13) * 4.45) ** 2));
      const hollow = Math.exp(-(((x - .32 + lane * .10) * 5.2) ** 2));
      const curl = Math.sin(x * 9.2 - lane * 6.1) * (.038 + .035 * crest);
      const y = .18 + lane * .66 - crest * (.13 + .18 * lane) + hollow * (.05 + .085 * lane) + curl;
      return {x, y};
    });
  });
  let width = 0, height = 0, frame = 0, pulse = null, pigment;

  function draw(time) {
    if (!width || !height) return;
    const progress = pulse ? (time - pulse.start) / duration : 1;
    const ripple = pulse && progress < 1;
    ink.clearRect(0, 0, width, height);
    ink.strokeStyle = pigment;
    ink.lineCap = "round";
    for (const [index, contour] of contours.entries()) {
      ink.globalAlpha = index % 7 === 0 ? .85 : .38 + index / lines * .26;
      ink.lineWidth = index % 7 === 0 ? 1.35 : .68;
      ink.beginPath();
      for (const point of contour) {
        let x = point.x * width;
        let y = point.y * height;
        if (ripple) {
          const dx = x - pulse.x;
          const dy = y - pulse.y;
          const distance = Math.hypot(dx, dy);
          const edge = distance - progress * Math.max(width, height) * .8;
          const reveal = Math.sin(Math.PI * progress) * Math.exp(-((edge / 82) ** 2));
          const shift = Math.cos(edge / 13) * reveal * Math.min(21, width * .054);
          if (distance > 0) {
            x += dx / distance * shift;
            y += dy / distance * shift;
          }
        }
        ink.lineTo(x, y);
      }
      ink.stroke();
    }
    ink.globalAlpha = 1;
  }

  function tick(time) {
    draw(time);
    frame = pulse && time - pulse.start < duration ? requestAnimationFrame(tick) : 0;
    if (!frame) pulse = null;
  }

  function settle() {
    cancelAnimationFrame(frame);
    frame = 0;
    pulse = null;
    draw(performance.now());
  }

  new ResizeObserver(() => {
    const bounds = print.getBoundingClientRect();
    width = bounds.width;
    height = bounds.height;
    const density = Math.min(devicePixelRatio || 1, 1.7);
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
    ink.setTransform(density, 0, 0, density, 0, 0);
    pigment = ink.createLinearGradient(0, height * .64, width, height * .3);
    pigment.addColorStop(0, "#0a589200");
    pigment.addColorStop(.19, "#367a9c8a");
    pigment.addColorStop(.52, "#084bb4");
    pigment.addColorStop(.79, "#183b94");
    pigment.addColorStop(1, "#13889700");
    settle();
  }).observe(print);

  button.hidden = false;
  button.addEventListener("click", (event) => {
    if (motion.matches) return;
    const bounds = print.getBoundingClientRect();
    pulse = {
      x:event.detail ? event.clientX - bounds.left : width * .57,
      y:event.detail ? event.clientY - bounds.top : height * .47,
      start:performance.now()
    };
    if (!frame) frame = requestAnimationFrame(tick);
  });
  motion.addEventListener("change", settle);
  print.closest("section").addEventListener("about:hide", settle);
})();
