"use strict";

// Near and far eyelids, brow, mouth corners, energy, head tilt, smile art, breathing.
const ineiExpressions = {
  rest:    [ .07,  .10,  .10,  .02, .38, -.012, .00, .68],
  hello:   [-.20, -.14,  .83,  .43, .83,  .012, .85, .90],
  curious: [-.32,  .16, 1.35, -.26, .67, -.062, .00, .74],
  playful: [ .24, -.25, -.18,  .75, 1.0, .046, 1.0, 1.0],
  cozy:    [ .47,  .52, -.65,  .28, .26, -.030, .14, .56]
};

const ineiWaveDuration = 1570;
const ineiLiftTimes = [0, 105, 212, 325, 424];

function ineiEase(value) {
  const x = Math.max(0, Math.min(1, value));
  return x * x * (3 - 2 * x);
}

function ineiBlink(elapsed, hold) {
  return ineiEase(elapsed / 68) * ineiEase((212 + hold - elapsed) / 123);
}

// The pivots below use the original illustration's normalized coordinates.
const ineiFragment = `
  precision mediump float;
  varying vec2 uv;
  uniform sampler2D seated, raised, shut, lifting, low, smiling, departed;
  uniform vec4 face;
  uniform vec4 motion;
  uniform vec4 detail;
  uniform vec2 posture;
  uniform vec2 wave;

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

  float blinkMask(vec2 p, vec2 center, vec2 radius, float amount) {
    vec2 eye = (p - center) / radius;
    float feather = 1.0 - smoothstep(.70, 1.0, length(eye));
    float lid = mix(-.72, 1.18, amount) + .24 * eye.x * eye.x;
    return feather * smoothstep(0.0, .10, amount) * (1.0 - smoothstep(lid - .19, lid + .05, eye.y));
  }

  vec4 sprite(sampler2D source, vec2 p) {
    float inside = step(0.0, p.x) * step(p.x, 1.0) * step(0.0, p.y) * step(p.y, 1.0);
    return texture2D(source, p) * inside;
  }

  vec2 pawCoordinates(vec2 p, vec2 target, vec2 source, float angle) {
    // All the pads move together. The transform only softens below the wrist.
    float forearm = smoothstep(target.x - .106, target.x - .065, p.x) *
      (1.0 - smoothstep(target.x + .067, target.x + .095, p.x)) *
      smoothstep(target.y - .072, target.y - .057, p.y) *
      (1.0 - smoothstep(target.y + .050, target.y + .176, p.y));
    vec2 rigid = turn(p, target + vec2(-.017, .061), angle, 1.0) + source - target;
    return mix(p, rigid, forearm);
  }

  vec4 pawBetween(vec4 a, vec4 b, float amount) {
    // Pick one silhouette at a time to avoid translucent duplicate outlines.
    vec4 paint = mix(a, b, amount);
    float coverage = mix(a.a, b.a, step(.5, amount));
    return paint * (coverage / max(.002, paint.a));
  }

  vec4 raisedPaw(vec2 p) {
    // At the top of the reach, the muzzle is close to the moving paw in the texture.
    float edge = max(.716, .764 - (p.y - .302) * .88);
    float arm = smoothstep(edge - .005, edge + .005, p.x) * smoothstep(.295, .306, p.y);
    return sprite(raised, p) * mix(arm, 1.0, smoothstep(.405, .481, p.y));
  }

  vec4 earlyPaw(sampler2D source, vec2 p) {
    // Both early poses use the same crop from their full-frame source.
    vec2 texel = (p * 1254.0 - vec2(752.0, 318.0)) / vec2(398.0, 789.0);
    return sprite(source, texel);
  }

  vec4 wavingPaw(vec2 p, out vec2 target) {
    vec2 groundAt = vec2(.677, .792);
    vec2 firstAt = vec2(.710, .724);
    vec2 lowAt = vec2(.793, .575);
    vec2 midAt = vec2(.785, .462);
    vec2 highAt = vec2(.788, .341);
    if (wave.x >= 4.0) {
      target = highAt;
      return raisedPaw(pawCoordinates(p, highAt, highAt, wave.y));
    }
    if (wave.x < 1.0) {
      target = mix(groundAt, firstAt, wave.x);
      vec4 leaving = pawBetween(sprite(seated, pawCoordinates(p, target, groundAt, 0.0)),
        earlyPaw(departed, pawCoordinates(p, target, firstAt, 0.0)), wave.x);
      // Keep the planted feet and tail under the lifted toes on the original texture grid.
      float behindToes = .021 * smoothstep(target.x + .012, target.x + .065, p.x);
      float belowToes = smoothstep(target.y + .026, target.y + .035, p.y + behindToes);
      return mix(leaving, earlyPaw(departed, p), belowToes);
    }
    if (wave.x < 2.0) {
      float phase = wave.x - 1.0;
      target = mix(firstAt, lowAt, phase);
      return pawBetween(earlyPaw(departed, pawCoordinates(p, target, firstAt, 0.0)),
        earlyPaw(low, pawCoordinates(p, target, lowAt, 0.0)), phase);
    }
    if (wave.x < 3.0) {
      float phase = wave.x - 2.0;
      target = mix(lowAt, midAt, phase);
      return pawBetween(earlyPaw(low, pawCoordinates(p, target, lowAt, 0.0)),
        sprite(lifting, pawCoordinates(p, target, midAt, 0.0)), phase);
    }
    float phase = wave.x - 3.0;
    target = mix(midAt, highAt, phase);
    return pawBetween(sprite(lifting, pawCoordinates(p, target, midAt, 0.0)),
      raisedPaw(pawCoordinates(p, target, highAt, 0.0)), phase);
  }

  void main() {
    vec2 p = (uv - .5) * 1.075 + .5;
    p = bend(p, vec2(.59, .54), vec2(.205, .245), vec2(posture.y * .34, -posture.y));
    vec2 body = p;
    p = turn(p, vec2(.565, .437), posture.x, 1.0 - smoothstep(.252, .488, p.y));
    float earTips = 1.0 - smoothstep(.07, .235, p.y);
    p = turn(p, vec2(.435, .181), motion.x, earTips * (1.0 - smoothstep(.42, .55, p.x)));
    p = turn(p, vec2(.632, .149), motion.y, earTips * smoothstep(.57, .68, p.x));
    float tailTip = smoothstep(.805, .91, p.y) * smoothstep(.37, .72, p.x);
    p = turn(p, vec2(.420, .902), motion.z, tailTip);
    p = bend(p, vec2(.515, .204), vec2(.056, .064), vec2(.0, -face.z * .021));
    p = bend(p, vec2(.649, .167), vec2(.052, .053), vec2(.0, -face.z * .011));
    p = bend(p, vec2(.585, .339), vec2(.055, .048), vec2(-face.w * .010, -face.w * .010));
    p = bend(p, vec2(.670, .328), vec2(.045, .045), vec2(face.w * .008, -face.w * .009));
    vec2 open = eyelid(p, vec2(.531, .276), vec2(.070, .046), .15, face.x);
    open = eyelid(open, vec2(.657, .231), vec2(.043, .054), -.18, face.y);
    open = bend(open, vec2(.528, .274), vec2(.040, .028), detail.xy);
    open = bend(open, vec2(.648, .230), vec2(.024, .031), detail.xy * .75);
    vec4 color = sprite(seated, open);

    if (wave.x > .0) {
      float seam = mix(.735, .631, smoothstep(.443, .710, body.y));
      float hindFoot = smoothstep(.727, .769, body.x) * smoothstep(.738, .776, body.y);
      float foreleg = smoothstep(seam - .009, seam + .016, body.x) *
        smoothstep(.258, .296, body.y) * (1.0 - smoothstep(.812, .847, body.y)) * (1.0 - hindFoot);
      if (foreleg > .0) {
        vec2 target;
        vec4 paw = wavingPaw(body, target);
        float reach = smoothstep(min(.585, target.y - .074), min(.610, target.y - .054), body.y);
        if (wave.x > 3.0 && wave.x < 4.0) {
          reach *= smoothstep(target.y - .054, target.y - .049, body.y);
        }
        // The paw is a foreground layer near the muzzle, not a cutout in the face.
        vec4 overMuzzle = paw + color * (1.0 - paw.a);
        color = mix(color, mix(overMuzzle, paw, smoothstep(.375, .455, body.y)), foreleg * reach);
      }
    }
    if (detail.z > .0) {
      float mouth = (1.0 - smoothstep(.72, 1.0, length((p - vec2(.630, .342)) / vec2(.054, .028)))) *
        smoothstep(.310, .328, p.y);
      // The texture is a crop of the smiling frame at (707, 376).
      vec2 mouthTexel = (p * 1254.0 - vec2(707.0, 376.0)) / vec2(165.0, 107.0);
      color = mix(color, sprite(smiling, mouthTexel), detail.z * mouth);
    }
    if (motion.w > .0 || detail.w > .0) {
      float lid = max(blinkMask(p, vec2(.527, .273), vec2(.077, .050), motion.w),
                      blinkMask(p, vec2(.668, .231), vec2(.052, .057), detail.w));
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
  const textures = ["seated", "raised", "shut", "lifting", "low", "smiling", "departed"].map((name, slot) => {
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
  const detail = gl.getUniformLocation(program, "detail");
  const posture = gl.getUniformLocation(program, "posture");
  const wave = gl.getUniformLocation(program, "wave");
  return {
    upload(slot, image) {
      gl.activeTexture(gl.TEXTURE0 + slot);
      gl.bindTexture(gl.TEXTURE_2D, textures[slot]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    },
    draw([near, far, brow, smile], movement) {
      gl.uniform4f(face, near, far, brow + movement.attention, smile);
      gl.uniform4f(motion, movement.ear, movement.fold, movement.tail, movement.blinkNear);
      gl.uniform4f(detail, movement.lookX, movement.lookY, movement.smiling, movement.blinkFar);
      gl.uniform2f(posture, movement.tilt, movement.breath);
      gl.uniform2f(wave, movement.paw, movement.wrist);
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
  let waveStart = -Infinity;
  let waveTimer;
  let waveImage;
  let welcomeTimer;
  let destroyed = false;
  let visible = false;
  let ready = false;
  let blinkReady = false;
  let liftReady = false;
  let lowReady = false;
  let departureReady = false;
  let smileReady = false;
  const start = performance.now();
  let moodStart = start;
  let moodTarget = ineiExpressions[hero.dataset.mood];
  let moodFrom = moodTarget;
  const expression = moodTarget.slice();

  function draw(now) {
    frame = 0;
    const waving = now - waveStart;
    const moving = !reduced.matches;
    const activeWave = waving >= 0 && waving < ineiWaveDuration;
    const mood = ineiExpressions[hero.dataset.mood];
    if (mood !== moodTarget) {
      moodFrom = expression.slice();
      moodTarget = mood;
      moodStart = now;
    }
    const change = moving ? ineiEase((now - moodStart) / 560) : 1;
    for (let index = 0; index < expression.length; index++) {
      expression[index] = moodFrom[index] + (moodTarget[index] - moodFrom[index]) * change;
    }

    const [, , , , liveliness, headTilt, grin, breathing] = expression;
    const time = (now - start) / 1000;
    const energy = moving ? liveliness : 0;
    const cycle = (now - start) % 14700;
    const glance = moving ? ineiEase((cycle - 4480) / 220) * ineiEase((5630 - cycle) / 420) -
      .58 * ineiEase((cycle - 9930) / 210) * ineiEase((11030 - cycle) / 360) : 0;
    const slowBlink = 42 * (1 - liveliness);
    const naturalBlink = Math.max(ineiBlink(cycle - 2600, slowBlink),
      ineiBlink(cycle - 6810, slowBlink), ineiBlink(cycle - 11900, slowBlink),
      ineiBlink(cycle - 7110, 0) * ineiEase((liveliness - .60) / .30));
    const welcomeWink = ineiBlink(waving - 920, 88) * ineiEase((grin - .85) / .15);
    const warmth = activeWave && moving ? ineiEase(waving / 190) * ineiEase((ineiWaveDuration - waving) / 310) : 0;
    const travelling = Math.min(waving, ineiWaveDuration - waving);
    let paw = 0;
    if (activeWave) {
      if (!moving || !liftReady) paw = 4;
      else if (lowReady && departureReady) {
        for (let index = 0; index < ineiLiftTimes.length - 1; index++) {
          paw += ineiEase((travelling - ineiLiftTimes[index]) / (ineiLiftTimes[index + 1] - ineiLiftTimes[index]));
        }
      } else if (travelling >= 140) {
        paw = 3 + ineiEase((travelling - 140) / 284);
      }
    }
    const wristPhase = Math.max(0, Math.min(1, (waving - 424) / (ineiWaveDuration - 848)));
    const wrist = moving && paw === 4 ? Math.sin(wristPhase * Math.PI * 4) *
      Math.sin(wristPhase * Math.PI) * .246 : 0;
    const breath = Math.sin(time * (1.46 + .25 * liveliness)) * .007 * breathing;
    renderer.draw(expression, {
      ear: Math.sin(time * 2.4) * Math.pow((1 + Math.cos(time * 1.15)) / 2, 4) * .19 * energy + glance * .081,
      fold: Math.sin(time * 2.9 + 1.2) * Math.pow((1 + Math.sin(time * 1.07)) / 2, 3) * .18 * energy - glance * .057,
      tail: Math.sin(time * (1.65 + energy)) * (.03 + .10 * energy) * Number(moving) + warmth * .032,
      tilt: headTilt + (moving ? .008 * Math.sin(time * 1.4) : 0) + glance * .027 + warmth * .023,
      breath: moving ? breath + warmth * .006 : 0,
      attention: .33 * Math.abs(glance) + .27 * warmth,
      lookX: -.0056 * glance - .0025 * warmth,
      lookY: -.0035 * Math.abs(glance) - .0015 * warmth,
      smiling: smileReady ? Math.max(grin, .74 * warmth) : 0,
      blinkNear: moving && blinkReady ? Math.max(naturalBlink, welcomeWink) : 0,
      blinkFar: moving && blinkReady ? naturalBlink : 0,
      paw,
      wrist
    });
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
    if (ready) draw(performance.now());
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
    if (performance.now() - waveStart < ineiWaveDuration) {
      waveStart = -Infinity;
      void wave();
    }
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
      const low = renderer ? loadTexture("inei-wave-low.webp", 4).then(() => {
        lowReady = true;
      }).catch(() => { /* The middle pose can play without a low pose. */ }) : null;
      const departure = renderer ? loadTexture("inei-wave-start.webp", 6).then(() => {
        departureReady = true;
      }).catch(() => { /* The upper poses can play by themselves. */ }) : null;
      const [pose] = await Promise.all([loadTexture("inei-wave.webp", 1), lift, low, departure]);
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
    if (performance.now() - waveStart < ineiWaveDuration) return true;
    waveStart = performance.now();
    clearTimeout(waveTimer);
    if (ready) {
      refresh();
      waveTimer = setTimeout(refresh, ineiWaveDuration);
    } else {
      image.src = pose.src;
      waveTimer = setTimeout(() => { image.src = seated; }, ineiWaveDuration);
    }
    return true;
  }

  if (welcome) void loadWave();
  if (renderer) {
    loadTexture("inei-blink.webp", 2).then(() => {
      blinkReady = true;
    }).catch(() => { /* Continue without a blink if the lid texture cannot be read. */ });
    loadTexture("inei-smile.webp", 5).then(() => {
      smileReady = true;
      if (reduced.matches) refresh();
    }).catch(() => { /* Keep the original mouth if the smile cannot be read. */ });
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
