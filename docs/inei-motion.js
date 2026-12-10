"use strict";

// Eye closure (near and far), eyebrow lift, smile, and ear/tail energy.
const ineiExpressions = {
  rest:    [ .10,  .10,  .00,  .00, .48],
  hello:   [-.24, -.20,  .90,  .85, .92],
  curious: [-.32,  .15, 1.45, -.50, .72],
  playful: [ .90, -.12, -.35, 1.35, 1.3],
  cozy:    [ .62,  .68, -.75,  .52, .31]
};

// The pivots below use the original illustration's normalized coordinates.
const ineiFragment = `
  precision mediump float;
  varying vec2 uv;
  uniform sampler2D seated, raised, shut, lifting;
  uniform vec4 face;
  uniform vec4 motion;
  uniform vec3 wave;

  vec2 bend(vec2 p, vec2 pivot, vec2 radius, vec2 displacement) {
    float weight = 1.0 - smoothstep(0.0, 1.0, length((p - pivot) / radius));
    return p - displacement * weight;
  }

  vec2 turn(vec2 p, vec2 pivot, float angle, float weight) {
    float a = angle * weight;
    mat2 rotation = mat2(cos(a), sin(a), -sin(a), cos(a));
    return pivot + rotation * (p - pivot);
  }

  vec2 eyelid(vec2 p, vec2 center, vec2 radius, float angle, float closure) {
    mat2 tilt = mat2(cos(angle), sin(angle), -sin(angle), cos(angle));
    vec2 local = (tilt * (p - center)) / radius;
    float edge = 1.0 - smoothstep(0.30, 1.0, abs(local.x));
    float height = clamp(abs(local.y), 0.0, 1.0);
    float compressed = 1.0 - pow(1.0 - height, 1.0 + max(closure, 0.0) * 3.8);
    float delta = mix(height, compressed, edge) - height;
    local.y += sign(local.y) * (delta + min(closure, 0.0) * edge * height * (1.0 - height));
    return center + (local * radius) * tilt;
  }

  float blinkMask(vec2 p, vec2 center, vec2 radius) {
    vec2 eye = (p - center) / radius;
    float feather = 1.0 - smoothstep(.70, 1.0, length(eye));
    float lid = mix(-.72, 1.18, motion.w) + .24 * eye.x * eye.x;
    return feather * (1.0 - smoothstep(lid - .19, lid + .05, eye.y));
  }

  vec4 sprite(sampler2D source, vec2 p) {
    float inside = step(0.0, p.x) * step(p.x, 1.0) * step(0.0, p.y) * step(p.y, 1.0);
    return texture2D(source, p) * inside;
  }

  void main() {
    vec2 p = (uv - .5) * 1.06 + .5;
    float earTips = 1.0 - smoothstep(.07, .235, p.y);
    p = turn(p, vec2(.435, .181), motion.x, earTips * (1.0 - smoothstep(.42, .55, p.x)));
    p = turn(p, vec2(.632, .149), motion.y, earTips * smoothstep(.57, .68, p.x));
    float tailTip = smoothstep(.805, .91, p.y) * smoothstep(.37, .72, p.x);
    p = turn(p, vec2(.420, .902), motion.z, tailTip);
    p = bend(p, vec2(.515, .204), vec2(.055, .061), vec2(.0, -face.z * .020));
    p = bend(p, vec2(.649, .167), vec2(.048, .052), vec2(.0, -face.z * .012));
    p = bend(p, vec2(.585, .339), vec2(.058, .047), vec2(-face.w * .010, -face.w * .011));
    p = bend(p, vec2(.670, .328), vec2(.047, .047), vec2(face.w * .008, -face.w * .010));
    vec2 open = eyelid(p, vec2(.531, .276), vec2(.070, .046), .15, face.x);
    open = eyelid(open, vec2(.657, .231), vec2(.043, .054), -.18, face.y);
    vec4 color = sprite(seated, open);
    if (wave.x > .0) {
      float wrist = smoothstep(.72, .79, p.x) * (1.0 - smoothstep(.375, .555, p.y));
      vec2 paw = turn(open, vec2(.772, .473), wave.y, wrist);
      // Register the paw pads at the same height before blending the two poses.
      float travel = .110 * smoothstep(.697, .764, p.x) * (1.0 - smoothstep(.48, .62, p.y));
      vec2 lifted = paw - vec2(.0, travel * (1.0 - wave.z));
      vec4 gesture = sprite(raised, lifted);
      if (wave.z < 1.0) {
        vec2 midway = open + vec2(.0, travel * wave.z);
        gesture = mix(sprite(lifting, midway), gesture, wave.z);
      }
      float seam = mix(.715, .628, smoothstep(.45, .70, p.y));
      float foreleg = smoothstep(seam - .013, seam + .011, p.x) *
        smoothstep(.257, .302, p.y) * (1.0 - smoothstep(.81, .855, p.y));
      color = mix(color, gesture, wave.x * foreleg);
    }
    if (motion.w > .0) {
      float lid = max(blinkMask(p, vec2(.527, .273), vec2(.077, .050)),
                      blinkMask(p, vec2(.668, .231), vec2(.052, .057)));
      // The texture is a crop of the closed-eyes frame at (552, 202).
      vec2 lidTexel = (p * 1254.0 - vec2(552.0, 202.0)) / vec2(352.0, 208.0);
      color = mix(color, sprite(shut, lidTexel), lid);
    }
    gl_FragColor = color;
  }
`;

