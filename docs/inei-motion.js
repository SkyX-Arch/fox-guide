"use strict";

// Brow, mouth corners, energy, head tilt, smile art, and breathing.
const ineiExpressions = {
  rest:    [ .10,  .02, .38, -.012, .00, .68],
  hello:   [ .83,  .43, .83,  .012, .85, .90],
  curious: [1.35, -.26, .67, -.062, .00, .74],
  playful: [-.18,  .75, 1.0, .046, 1.0, 1.0],
  cozy:    [-.65,  .28, .26, -.030, .14, .56]
};

const ineiReactions = {
  glance: { duration: 1620, gaze: .94, tilt: .032, ear: .06 },
  listen: { duration: 2160, gaze: .34, tilt: -.085, brow: .69, ear: .19 },
  smile: { duration: 1870, smile: .62, brow: .22, tilt: .019, breath: .004 },
  wonder: { duration: 1550, wonder: 1, brow: .66, ear: .14, breath: .009 },
  doze: { duration: 1930, blink: 490, brow: -.43, tilt: -.034, breath: -.008 },
  wink: { duration: 1420, wink: 440, smile: 1, tilt: .035, ear: .09 }
};
const ineiReactionChoices = {
  rest: ["glance", "listen", "smile", "doze"],
  hello: ["smile", "wonder", "glance", "listen"],
  curious: ["listen", "wonder", "glance", "smile"],
  playful: ["wink", "wonder", "smile", "glance"],
  cozy: ["doze", "smile", "listen", "glance"]
};

const ineiWaveDuration = 1610;
// Each cue holds one drawn pose. The return is slightly slower than the lift.
const ineiWaveCues = [
  { pose: 6, lift: 19, lower: 1580, inAtlas: true },
  { pose: 1, lift: 61, lower: 1490, inAtlas: true },
  { pose: 2, lift: 103, lower: 1428, inAtlas: true },
  { pose: 3, lift: 145, lower: 1364, image: "inei-wave-low.webp", slot: 4 },
  { pose: 4, lift: 191, lower: 1300, image: "inei-lift.webp", slot: 3 },
  { pose: 7, lift: 214, lower: 1239, inAtlas: true },
  { pose: 5, lift: 237, lower: 1170, image: "inei-wave.webp", slot: 1 }
];
const ineiWristCue = ineiWaveCues.at(-1);

function ineiEase(value) {
  const x = Math.max(0, Math.min(1, value));
  return x * x * (3 - 2 * x);
}

function ineiBlink(elapsed, hold, closing = 78, opening = 132) {
  return ineiEase(elapsed / closing) *
    ineiEase((closing + 18 + hold + opening - elapsed) / opening);
}

