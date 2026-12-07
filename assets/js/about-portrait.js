(() => {
  const portrait = document.querySelector("[data-portrait]");
  if (!portrait) return;

  const art = portrait.querySelector("[data-portrait-art]");
  let canvas = art.querySelector("canvas");
  const next = portrait.querySelector("[data-portrait-next]");
  const notes = [...portrait.querySelectorAll("[data-portrait-note]")];
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let active = 0;
  let yaw = -.42, pitch = .27, targetYaw = yaw, targetPitch = pitch;
  let width = 0, height = 0, frame = 0, lastPaint = -Infinity, visible = false;
  let drag;

  const orientations = [.27, .42, -.18, .23, -.25, .09];
  const turnStep = Math.PI / 3;
  const initialYaw = yaw;
  function showNote(index, direction) {
    notes[active].hidden = true;
    active = (index % notes.length + notes.length) % notes.length;
    notes[active].hidden = false;
    if (!motion.matches) {
      notes[active].animate(
        [{opacity:0, transform:`translateX(${direction * 10}px)`}, {opacity:1, transform:"translateX(0)"}],
        {duration:270, easing:"ease-out"}
      );
    }
  }

  next.hidden = false;
  next.addEventListener("click", () => {
    const index = Math.floor((targetYaw - initialYaw) / turnStep + .5) + 1;
    targetYaw = initialYaw + index * turnStep;
    showNote(index, 1);
    targetPitch = orientations[active];
    if (motion.matches) draw(performance.now());
  });

  const tau = Math.PI * 2;
  const rings = 192;
  const sides = 32;
  const mesh = [];
  const faces = [];
  const projected = [];
  const subtract = (a, b) => a.map((value, i) => value - b[i]);
  const unit = (v) => {
    const magnitude = Math.hypot(...v);
    return v.map((value) => value / magnitude);
  };
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];

  function center(t) {
    const r = .91 + .29 * Math.cos(3 * t);
    return [r * Math.cos(2 * t), r * Math.sin(2 * t), .30 * Math.sin(3 * t)];
  }

  // Carry a twisted, flattened cross section along a three-lobed closed curve.
  for (let ring = 0; ring < rings; ring++) {
    const t = ring * tau / rings;
    const position = center(t);
    const tangent = unit(subtract(center(t + .001), center(t - .001)));
    const binormal = unit(cross(tangent, [Math.cos(2 * t), Math.sin(2 * t), 0]));
    const normal = cross(binormal, tangent);
    const twist = t * 2 + .62 * Math.sin(t * 3);
    const spread = .225 + .070 * Math.cos(t * 3 + .7);

    for (let side = 0; side < sides; side++) {
      const angle = side * tau / sides;
      const u = Math.cos(angle) * spread;
      const v = Math.sin(angle) * .083;
      const nx = u * Math.cos(twist) - v * Math.sin(twist);
      const ny = u * Math.sin(twist) + v * Math.cos(twist);
      mesh.push(position.map((value, i) => value + nx * normal[i] + ny * binormal[i]));
      projected.push({x:0, y:0, z:0});
    }
  }

  for (let ring = 0; ring < rings; ring++) {
    for (let side = 0; side < sides; side++) {
      const after = (ring + 1) % rings;
      const around = (side + 1) % sides;
      const indices = [ring * sides + side, after * sides + side, after * sides + around, ring * sides + around];
      const [a,b,c,d] = indices.map((index) => mesh[index]);
      const normal = unit(cross(subtract(d, b), subtract(c, a)));
      faces.push({indices, normal, t:ring / rings, depth:0, fill:""});
    }
  }

  function initSurface() {
    const gl = canvas.getContext("webgl", {alpha:true, antialias:true});
    if (!gl) return null;
    const vertexSource = `
      attribute vec3 point, normal;
      attribute vec2 ribbon;
      uniform vec2 turnX, turnY, scale;
      varying vec3 n;
      varying vec2 t;
      vec3 turn(vec3 p) {
        vec3 q = vec3(p.x * turnY.x + p.z * turnY.y, p.y, -p.x * turnY.y + p.z * turnY.x);
        return vec3(q.x, q.y * turnX.x - q.z * turnX.y, q.y * turnX.y + q.z * turnX.x);
      }
      void main() {
        vec3 p = turn(point);
        n = turn(normal);
        t = ribbon;
        vec2 offset = vec2(.02, .02) * (1. - p.z * .2);
        gl_Position = vec4(p.xy * scale + offset, -p.z * .25, 1. - p.z * .2);
      }`;
    const fragmentSource = `
      precision mediump float;
      varying vec3 n;
      varying vec2 t;
      void main() {
        vec3 normal = normalize(n);
        vec3 reflection = reflect(vec3(0.,0.,-1.), normal);
        float broad = max(0., dot(normal, normalize(vec3(-.48,-.56,.67))));
        float rim = pow(1. - abs(normal.z), 2.15) * clamp(.58 - normal.y, 0., 1.);
        float softbox = exp(-pow((reflection.x - .52) * 2.8, 2.) - pow((reflection.y + .38) * 1.56, 2.));
        float strip = exp(-pow((reflection.x + .29 + reflection.y * .39) * 8.2, 2.))
          * smoothstep(-.94, -.14, reflection.y) * (1. - smoothstep(.27, .81, reflection.y));
        float warmth = .5 + .5 * dot(t, vec2(cos(normal.x * 2.), -sin(normal.x * 2.)));
        vec3 tint = mix(vec3(.29,.57,.92), vec3(1.,.60,.38), warmth);
        vec3 color = vec3(.055,.091,.15) + vec3(.24,.32,.44) * broad;
        color += tint * softbox * .64 + vec3(.83,.88,.95) * strip * .40;
        color += vec3(.25,.33,.46) * rim;
        gl_FragColor = vec4(color, 1.);
      }`;

    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return null;
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);
    const normals = mesh.map(() => [0,0,0]);
    const indices = [];
    for (const {indices:[a,b,c,d], normal} of faces) {
      for (const vertex of [a,b,c,d]) {
        for (let axis = 0; axis < 3; axis++) normals[vertex][axis] += normal[axis];
      }
      indices.push(a,b,c,a,c,d);
    }
    const fields = new Float32Array(mesh.flatMap((point, i) => {
      const shift = Math.floor(i / sides) * tau * 3 / rings;
      return [...point, ...unit(normals[i]), Math.cos(shift), Math.sin(shift)];
    }));
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, fields, gl.STATIC_DRAW);
    for (const [name, size, offset] of [["point",3,0], ["normal",3,12], ["ribbon",2,24]]) {
      const location = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, 32, offset);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);
    gl.enable(gl.DEPTH_TEST);
    const turnX = gl.getUniformLocation(program, "turnX");
    const turnY = gl.getUniformLocation(program, "turnY");
    const ratio = gl.getUniformLocation(program, "scale");
    return function shade(cx, sx, cy, sy, size) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniform2f(turnX, cx, sx);
      gl.uniform2f(turnY, cy, sy);
      gl.uniform2f(ratio, size * 2 / width, -size * 2 / height);
      gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0);
    };
  }

  const surface = initSurface();
  let ink;
  if (!surface) {
    ink = canvas.getContext("2d");
    if (!ink) {
      const fallback = canvas.cloneNode();
      canvas.replaceWith(fallback);
      canvas = fallback;
      ink = canvas.getContext("2d");
    }
  }

  const ordered = faces.slice();
  const clamp = (value) => Math.min(1, Math.max(0, value));

  function draw(time) {
    if (!width || !height || (!surface && !ink)) return;
    const still = motion.matches;
    const ease = still || drag ? 1 : .13;
    yaw += (targetYaw - yaw) * ease;
    pitch += (targetPitch - pitch) * ease;
    const idle = still ? 0 : time * .00026;
    const yAngle = yaw + .12 * Math.sin(idle);
    const xAngle = pitch + .08 * Math.cos(idle);
    const cy = Math.cos(yAngle), sy = Math.sin(yAngle);
    const cx = Math.cos(xAngle), sx = Math.sin(xAngle);
    const size = Math.min(width * .315, height * .34);
    if (surface) {
      surface(cx, sx, cy, sy, size);
      return;
    }
    const centerX = width * .51;
    const centerY = height * .49;

    for (const [i, [x,y,z]] of mesh.entries()) {
      const turnZ = -x * sy + z * cy;
      const rx = x * cy + z * sy;
      const ry = y * cx - turnZ * sx;
      const rz = y * sx + turnZ * cx;
      const view = 5 / (5 - rz);
      const point = projected[i];
      point.x = centerX + rx * size * view;
      point.y = centerY + ry * size * view;
      point.z = rz;
    }

    ink.clearRect(0, 0, width, height);
    for (const face of ordered) {
      const [nx,ny,nz] = face.normal;
      const turnZ = -nx * sy + nz * cy;
      const x = nx * cy + nz * sy;
      const y = ny * cx - turnZ * sx;
      const z = ny * sx + turnZ * cx;
      face.depth = face.indices.reduce((sum, index) => sum + projected[index].z, 0);
      face.front = z > -.24;
      if (!face.front) continue;
      const diffuse = clamp(-x * .48 - y * .56 + z * .67);
      const reflection = Math.exp(-((x - .42 + .17 * Math.cos(face.t * tau)) ** 2 * 20 + (y + .38) ** 2 * 7));
      const specular = clamp(-x * .28 - y * .33 + z * .90) ** 23;
      const edge = (1 - Math.abs(z)) ** 2.3 * clamp(.48 - y);
      const warmth = .55 + .45 * Math.cos(face.t * tau * 3 + x * 2 - yAngle);
      const blue = 1 - warmth;
      const r = 23 + diffuse * 66 + reflection * (87 + 48 * warmth) + specular * 102 + edge * 54;
      const g = 31 + diffuse * 76 + reflection * (72 + 30 * blue) + specular * 102 + edge * 61;
      const b = 46 + diffuse * 94 + reflection * (37 + 96 * blue) + specular * 100 + edge * 76;
      face.fill = `rgb(${r | 0},${g | 0},${b | 0})`;
    }

    ordered.sort((a,b) => a.depth - b.depth);
    ink.lineWidth = .65;
    ink.lineJoin = "round";
    for (const face of ordered) {
      if (!face.front) continue;
      ink.beginPath();
      for (const index of face.indices) {
        const {x,y} = projected[index];
        ink.lineTo(x,y);
      }
      ink.closePath();
      ink.fillStyle = ink.strokeStyle = face.fill;
      ink.fill();
      ink.stroke();
    }
  }

  function animate(time) {
    frame = 0;
    if (!visible || document.hidden || motion.matches) return;
    if (time - lastPaint >= (drag ? 20 : 40)) {
      draw(time);
      lastPaint = time;
    }
    frame = requestAnimationFrame(animate);
  }

  function updatePlayback() {
    if (visible && !document.hidden && !motion.matches) {
      if (!frame) frame = requestAnimationFrame(animate);
    } else {
      cancelAnimationFrame(frame);
      frame = 0;
      if (motion.matches) draw(performance.now());
    }
  }

  new ResizeObserver(() => {
    const bounds = art.getBoundingClientRect();
    const pixelRatio = Math.min(devicePixelRatio || 1, 1.65);
    width = bounds.width;
    height = bounds.height;
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    if (ink) ink.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    draw(performance.now());
  }).observe(art);
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    updatePlayback();
  }).observe(art);
  motion.addEventListener("change", updatePlayback);
  document.addEventListener("visibilitychange", updatePlayback);

  canvas.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    drag = {id:event.pointerId, x:event.clientX, y:event.clientY};
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (event.pointerId !== drag?.id) return;
    const direction = Math.sign(event.clientX - drag.x);
    targetYaw += (event.clientX - drag.x) * .008;
    const index = Math.floor((targetYaw - initialYaw) / turnStep + .5);
    if ((index % notes.length + notes.length) % notes.length !== active) showNote(index, direction);
    targetPitch = Math.max(-1.2, Math.min(1.2, targetPitch - (event.clientY - drag.y) * .008));
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (motion.matches) draw(performance.now());
  });
  canvas.addEventListener("lostpointercapture", (event) => {
    if (event.pointerId === drag?.id) drag = undefined;
  });
})();