function ineiRenderer(canvas) {
  const gl = canvas.getContext("webgl", { antialias: false, powerPreference: "low-power" });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, `attribute vec2 vertex; varying vec2 uv;
      void main() { uv = vec2(vertex.x + 1.0, 1.0 - vertex.y) * .5; gl_Position = vec4(vertex, 0.0, 1.0); }`],
    [gl.FRAGMENT_SHADER, ineiFragment]
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const vertex = gl.getAttribLocation(program, "vertex");
  gl.enableVertexAttribArray(vertex);
  gl.vertexAttribPointer(vertex, 2, gl.FLOAT, false, 0, 0);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  const textures = ["seated", "raised", "shut", "lifting"].map((name, slot) => {
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + slot);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.uniform1i(gl.getUniformLocation(program, name), slot);
    return texture;
  });
  const face = gl.getUniformLocation(program, "face");
  const motion = gl.getUniformLocation(program, "motion");
  const wave = gl.getUniformLocation(program, "wave");
  return {
    upload(slot, image) {
      gl.activeTexture(gl.TEXTURE0 + slot);
      gl.bindTexture(gl.TEXTURE_2D, textures[slot]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    },
    draw([near, far, brow, smile], ear, fold, tail, blink, lift, wag, raised) {
      gl.uniform4f(face, near, far, brow, smile);
      gl.uniform4f(motion, ear, fold, tail, blink);
      gl.uniform3f(wave, lift, wag, raised);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    destroy() {
      for (const texture of textures) gl.deleteTexture(texture);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    }
  };
}

function createIneiMotion(scene, welcome) {
  const image = scene.querySelector("img");
  const canvas = scene.querySelector("canvas");
  const hero = scene.closest(".mascot-hero");
  const seated = image.src;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  canvas.width = canvas.height = 512;
  let renderer = ineiRenderer(canvas);
  let frame = 0;
  let lastFrame = 0;
  let waveStart = -Infinity;
  let waveTimer;
  let waveImage;
  let welcomeTimer;
  let destroyed = false;
  let visible = false;
  let ready = false;
  let blinkReady = false;
  let liftReady = false;
  const start = performance.now();

  function draw(now) {
    frame = 0;
    const waving = now - waveStart;
    const moving = !reduced.matches;
    const activeWave = waving < 1380;
    if (now - lastFrame >= 29 || !moving) {
      lastFrame = now;
      const expression = ineiExpressions[hero.dataset.mood];
      const energy = moving ? expression[4] : 0;
      const time = (now - start) / 1000;
      const blinkTime = (time % 4.9 - 2.6) * 1000;
      const blink = Math.max(0, Math.min(1, blinkTime / 65, (210 - blinkTime) / 100));
      const progress = activeWave ? (moving ? Math.min(1, waving / 285, (1380 - waving) / 300) : 1) : 0;
      const lift = liftReady ? Math.min(1, progress * 3.8) : progress;
      const raised = liftReady ? Math.max(0, Math.min(1, (progress - .43) / .48)) : 1;
      const wag = moving && activeWave ? Math.sin(Math.max(0, waving - 260) / 1000 * 17) * .22 * raised : 0;
      renderer.draw(expression,
        Math.sin(time * 2.6) * Math.pow((1 + Math.cos(time * 1.3)) / 2, 4) * .19 * energy,
        Math.sin(time * 3.2 + 1.2) * Math.pow((1 + Math.sin(time * 1.1)) / 2, 3) * .19 * energy,
        Math.sin(time * 2.1) * .09 * energy, moving && blinkReady ? blink : 0,
        lift, wag, raised);
    }
    if (moving) frame = requestAnimationFrame(draw);
  }

  function refresh() {
    cancelAnimationFrame(frame);
    frame = 0;
    if (!visible || document.hidden) return;
    if (welcome && !welcomeTimer) {
      welcomeTimer = setTimeout(async () => {
        await wave(true);
        welcomeTimer = undefined;
      }, 260);
    }
    if (ready) {
      lastFrame = -Infinity;
      draw(performance.now());
    }
  }

  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    refresh();
  });
  observer.observe(scene);
  reduced.addEventListener("change", refresh);
  document.addEventListener("visibilitychange", refresh);
  canvas.addEventListener("webglcontextlost", () => {
    ready = false;
    canvas.hidden = true;
    image.hidden = false;
    renderer = null;
    if (performance.now() - waveStart < 1380) void wave();
    refresh();
  });
  const portrait = image.decode().then(() => {
    if (destroyed || !renderer) return;
    renderer.upload(0, image);
    ready = true;
    refresh();
    image.hidden = true;
    canvas.hidden = false;
  }).catch(() => { /* Keep the image fallback if the texture cannot be read. */ });

  async function loadTexture(path, slot) {
    const texture = new Image();
    texture.src = path;
    await texture.decode();
    if (!destroyed) renderer?.upload(slot, texture);
    return texture;
  }

  function loadWave() {
    waveImage ??= (async () => {
      const lift = renderer ? loadTexture("inei-lift.webp", 3).then(() => {
        liftReady = true;
      }).catch(() => { /* The raised-paw pose can play on its own. */ }) : null;
      const [pose] = await Promise.all([loadTexture("inei-wave.webp", 1), lift]);
      return pose;
    })().catch(() => {
      waveImage = null;
      return null;
    });
    return waveImage;
  }

  async function wave(automatic = false) {
    const [pose] = await Promise.all([loadWave(), portrait]);
    if (destroyed || (automatic && (!welcome || !visible || document.hidden))) return false;
    if (welcome) {
      welcome();
      welcome = null;
    }
    if (!pose) return false;
    waveStart = performance.now();
    clearTimeout(waveTimer);
    if (ready) {
      refresh();
      waveTimer = setTimeout(refresh, 1380);
    } else {
      image.src = pose.src;
      waveTimer = setTimeout(() => { image.src = seated; }, 1380);
    }
    return true;
  }

  if (welcome) void loadWave();
  if (renderer) {
    loadTexture("inei-blink.webp", 2).then(() => {
      blinkReady = true;
    }).catch(() => { /* Continue without a blink if the lid texture cannot be read. */ });
  }

  return {
    refresh,
    wave,
    destroy() {
      destroyed = true;
      observer.disconnect();
      reduced.removeEventListener("change", refresh);
      document.removeEventListener("visibilitychange", refresh);
      cancelAnimationFrame(frame);
      clearTimeout(waveTimer);
      clearTimeout(welcomeTimer);
      renderer?.destroy();
    }
  };
}
