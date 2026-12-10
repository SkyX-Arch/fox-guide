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
  uniform sampler2D seated, raised;
  uniform vec4 face;
  uniform vec4 motion;
  uniform vec2 wave;

  vec2 bend(vec2 p, vec2 pivot, vec2 radius, vec2 displacement) {
    float weight = 1.0 - smoothstep(0.0, 1.0, length((p - pivot) / radius));
    return p - displacement * weight;
  }

  vec2 eyelid(vec2 p, vec2 center, vec2 radius, float angle, float closure) {
    mat2 tilt = mat2(cos(angle), sin(angle), -sin(angle), cos(angle));
    vec2 local = (tilt * (p - center)) / radius;
    float edge = 1.0 - smoothstep(0.30, 1.0, abs(local.x));
    float height = clamp(abs(local.y), 0.0, 1.0);
    float compressed = 1.0 - pow(1.0 - height, 1.0 + max(closure, 0.0) * 9.0);
    float delta = mix(height, compressed, edge) - height;
    local.y += sign(local.y) * (delta + min(closure, 0.0) * edge * height * (1.0 - height));
    return center + (local * radius) * tilt;
  }

  vec4 sprite(sampler2D source, vec2 p) {
    float inside = step(0.0, p.x) * step(p.x, 1.0) * step(0.0, p.y) * step(p.y, 1.0);
    return texture2D(source, p) * inside;
  }

  void main() {
    vec2 p = (uv - .5) * 1.06 + .5;
    p = bend(p, vec2(.366, .042), vec2(.16, .18), vec2(motion.x, motion.x * -.38));
    p = bend(p, vec2(.709, .119), vec2(.15, .12), vec2(motion.y * -.35, motion.y));
    p = bend(p, vec2(.715, .918), vec2(.28, .18), vec2(motion.z * .44, motion.z));
    p = bend(p, vec2(.515, .204), vec2(.055, .061), vec2(.0, -face.z * .020));
    p = bend(p, vec2(.649, .167), vec2(.048, .052), vec2(.0, -face.z * .012));
    p = bend(p, vec2(.585, .339), vec2(.058, .047), vec2(-face.w * .010, -face.w * .011));
    p = bend(p, vec2(.670, .328), vec2(.047, .047), vec2(face.w * .008, -face.w * .010));
    p = eyelid(p, vec2(.531, .276), vec2(.070, .046), .15, mix(face.x, 1.6, motion.w));
    p = eyelid(p, vec2(.657, .231), vec2(.043, .054), -.18, mix(face.y, 1.6, motion.w));
    vec4 color = sprite(seated, p);
    if (wave.x > .0) {
      vec2 paw = bend(p, vec2(.800, .343), vec2(.109, .21), vec2(wave.y, wave.y * -.22));
      color = mix(color, sprite(raised, paw), wave.x);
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
  const textures = ["seated", "raised"].map((name, slot) => {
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
    draw(expression, ear, fold, tail, blink, raised, wag) {
      gl.uniform4f(face, ...expression.slice(0, 4));
      gl.uniform4f(motion, ear, fold, tail, blink);
      gl.uniform2f(wave, raised, wag);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    destroy() {
      for (const texture of textures) gl.deleteTexture(texture);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    }
  };
}

function createIneiMotion(scene) {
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
  let destroyed = false;
  let visible = true;
  let ready = false;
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
      const blinkPhase = time % 4.7;
      const blink = Math.max(0, 1 - Math.abs(blinkPhase - 2.4) / .145);
      const blend = activeWave ? (moving ? Math.min(1, waving / 140, (1380 - waving) / 185) : 1) : 0;
      renderer.draw(expression,
        Math.sin(time * 2.6) * Math.pow((1 + Math.cos(time * 1.3)) / 2, 4) * .042 * energy,
        Math.sin(time * 3.2 + 1.2) * Math.pow((1 + Math.sin(time * 1.1)) / 2, 3) * .038 * energy,
        Math.sin(time * 2.35) * .043 * energy, moving ? blink : 0,
        blend, moving && activeWave ? Math.sin(waving / 1000 * 16) * .045 : 0);
    }
    if (moving) frame = requestAnimationFrame(draw);
  }

  function refresh() {
    cancelAnimationFrame(frame);
    frame = 0;
    if (ready && visible && !document.hidden) {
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
    refresh();
    renderer = null;
  });
  if (renderer) image.decode().then(() => {
    if (destroyed || !renderer) return;
    renderer.upload(0, image);
    ready = true;
    refresh();
    image.hidden = true;
    canvas.hidden = false;
  }).catch(() => { /* Keep the image fallback if the texture cannot be read. */ });

  return {
    refresh,
    async wave() {
      waveImage ??= (async () => {
        const pose = new Image();
        pose.src = "inei-wave.webp";
        await pose.decode();
        if (!destroyed) renderer?.upload(1, pose);
        return pose;
      })().catch(() => {
        waveImage = null;
        return null;
      });
      const pose = await waveImage;
      if (!pose || destroyed) return false;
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
    },
    destroy() {
      destroyed = true;
      observer.disconnect();
      reduced.removeEventListener("change", refresh);
      document.removeEventListener("visibilitychange", refresh);
      cancelAnimationFrame(frame);
      clearTimeout(waveTimer);
      renderer?.destroy();
    }
  };
}