// The pivots below use the original illustration's normalized coordinates.
const ineiFragment = `
  precision mediump float;
  varying vec2 uv;
  uniform sampler2D seated, raised, lids, lifting, low, mouths, forelegs;
  uniform vec2 face;
  uniform vec4 motion;
  uniform vec2 detail;
  uniform vec3 posture;
  uniform vec3 wave;

  vec2 bend(vec2 p, vec2 pivot, vec2 radius, vec2 displacement) {
    float weight = 1.0 - smoothstep(0.0, 1.0, length((p - pivot) / radius));
    return p - displacement * weight;
  }

  vec2 brow(vec2 p, vec2 pivot, vec2 radius, float lift, float eyeLine) {
    // Keep the sample above the eyelid even at maximum lift.
    float offset = clamp(lift, -.012, max(0.0, eyeLine - p.y)) *
      (1.0 - smoothstep(eyeLine - .012, eyeLine, p.y));
    return bend(p, pivot, radius, vec2(.0, -offset));
  }

  vec2 turn(vec2 p, vec2 pivot, float angle, float weight) {
    float a = angle * weight;
    mat2 rotation = mat2(cos(a), sin(a), -sin(a), cos(a));
    return pivot + rotation * (p - pivot);
  }

  vec4 sprite(sampler2D source, vec2 p) {
    float inside = step(0.0, p.x) * step(p.x, 1.0) * step(0.0, p.y) * step(p.y, 1.0);
    return texture2D(source, p) * inside;
  }

  vec4 drawLid(vec4 base, vec2 p, vec2 center, vec2 radius, float slant, float closure) {
    if (closure == 0.0) return base;
    vec2 eye = (p - center) / radius;
    float feather = 1.0 - smoothstep(.79, 1.0, length(eye));
    if (feather == 0.0) return base;
    // Sweep the painted eyelid across a stationary iris, blending only along the moving edge.
    vec2 texel = (p * 1254.0 - vec2(552.0, 202.0)) / vec2(352.0, 208.0);
    vec2 atlas = vec2(texel.x * .5, texel.y);
    vec4 halfShut = sprite(lids, atlas);
    float curvedY = eye.y - slant * eye.x - .13 * eye.x * eye.x;
    float progress = closure < .5 ? closure * 2.0 : (closure - .5) * 2.0;
    float sweep = mix(-.75, .84, progress) + .85 * (pow(progress, 7.0) - pow(1.0 - progress, 7.0));
    float cover = 1.0 - smoothstep(sweep - .08, sweep + .08, curvedY);
    vec4 lid = closure < .5 ? mix(base, halfShut, cover) :
      mix(halfShut, sprite(lids, atlas + vec2(.5, .0)), cover);
    return mix(base, lid, feather);
  }

  vec4 raisedPaw(vec2 p) {
    // At the top of the reach, the muzzle is close to the moving paw in the texture.
    float edge = max(.716, .764 - (p.y - .302) * .88);
    float arm = smoothstep(edge - .005, edge + .005, p.x) * smoothstep(.295, .306, p.y);
    return sprite(raised, p) * mix(arm, 1.0, smoothstep(.405, .481, p.y));
  }

  vec2 forelegTexel(vec2 p) {
    return (p * 1254.0 - vec2(752.0, 318.0)) / vec2(398.0, 789.0);
  }

  vec4 forelegFrame(vec2 p, float index) {
    vec2 texel = forelegTexel(p);
    if (texel.x < 0.0 || texel.x > 1.0) return vec4(0.0);
    float tileX = clamp(texel.x, .5 / 398.0, 1.0 - .5 / 398.0);
    return sprite(forelegs, vec2((tileX + index) * .25, texel.y));
  }

  vec4 wavingPaw(vec2 p, out float pawHeight) {
    if (wave.x == 6.0) {
      pawHeight = .773;
      return forelegFrame(p, 0.0);
    }
    if (wave.x == 1.0) {
      pawHeight = .724;
      return forelegFrame(p, 1.0);
    }
    if (wave.x == 2.0) {
      pawHeight = .630;
      return forelegFrame(p, 2.0);
    }
    if (wave.x == 3.0) {
      pawHeight = .575;
      return sprite(low, forelegTexel(p));
    }
    if (wave.x == 4.0) {
      pawHeight = .462;
      return sprite(lifting, p);
    }
    if (wave.x == 7.0) {
      pawHeight = .406;
      return forelegFrame(p, 3.0);
    }
    pawHeight = .341;
    // Pivot only once the paw is up. Keep the whole palm on a single rotation.
    float forearm = smoothstep(.682, .722, p.x) * (1.0 - smoothstep(.401, .521, p.y));
    return raisedPaw(turn(p, vec2(.771, .407), wave.y, forearm));
  }

  float forelegBottom(float x) {
    float outward = smoothstep(.670, .779, x);
    if (wave.x == 6.0) return mix(.811, .745, smoothstep(.713, .756, x));
    if (wave.x == 1.0) {
      return mix(.749, .764, smoothstep(.666, .707, x)) - .027 * smoothstep(.745, .775, x);
    }
    if (wave.x == 2.0) return mix(.689, .663, outward);
    if (wave.x == 3.0) return mix(.652, .618, outward);
    if (wave.x == 4.0) return mix(.630, .554, outward);
    if (wave.x == 7.0) return mix(.610, .534, outward);
    return mix(.607, .497, outward);
  }

  void main() {
    vec2 body = (uv - .5) * 1.075 + .5;
    float chest = posture.y * (1.0 - smoothstep(.596, .651, body.y));
    vec2 p = bend(body, vec2(.59, .54), vec2(.205, .181), vec2(chest * .34, -chest));
    p = turn(p, vec2(.565, .437), posture.x, 1.0 - smoothstep(.382, .525, p.y));
    p = turn(p, vec2(.435, .181), motion.x,
      (1.0 - smoothstep(.07, .196, p.y)) * (1.0 - smoothstep(.42, .55, p.x)));
    p = turn(p, vec2(.632, .149), motion.y,
      (1.0 - smoothstep(.08, .180, p.y)) * smoothstep(.57, .68, p.x));
    float tailTip = smoothstep(.805, .91, p.y) * smoothstep(.37, .72, p.x);
    p = turn(p, vec2(.420, .902), motion.z, tailTip);
    p = brow(p, vec2(.515, .204), vec2(.056, .049), face.x * .012, .240);
    p = brow(p, vec2(.649, .167), vec2(.052, .044), face.x * .009, .192);
    float mouthMotion = face.y * smoothstep(.306, .329, p.y);
    p = bend(p, vec2(.585, .339), vec2(.055, .048), vec2(-mouthMotion * .010, -mouthMotion * .010));
    p = bend(p, vec2(.670, .328), vec2(.045, .045), vec2(mouthMotion * .008, -mouthMotion * .009));
    vec4 color = sprite(seated, p);

    if (wave.x > .0) {
      float seam = mix(.735, .631, smoothstep(.443, .710, body.y));
      float plantedToes = smoothstep(.737, .747, body.x) * smoothstep(.742, .759, body.y);
      float foreleg = smoothstep(seam - .009, seam + .016, body.x) *
        smoothstep(.258, .296, body.y) * (1.0 - smoothstep(.812, .847, body.y)) * (1.0 - plantedToes);
      if (foreleg > .0) {
        float pawHeight;
        vec4 paw = wavingPaw(body, pawHeight);
        float top = min(.585, pawHeight - .074);
        if (wave.x == 1.0 || wave.x == 6.0) {
          top = max(top, (pawHeight - .059) * smoothstep(.650, .734, body.x));
        }
        float reach = smoothstep(top, top + .020, body.y);
        // Only the area occluded by the resting foreleg needs a replacement.
        // Use the seated drawing for the visible hind leg and all planted toes.
        float coveredLeft = mix(.670, .627, smoothstep(.592, .757, body.y));
        float coveredRight = mix(.706, .723, smoothstep(.652, .795, body.y));
        float revealed = smoothstep(coveredLeft - .010, coveredLeft + .004, body.x) *
          (1.0 - smoothstep(coveredRight - .005, coveredRight + .008, body.x)) *
          smoothstep(.591, .644, body.y) * (1.0 - smoothstep(.808, .828, body.y));
        vec4 underArm = mix(color, sprite(raised, body), revealed);
        float bottom = forelegBottom(body.x);
        paw = mix(underArm, paw, 1.0 - smoothstep(bottom - .008, bottom + .006, body.y));
        if (wave.x == 6.0) {
          float contactEdge = mix(.870, .557, wave.z);
          reach *= smoothstep(contactEdge - .018, contactEdge + .018, body.y);
        }
        // The paw is a foreground layer near the muzzle, not a cutout in the face.
        vec4 overMuzzle = paw + color * (1.0 - paw.a);
        color = mix(color, mix(overMuzzle, paw, smoothstep(.375, .455, body.y)), foreleg * reach);
      }
    }
    if (detail.x > .0 || posture.z > .0) {
      float mouth = (1.0 - smoothstep(.72, 1.0, length((p - vec2(.630, .342)) / vec2(.054, .028)))) *
        smoothstep(.310, .328, p.y);
      // The atlas contains two crops from the same rectangle in the full illustration.
      vec2 mouthTexel = (p * 1254.0 - vec2(707.0, 376.0)) / vec2(165.0, 107.0);
      vec2 smile = vec2(clamp(mouthTexel.x, .0, 1.0) * .5, mouthTexel.y);
      vec2 surprised = smile + vec2(.5, .0);
      color = mix(color, sprite(mouths, smile), detail.x * mouth);
      color = mix(color, sprite(mouths, surprised), posture.z * mouth);
    }
    color = drawLid(color, p, vec2(.527, .274), vec2(.078, .052), -.04, motion.w);
    color = drawLid(color, p, vec2(.662, .231), vec2(.051, .060), -.39, detail.y);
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
  const textures = ["seated", "raised", "lids", "lifting", "low", "mouths", "forelegs"].map((name, slot) => {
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
    draw([brow, smile], movement) {
      gl.uniform2f(face, brow + movement.attention, smile);
      gl.uniform4f(motion, movement.ear, movement.fold, movement.tail, movement.nearLid);
      gl.uniform2f(detail, movement.smiling, movement.farLid);
      gl.uniform3f(posture, movement.tilt, movement.breath, movement.wonder);
      gl.uniform3f(wave, movement.paw, movement.wrist, movement.contact);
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
  const wavePoses = new Set();
  let mouthsReady = false;
  const start = performance.now();
  let reactionStart = 0;
  let nextReaction = start + 5400 + Math.random() * 3200;
  let reactionName;
  let moodStart = start;
  let moodTarget = ineiExpressions[hero.dataset.mood];
  let moodFrom = moodTarget;
  const expression = moodTarget.slice();

  function draw(now) {
    frame = 0;
    const waving = now - waveStart;
    const moving = !reduced.matches;
    const activeWave = waving >= 0 && waving < ineiWaveDuration;
    const moodName = hero.dataset.mood;
    const mood = ineiExpressions[moodName];
    if (mood !== moodTarget) {
      moodFrom = expression.slice();
      moodTarget = mood;
      moodStart = now;
    }
    const change = moving ? ineiEase((now - moodStart) / 560) : 1;
    for (let index = 0; index < expression.length; index++) {
      expression[index] = moodFrom[index] + (moodTarget[index] - moodFrom[index]) * change;
    }

    const [, , liveliness, headTilt, grin, breathing] = expression;
    if (moving && !activeWave && now >= nextReaction) {
      const choices = ineiReactionChoices[moodName].filter(name => name !== reactionName);
      reactionName = choices[Math.floor(Math.random() * choices.length)];
      reactionStart = now;
      nextReaction = now + ineiReactions[reactionName].duration + 5300 + Math.random() * 5100;
    }
    const reaction = ineiReactions[reactionName];
    const reactionAge = now - reactionStart;
    const pulse = moving && reaction ? ineiEase(reactionAge / 450) *
      ineiEase((reaction.duration - reactionAge) / 560) : 0;
    const time = (now - start) / 1000;
    const energy = moving ? liveliness : 0;
    const cycle = (now - start) % 14700;
    const idleGlance = moving ? ineiEase((cycle - 4480) / 220) * ineiEase((5630 - cycle) / 420) -
      .58 * ineiEase((cycle - 9930) / 210) * ineiEase((11030 - cycle) / 360) : 0;
    const slowBlink = 42 * (1 - liveliness);
    const dozeBlink = reaction?.blink ? ineiBlink(reactionAge - reaction.blink, 32, 142, 177) : 0;
    const naturalBlink = Math.max(ineiBlink(cycle - 2600, slowBlink),
      ineiBlink(cycle - 6810, slowBlink), ineiBlink(cycle - 11900, slowBlink),
      liveliness > .79 ? ineiBlink(cycle - 7110, 0) : 0, dozeBlink);
    const welcomeWink = ineiBlink(waving - 920, 68, 129, 178) * ineiEase((grin - .85) / .15);
    const warmth = activeWave && moving ? ineiEase(waving / 190) * ineiEase((ineiWaveDuration - waving) / 310) : 0;
    const acting = pulse * (1 - warmth);
    const glance = idleGlance * (1 - acting) + (reaction?.gaze ?? 0) * acting;
    const smile = grin + ((reaction?.smile ?? grin) - grin) * acting;
    const reactionWink = reaction?.wink ? ineiBlink(reactionAge - reaction.wink, 68, 129, 178) * (1 - warmth) : 0;
    const cue = activeWave && ineiWaveCues.findLast(({ pose, lift, lower }) =>
      wavePoses.has(pose) && (!moving || (waving >= lift && waving < lower)));
    const paw = cue ? cue.pose : 0;
    const contact = waving < 61 ? ineiEase((waving - 19) / 36) : 1 - ineiEase((waving - 1505) / 75);
    const { lift, lower } = ineiWristCue;
    const wristPhase = Math.max(0, Math.min(1, (waving - lift) / (lower - lift)));
    const wrist = moving && paw === ineiWristCue.pose ? Math.sin(wristPhase * Math.PI * 4) *
      Math.sin(wristPhase * Math.PI) * .173 : 0;
    const anticipation = moving && activeWave ? ineiEase(waving / 45) * ineiEase((145 - waving) / 100) : 0;
    const settle = moving && activeWave ? ineiEase((waving - 1245) / 249) *
      ineiEase((ineiWaveDuration - waving) / 121) : 0;
    const breath = Math.sin(time * (1.46 + .25 * liveliness)) * .007 * breathing;
    renderer.draw(expression, {
      ear: Math.sin(time * 2.4) * Math.pow((1 + Math.cos(time * 1.15)) / 2, 4) * .19 * energy +
        glance * .081 + (reaction?.ear ?? 0) * acting,
      fold: Math.sin(time * 2.9 + 1.2) * Math.pow((1 + Math.sin(time * 1.07)) / 2, 3) * .18 * energy - glance * .057,
      tail: Math.sin(time * (1.65 + energy)) * (.03 + .10 * energy) * Number(moving) + warmth * .032 - settle * .028,
      tilt: headTilt + (moving ? .008 * Math.sin(time * 1.4) : 0) + glance * .027 + warmth * .027 -
        anticipation * .017 + (reaction?.tilt ?? 0) * acting,
      breath: moving ? breath + warmth * .006 - anticipation * .009 - settle * .004 + (reaction?.breath ?? 0) * acting : 0,
      attention: .33 * Math.abs(glance) + .27 * warmth + (reaction?.brow ?? 0) * acting,
      smiling: mouthsReady ? Math.max(smile, .74 * warmth) : 0,
      wonder: mouthsReady ? (reaction?.wonder ?? 0) * acting : 0,
      nearLid: moving && blinkReady ? Math.max(naturalBlink, welcomeWink, reactionWink) : 0,
      farLid: moving && blinkReady ? naturalBlink : 0,
      paw,
      wrist,
      contact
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
      const { image: path, slot, pose: raised } = ineiWristCue;
      const intermediate = [];
      if (renderer) {
        intermediate.push(loadTexture("inei-forelegs.webp", 6).then(() => {
          for (const cue of ineiWaveCues) {
            if (cue.inAtlas) wavePoses.add(cue.pose);
          }
        }));
        for (const cue of ineiWaveCues.slice(0, -1)) {
          if (cue.inAtlas) continue;
          intermediate.push(loadTexture(cue.image, cue.slot).then(() => { wavePoses.add(cue.pose); }));
        }
      }
      const [pose] = await Promise.all([loadTexture(path, slot), Promise.allSettled(intermediate)]);
      wavePoses.add(raised);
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
    loadTexture("inei-eyelids.webp", 2).then(() => {
      blinkReady = true;
      if (reduced.matches) refresh();
    }).catch(() => { /* Continue without a blink if the lid texture cannot be read. */ });
    loadTexture("inei-mouths.webp", 5).then(() => {
      mouthsReady = true;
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
