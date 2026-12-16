import { fxMs } from "./fx-speed.js";
import { drawCrtDebugPage } from "./crt-debug-page.js";
import { CRT_CURVE, compile, entryFragmentSource, mesh, vertexSource } from "./crt-gl.js";
import { composeCrtSlide, keepCrtPage, takeCrtSlide } from "./crt-slide.js";
import { createLogoNoise } from "./logo-noise-renderer.js";
// Local opt-in prototype: draw the existing title layout onto a curved WebGL viewport.
// The original HTML buttons remain in the document for keyboard and screen-reader use.
// The page is drawn in 2D and uploaded only when it changes (a hover, focus, the size, the fonts, the options, a
// glitch or a slide in progress); the other frames move only the glass's time. The logo noise plays in the glass's
// own context, drawn into a texture the glass lays under a hole the page leaves for it: one context, and nothing read
// back from the GPU while it plays.
const BUTTON_GLITCH_MS = 220;
// Texture units: 0 the page, 2 the noise frame, 3 and 4 the noise's logo and video.
const NOISE_UNIT = 2;
const NOISE_UNITS = [3, 4];
const PAGE_SLIDE_MS = 320;
const MENU_FONT = 'SZDotGothic, "Yu Gothic UI", sans-serif';
const POINTER_ACTIVATION_SLOP = 12;

function localRect(node, frame) {
  const rect = node.getBoundingClientRect();
  return { x: rect.left - frame.left, y: rect.top - frame.top, width: rect.width, height: rect.height };
}

function drawIcon(ctx, svg, frame, color) {
  if (!svg) return;
  const box = localRect(svg, frame);
  ctx.save();
  ctx.translate(box.x, box.y);
  ctx.scale(box.width / 34, box.height / 34);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.55;
  ctx.lineCap = "square";
  ctx.lineJoin = "miter";
  for (const path of svg.querySelectorAll("path")) ctx.stroke(new Path2D(path.getAttribute("d")));
  ctx.restore();
}

export function shouldActivateCrtPointer(start, end, maxDistance = POINTER_ACTIVATION_SLOP) {
  if (!start?.target || start.pointerId !== end?.pointerId || start.target !== end.target) return false;
  return Math.hypot(end.clientX - start.clientX, end.clientY - start.clientY) <= maxDistance;
}

export function activateCrtTarget(target, createEvent = () => new MouseEvent("click", {
  bubbles: true,
  cancelable: true,
  view: window
})) {
  if (!target || typeof target.dispatchEvent !== "function") return false;
  target.focus?.({ preventScroll: true });
  return target.dispatchEvent(createEvent());
}

function mount(entry, initialOptions = {}) {
  const inner = entry.querySelector(".r2-entry-inner");
  const logo = entry.querySelector(".r2-intro img");
  const logoNoise = entry.querySelector(".r2-logo-canvas");
  const buttons = [...entry.querySelectorAll(".r2-mode-grid>button")];
  const menuButton = entry.parentElement?.querySelector('.r2-utilities [data-live="options"]');
  if (!inner || !logo || buttons.length !== 4 || !menuButton) return null;
  const canvas = document.createElement("canvas");
  canvas.className = "r2-crt-viewport";
  canvas.setAttribute("aria-hidden", "true");
  const gl = canvas.getContext("webgl", { alpha: false, antialias: true, powerPreference: "low-power" });
  if (!gl) return null;

  let program, vertex, fragment, buffer, texture, uniforms, attributes, vertexCount;
  try {
    vertex = compile(gl, gl.VERTEX_SHADER, vertexSource);
    fragment = compile(gl, gl.FRAGMENT_SHADER, entryFragmentSource);
    program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const vertices = mesh();
    buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    attributes = [["a_position", 0], ["a_uv", 2]].map(([name, offset]) => [gl.getAttribLocation(program, name), offset * 4]);
    for (const [location, offset] of attributes) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 16, offset);
    }
    // Looked up once; the constant ones are set once.
    gl.uniform1f(gl.getUniformLocation(program, "u_curve"), CRT_CURVE);
    gl.uniform1i(gl.getUniformLocation(program, "u_title"), 0);
    gl.uniform1i(gl.getUniformLocation(program, "u_noise"), NOISE_UNIT);
    uniforms = { time: gl.getUniformLocation(program, "u_time"), noiseBox: gl.getUniformLocation(program, "u_noiseBox"), noiseOn: gl.getUniformLocation(program, "u_noiseOn") };
    gl.clearColor(0, 0, 0, 1);
    texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    // The mesh UV already uses the 2D canvas's top-left origin.
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    vertexCount = vertices.length / 4;
    canvas.dataset.vertices = String(vertexCount);
  } catch (error) {
    console.warn("Curved title viewport unavailable; using HTML.", error);
    if (buffer) gl.deleteBuffer(buffer);
    if (texture) gl.deleteTexture(texture);
    if (program) gl.deleteProgram(program);
    if (vertex) gl.deleteShader(vertex);
    if (fragment) gl.deleteShader(fragment);
    return null;
  }

  const source = document.createElement("canvas");
  const ctx = source.getContext("2d");
  const menuSource = document.createElement("canvas");
  const menuCtx = menuSource.getContext("2d");
  const dotTile = document.createElement("canvas");
  dotTile.width = dotTile.height = 3;
  const dotCtx = dotTile.getContext("2d");
  dotCtx.fillStyle = "#00ff00";
  dotCtx.beginPath();
  dotCtx.arc(1.5, 1.5, 1.35, 0, Math.PI * 2);
  dotCtx.fill();
  const dotPattern = menuCtx.createPattern(dotTile, "repeat");
  let hovered = null;
  let disposed = false;
  let frameId = 0;
  let lastFrame = 0;
  // The page needs painting again; true until a page has been painted, and while a glitch or a slide moves.
  let dirty = true;
  let paintedDpr = 0;
  let pageScale = 1;
  // The glass's program and buffer are bound (the noise binds its own to draw).
  let glassBound = true;
  const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  let noise = null, noiseFile = null, noiseFailed = false;
  // The page painted last left the hole for the noise; its box, and the logo's, in CSS px within the frame.
  let noiseShown = false, noiseBox = null, logoBox = null;
  let noiseFbo = null, noiseTexture = null, noiseWidth = 0, noiseHeight = 0;
  let noiseUv = null, noiseSent = null;
  let options = initialOptions;
  let ready = false;
  let pressed = null;
  let menuTargets = [];
  // Each menu page keeps its own scroll; `slide` is the page change in progress.
  const scrolls = { options: 0, debug: 0 };
  let menuPage = "options";
  let slide = null;
  let menuScrollMax = 0;
  let lastFocusedItem = null;
  const glitchStart = new Map();
  // Coming back from a flow screen, the title slides in over its last page (crt-slide.js), from its first drawn frame.
  let screenSlide;
  const listeners = [];
  const listen = (node, type, handler) => { node.addEventListener(type, handler); listeners.push([node, type, handler]); };
  const touch = () => { dirty = true; };
  const observer = new ResizeObserver(() => redraw());

  function publishReady(next, force = false) {
    entry.classList.toggle("r2-entry-crt-ready", next);
    if (!force && ready === next) return;
    ready = next;
    options.onReadyChange?.(next);
  }

  // A drawn page, onto the glass's texture (alpha premultiplied: the hole's half-cleared edge lies over the noise as
  // the 2D canvas holds it).
  function upload(image) {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  }

  // Bends the page last uploaded onto the glass, at this moment (the noise moves on first when a frame of it is due).
  function show(now) {
    if (noiseShown && noise?.advance(now)) renderNoise();
    if (!glassBound) {
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      for (const [location, offset] of attributes) {
        gl.enableVertexAttribArray(location);
        gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 16, offset);
      }
      glassBound = true;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(uniforms.time, now / 1000);
    const box = noiseShown ? noiseUv : null;
    if (box?.join() !== noiseSent?.join()) {
      noiseSent = box;
      gl.uniform1f(uniforms.noiseOn, box ? 1 : 0);
      if (box) gl.uniform4f(uniforms.noiseBox, ...box);
    }
    gl.drawArrays(gl.TRIANGLES, 0, vertexCount);
  }

  // The logo noise, in this context (entry-logo-glitch.js plays it on its own canvas only where there is no glass).
  function syncNoise() {
    const wanted = options.logoNoise;
    if (!wanted || motion?.matches) { dropNoise(); return; }
    const file = wanted.videoFile ?? null;
    if (file !== noiseFile) { dropNoise(); noiseFailed = false; noiseFile = file; }
    if (!noise && !noiseFailed) {
      noise = createLogoNoise(gl, { logoUrl: logo.src, profile: wanted.profile ?? "random", videoFile: file, units: NOISE_UNITS });
      glassBound = false;
      if (noise) noise.setHidden(document.hidden);
      else noiseFailed = true;
    }
    noise?.setProfile(wanted.profile ?? "random");
  }
  function dropNoise() {
    if (!noise) return;
    noise.dispose();
    noise = null;
    dirty = true;
  }
  const noiseReady = () => Boolean(noise?.ready && !motion?.matches);

  // The noise frame's texture and framebuffer, at the noise box's size in page pixels.
  function sizeNoise() {
    const width = Math.max(1, Math.round(noiseBox.width * pageScale));
    const height = Math.max(1, Math.round(noiseBox.height * pageScale));
    if (width === noiseWidth && height === noiseHeight) return true;
    if (!noiseFbo) {
      noiseTexture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + NOISE_UNIT);
      gl.bindTexture(gl.TEXTURE_2D, noiseTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      noiseFbo = gl.createFramebuffer();
    }
    gl.activeTexture(gl.TEXTURE0 + NOISE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, noiseTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, noiseFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, noiseTexture, 0);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!complete) { noiseFailed = true; dropNoise(); noiseWidth = noiseHeight = 0; return false; }
    noiseWidth = width;
    noiseHeight = height;
    return true;
  }
  function renderNoise() {
    gl.bindFramebuffer(gl.FRAMEBUFFER, noiseFbo);
    const drawn = noise.render(noiseWidth, noiseHeight, noiseBox.width, noiseBox.height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    glassBound = false;
    return drawn;
  }
  // Leaving, the page is kept for the next screen's slide (crt-slide.js): the hole gets the noise frame shown last (read
  // back once), or the still logo when the context is gone.
  function fillHole() {
    if (!noiseShown || !noiseBox) return;
    let picture = null;
    if (noiseFbo && !gl.isContextLost()) {
      const row = noiseWidth * 4;
      const pixels = new Uint8Array(row * noiseHeight);
      gl.bindFramebuffer(gl.FRAMEBUFFER, noiseFbo);
      gl.readPixels(0, 0, noiseWidth, noiseHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const image = new ImageData(noiseWidth, noiseHeight);
      for (let y = 0; y < noiseHeight; y += 1) image.data.set(pixels.subarray((noiseHeight - 1 - y) * row, (noiseHeight - y) * row), y * row);
      picture = document.createElement("canvas");
      picture.width = noiseWidth;
      picture.height = noiseHeight;
      picture.getContext("2d").putImageData(image, 0, 0);
    }
    ctx.save();
    // The paper first, over whole device pixels: the hole's edge pixels were cleared only in part, and the picture
    // covers them only in part.
    const left = Math.floor(noiseBox.x * pageScale), top = Math.floor(noiseBox.y * pageScale);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#fff";
    ctx.fillRect(left, top, Math.ceil((noiseBox.x + noiseBox.width) * pageScale) - left, Math.ceil((noiseBox.y + noiseBox.height) * pageScale) - top);
    ctx.setTransform(pageScale, 0, 0, pageScale, 0, 0);
    if (picture) ctx.drawImage(picture, noiseBox.x, noiseBox.y, noiseBox.width, noiseBox.height);
    else if (logoBox) ctx.drawImage(logo, logoBox.x, logoBox.y, logoBox.width, logoBox.height);
    ctx.restore();
  }

  // Until the logo has loaded, the glass keeps the screen just left (an empty glass would show black); the slide starts
  // once the title can be drawn.
  function holdLeftPage() {
    if (screenSlide === undefined) screenSlide = takeCrtSlide("entry");
    if (!screenSlide) return;
    const { page } = screenSlide;
    if (canvas.width !== page.width || canvas.height !== page.height) canvas.width = page.width, canvas.height = page.height;
    noiseShown = false;
    upload(page);
    show(performance.now());
    screenSlide.at = performance.now();
  }

  // Paints the page and uploads it, then shows it. The page stays dirty while something on it moves.
  function redraw() {
    if (disposed || !entry.isConnected) return;
    dirty = true;
    if (!logo.complete || !logo.naturalWidth) { holdLeftPage(); return; }
    const frame = entry.getBoundingClientRect();
    if (frame.width < 1 || frame.height < 1) return;
    let moving = false;
    paintedDpr = devicePixelRatio || 1;
    const scale = pageScale = Math.min(paintedDpr, 1.5, 2048 / frame.width, 1536 / frame.height);
    const width = Math.max(1, Math.round(frame.width * scale));
    const height = Math.max(1, Math.round(frame.height * scale));
    if (canvas.width !== width || canvas.height !== height) canvas.width = width, canvas.height = height;
    if (source.width !== width || source.height !== height) source.width = width, source.height = height;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, frame.width, frame.height);
    logoBox = localRect(logo, frame);
    noiseBox = logoNoise ? localRect(logoNoise, frame) : null;
    noiseShown = Boolean(noiseBox && noiseBox.width >= 1 && noiseBox.height >= 1 && noiseReady()) && sizeNoise() && renderNoise();
    if (noiseShown) ctx.clearRect(noiseBox.x, noiseBox.y, noiseBox.width, noiseBox.height);
    else ctx.drawImage(logo, logoBox.x, logoBox.y, logoBox.width, logoBox.height);
    for (const [index, button] of buttons.entries()) {
      const box = localRect(button, frame);
      const active = button === hovered || button === document.activeElement;
      const glitchAge = performance.now() - (glitchStart.get(button) ?? -Infinity);
      const glitching = glitchAge >= 0 && glitchAge < fxMs(BUTTON_GLITCH_MS);
      if (glitching) moving = true;
      const ink = active ? "#fff" : "#111820";
      if (active) {
        ctx.fillStyle = "#111820";
        ctx.fillRect(box.x, box.y, box.width, box.height);
      }
      if (button === document.activeElement) {
        ctx.strokeStyle = "#111820";
        ctx.lineWidth = 2;
        ctx.strokeRect(box.x - 2, box.y - 2, box.width + 4, box.height + 4);
      }
      if (glitching) {
        const phase = Math.floor(glitchAge / 36);
        ctx.save();
        ctx.beginPath();
        ctx.rect(box.x, box.y, box.width, box.height);
        ctx.clip();
        for (let line = 0; line < 3; line += 1) {
          const bandY = box.y + ((phase * 17 + line * 23 + index * 11) % Math.max(1, box.height));
          const bandX = box.x + ((phase * 37 + line * 53) % Math.max(1, box.width * .28));
          ctx.fillStyle = active ? "rgba(255,255,255,.43)" : "rgba(17,24,32,.32)";
          ctx.fillRect(bandX, bandY, box.width * (.72 - line * .09), line === 0 ? 4 : 2);
        }
        ctx.restore();
      }
      drawIcon(ctx, button.querySelector("svg"), frame, ink);
      const strong = button.querySelector("strong");
      const textBox = localRect(strong, frame);
      const style = getComputedStyle(strong);
      ctx.fillStyle = ink;
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const text = strong.textContent.trim();
      const centerX = textBox.x + textBox.width / 2;
      const centerY = textBox.y + textBox.height / 2;
      if (glitching) {
        ctx.fillStyle = "rgba(72,232,246,.8)";
        ctx.fillText(text, centerX + 3, centerY - 1, textBox.width);
        ctx.fillStyle = "rgba(250,79,172,.75)";
        ctx.fillText(text, centerX - 3, centerY + 1, textBox.width);
      }
      ctx.fillStyle = ink;
      ctx.fillText(text, centerX + (glitching ? [0,2,-2,1,-1,0][Math.floor(glitchAge / 36) % 6] : 0), centerY, textBox.width);
    }
    const menuBox = localRect(menuButton, frame);
    if (menuBox.width > 0 && menuBox.height > 0) {
      const menuWidth = Math.max(1, Math.round(menuBox.width));
      const menuHeight = Math.max(1, Math.round(menuBox.height));
      if (menuSource.width !== menuWidth || menuSource.height !== menuHeight) menuSource.width = menuWidth, menuSource.height = menuHeight;
      menuCtx.clearRect(0, 0, menuWidth, menuHeight);
      const active = menuButton === hovered || menuButton === document.activeElement;
      if (active) {
        menuCtx.fillStyle = "#00ff00";
        menuCtx.fillRect(0, 0, menuWidth, menuHeight);
      }
      const style = getComputedStyle(menuButton);
      menuCtx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      menuCtx.textAlign = "center";
      menuCtx.textBaseline = "middle";
      menuCtx.fillStyle = active ? "#071015" : "#00ff00";
      menuCtx.fillText(menuButton.textContent.trim(), menuWidth / 2, menuHeight / 2, menuWidth - 4);
      if (!active) {
        menuCtx.globalCompositeOperation = "source-in";
        menuCtx.fillStyle = dotPattern;
        menuCtx.fillRect(0, 0, menuWidth, menuHeight);
        menuCtx.globalCompositeOperation = "source-over";
      }
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(menuSource, menuBox.x, menuBox.y, menuBox.width, menuBox.height);
      ctx.imageSmoothingEnabled = true;
    }
    menuTargets = [];
    if (!options.menuOpen) { menuPage = "options"; slide = null; scrolls.options = 0; scrolls.debug = 0; menuScrollMax = 0; }
    if (options.menuOpen) {
      const panel = { x: frame.width * .26, y: frame.height * .145, width: frame.width * .48, height: frame.height * .71 };
      const unit = frame.height;
      ctx.fillStyle = "rgba(4, 13, 18, .87)";
      ctx.fillRect(panel.x, panel.y, panel.width, panel.height);
      ctx.strokeStyle = "#00ff00";
      ctx.lineWidth = Math.max(1, unit * .002);
      ctx.strokeRect(panel.x, panel.y, panel.width, panel.height);
      // The options and the debug page slide like the HTML window's pages (debug-view.js): デバッグ ▶ sends the
      // options out to the left and brings the debug page in from the right, ◀ 戻る the other way, at the effect
      // speed. Only the page at rest takes the pointer.
      const wanted = options.debugOpen ? "debug" : "options";
      if (wanted !== menuPage) { slide = { from: menuPage, to: wanted, at: performance.now() }; menuPage = wanted; scrolls[wanted] = 0; lastFocusedItem = null; }
      const progress = slide ? Math.min(1, (performance.now() - slide.at) / fxMs(PAGE_SLIDE_MS)) : 1;
      if (progress >= 1) slide = null;
      const eased = progress < .5 ? 2 * progress * progress : 1 - (-2 * progress + 2) ** 2 / 2;
      const focusedIn = selector => entry.parentElement?.querySelector(`.r2-title-options ${selector}`) === document.activeElement;
      const view = { top: panel.y + panel.height * .2, bottom: panel.y + panel.height * .97 };
      const left = panel.x + panel.width * .07;
      const width = panel.width * .86;
      const header = (title, titleX, button, live) => {
        ctx.fillStyle = "#00ff00";
        ctx.font = `400 ${Math.max(15, unit * .047)}px ${MENU_FONT}`;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(title, titleX, panel.y + panel.height * .105);
        ctx.font = `400 ${Math.max(12, unit * .035)}px ${MENU_FONT}`;
        if (focusedIn(button.selector)) { ctx.fillStyle = "rgba(0,255,0,.14)"; ctx.fillRect(button.box.x, button.box.y, button.box.width, button.box.height); ctx.fillStyle = "#00ff00"; }
        ctx.fillText(button.label, button.box.x, button.box.y + button.box.height / 2);
        if (live) menuTargets.push({ box: button.box, selector: button.selector });
        ctx.strokeStyle = "rgba(0,255,0,.6)";
        ctx.beginPath(); ctx.moveTo(panel.x + panel.width * .06, panel.y + panel.height * .18); ctx.lineTo(panel.x + panel.width * .94, panel.y + panel.height * .18); ctx.stroke();
      };
      const scrollbar = maxScroll => {
        if (maxScroll <= 0) return;
        const track = { x: panel.x + panel.width * .975, y: view.top, height: view.bottom - view.top };
        const thumb = track.height * (track.height / (track.height + maxScroll));
        ctx.fillStyle = "rgba(0,255,0,.18)";
        ctx.fillRect(track.x, track.y, Math.max(2, unit * .004), track.height);
        ctx.fillStyle = "#00ff00";
        ctx.fillRect(track.x, track.y + (track.height - thumb) * (scrolls[menuPage] / maxScroll), Math.max(2, unit * .004), thumb);
      };
      const drawOptionsPage = (dx, live) => {
        ctx.save();
        ctx.translate(dx, 0);
        header("オプション", panel.x + panel.width * .07, { label: "閉じる", selector: '[data-live="close-options"]', box: { x: panel.x + panel.width * .81, y: panel.y + panel.height * .045, width: panel.width * .14, height: panel.height * .12 } }, live);
        // Rows sit in a list that scrolls under the header when it outgrows the panel. デバッグ ▶ is the first row,
        // in view as the menu opens.
        const rowGap = panel.height * .084;
        const rowHeight = panel.height * .07;
        const counts = options.storedCounts ?? { logs: 0, replays: 0 };
        const toggles = [
          ["全画面", Boolean(options.fullscreen), '[data-live="fullscreen"]'],
          ["PC版", options.view === "pc", '[data-view="pc"]'],
          ["モバイル版", options.view === "mobile", '[data-view="mobile"]'],
          ["通常タップで詳細", Boolean(options.tapDetails), '[data-title-tap-details]'],
          ["演出", Boolean(options.effectsEnabled), '[data-toggle-effects]'],
          // Only where the Discord login is offered (config/discord-login.js); on until the player turns it off.
          ...(options.discordLogin ? [["アイコンを相手に見せる", options.showAvatar !== false, '[data-toggle-show-avatar]']] : [])
        ];
        const items = [];
        let cursor = panel.height * .04;
        items.push({ kind: "open", label: "デバッグ", selector: "[data-debug-open]", y: cursor }); cursor += rowGap;
        for (const [label, checked, selector] of toggles) { items.push({ kind: "toggle", label, checked, selector, y: cursor }); cursor += rowGap; }
        items.push({ kind: "volume", y: cursor + panel.height * .03 }); cursor += panel.height * .2;
        for (const [label, kind] of [["対戦ログ", "logs"], ["対戦リプレイ", "replays"]]) {
          items.push({ kind: "record", label, count: counts[kind] ?? 0, selector: `[data-stored-export="${kind}"]`, y: cursor }); cursor += rowGap;
        }
        items.push({ kind: "toggle", label: "対戦後に対戦ログを送信", checked: Boolean(options.sendMatchLogs), selector: "[data-toggle-send-logs]", y: cursor }); cursor += rowGap;
        // The privacy page (a new tab), wherever the Discord login is offered.
        if (options.discordLogin) { items.push({ kind: "open", label: "プライバシーについて", selector: "[data-privacy-link]", y: cursor }); cursor += rowGap; }
        const maxScroll = Math.max(0, cursor + panel.height * .02 - (view.bottom - view.top));
        const focusedItem = live ? items.find(item => item.selector && focusedIn(item.selector)) : null;
        if (live) {
          if (focusedItem && focusedItem.selector !== lastFocusedItem) {
            if (focusedItem.y < scrolls.options) scrolls.options = focusedItem.y;
            else if (focusedItem.y + rowHeight > scrolls.options + view.bottom - view.top) scrolls.options = focusedItem.y + rowHeight - (view.bottom - view.top);
          }
          lastFocusedItem = focusedItem?.selector ?? null;
          menuScrollMax = maxScroll;
        }
        scrolls.options = Math.max(0, Math.min(maxScroll, scrolls.options));
        const visible = box => box.y >= view.top - 1 && box.y + box.height <= view.bottom + 1;
        const target = (box, selector) => { if (live && visible(box)) menuTargets.push({ box, selector }); };
        ctx.save();
        ctx.beginPath();
        ctx.rect(panel.x, view.top, panel.width, view.bottom - view.top);
        ctx.clip();
        const checkbox = (box, checked) => {
          const size = Math.min(rowHeight * .75, unit * .044);
          const cx = box.x + box.width - size;
          const cy = box.y + (rowHeight - size) / 2;
          ctx.strokeStyle = "#00ff00";
          ctx.lineWidth = Math.max(1.5, unit * .003);
          ctx.strokeRect(cx, cy, size, size);
          if (checked) { ctx.beginPath(); ctx.moveTo(cx + size * .18, cy + size * .51); ctx.lineTo(cx + size * .43, cy + size * .75); ctx.lineTo(cx + size * .85, cy + size * .18); ctx.stroke(); }
        };
        for (const item of items) {
          const y = view.top + item.y - scrolls.options;
          if (item.kind === "volume") {
            ctx.fillStyle = "#e8ffe8";
            ctx.textAlign = "left";
            ctx.font = `400 ${Math.max(13, unit * .037)}px ${MENU_FONT}`;
            ctx.fillText(`音量  ${options.masterVolume ?? 7}/10`, left, y);
            const barsY = y + panel.height * .055;
            const barGap = Math.max(2, unit * .005);
            const barWidth = (width - barGap * 9) / 10;
            const barHeight = panel.height * .074;
            for (let index = 0; index < 10; index += 1) {
              const box = { x: left + index * (barWidth + barGap), y: barsY, width: barWidth, height: barHeight };
              ctx.fillStyle = index < (options.masterVolume ?? 7) ? "#00ff00" : "#183b2e";
              ctx.fillRect(box.x, box.y, box.width, box.height);
              target(box, `[data-volume="${index + 1}"]`);
            }
            continue;
          }
          ctx.font = `400 ${Math.max(14, unit * .041)}px ${MENU_FONT}`;
          const row = { x: left, y, width, height: rowHeight };
          const focused = item === focusedItem;
          if (item.kind === "record") {
            const button = { x: left + width * .68, y, width: width * .32, height: rowHeight };
            if (focused) { ctx.fillStyle = "rgba(0,255,0,.14)"; ctx.fillRect(button.x, button.y, button.width, button.height); }
            ctx.fillStyle = "#e8ffe8";
            ctx.textAlign = "left";
            ctx.fillText(item.label, left, y + rowHeight / 2, width * .4);
            ctx.fillStyle = "#00ff00";
            ctx.textAlign = "right";
            ctx.fillText(`${item.count}件`, left + width * .64, y + rowHeight / 2);
            ctx.strokeStyle = item.count ? "#00ff00" : "#2f6b46";
            ctx.lineWidth = Math.max(1, unit * .002);
            ctx.strokeRect(button.x, button.y, button.width, button.height);
            ctx.fillStyle = item.count ? "#e8ffe8" : "#5d7f68";
            ctx.textAlign = "center";
            ctx.font = `400 ${Math.max(12, unit * .033)}px ${MENU_FONT}`;
            ctx.fillText("書き出す", button.x + button.width / 2, y + rowHeight / 2, button.width - 4);
            if (item.count) target(button, item.selector);
            continue;
          }
          if (focused) { ctx.fillStyle = "rgba(0,255,0,.14)"; ctx.fillRect(row.x, row.y, row.width, row.height); }
          ctx.fillStyle = "#e8ffe8";
          ctx.textAlign = "left";
          ctx.fillText(item.label, left, y + rowHeight / 2, width * .84);
          if (item.kind === "open") { ctx.fillStyle = "#00ff00"; ctx.textAlign = "right"; ctx.fillText("▶", left + width, y + rowHeight / 2); }
          else checkbox(row, item.checked);
          target(row, item.selector);
        }
        ctx.restore();
        if (live) scrollbar(maxScroll);
        ctx.restore();
      };
      const drawDebugPage = (dx, live) => {
        ctx.save();
        ctx.translate(dx, 0);
        header("デバッグ", panel.x + panel.width * .3, { label: "◀ 戻る", selector: "[data-debug-close]", box: { x: panel.x + panel.width * .06, y: panel.y + panel.height * .045, width: panel.width * .2, height: panel.height * .12 } }, live);
        const area = { left, width, top: view.top, bottom: view.bottom, unit, font: MENU_FONT };
        const debug = options.debug ?? {};
        const laidOut = drawCrtDebugPage(ctx, debug, area, { scroll: scrolls.debug, paint: false });
        const maxScroll = Math.max(0, laidOut.height - (view.bottom - view.top));
        const focusedItem = live ? laidOut.all.find(item => focusedIn(item.selector)) : null;
        if (live) {
          if (focusedItem && focusedItem.selector !== lastFocusedItem) {
            if (focusedItem.y < scrolls.debug) scrolls.debug = focusedItem.y;
            else if (focusedItem.y + focusedItem.height > scrolls.debug + view.bottom - view.top) scrolls.debug = focusedItem.y + focusedItem.height - (view.bottom - view.top);
          }
          lastFocusedItem = focusedItem?.selector ?? null;
          menuScrollMax = maxScroll;
        }
        scrolls.debug = Math.max(0, Math.min(maxScroll, scrolls.debug));
        ctx.save();
        ctx.beginPath();
        ctx.rect(panel.x, view.top, panel.width, view.bottom - view.top);
        ctx.clip();
        const drawn = drawCrtDebugPage(ctx, debug, area, { scroll: scrolls.debug, focused: focusedItem?.selector ?? null });
        ctx.restore();
        if (live) { menuTargets.push(...drawn.targets); scrollbar(maxScroll); }
        ctx.restore();
      };
      const pages = { options: drawOptionsPage, debug: drawDebugPage };
      ctx.save();
      ctx.beginPath();
      ctx.rect(panel.x, panel.y, panel.width, panel.height);
      ctx.clip();
      if (slide) {
        moving = true;
        const side = slide.to === "debug" ? 1 : -1;
        pages[slide.from](-side * eased * panel.width, false);
        pages[slide.to](side * (1 - eased) * panel.width, false);
      } else pages[menuPage](0, true);
      ctx.restore();
    }
    if (screenSlide === undefined) screenSlide = takeCrtSlide("entry");
    let slideX = 0;
    if (screenSlide) {
      // The hole slides with the page, and the noise box on the glass with it.
      const hole = noiseShown ? { x: noiseBox.x * scale, y: noiseBox.y * scale, width: noiseBox.width * scale, height: noiseBox.height * scale } : null;
      if (composeCrtSlide(source, screenSlide, hole)) { moving = true; slideX = screenSlide.dx; } else screenSlide = null;
    }
    noiseUv = noiseShown ? [(noiseBox.x * scale + slideX) / width, noiseBox.y * scale / height, noiseBox.width * scale / width, noiseBox.height * scale / height] : null;
    upload(source);
    show(performance.now());
    publishReady(true, !entry.classList.contains("r2-entry-crt-ready"));
    dirty = moving;
  }

  // Invert the radial perspective so a pointer on a rendered button reaches
  // its actual HTML button instead of relying on an approximate overlay hitbox.
  function sourcePoint(event) {
    const box = canvas.getBoundingClientRect();
    const screenX = (event.clientX - box.left) / box.width * 2 - 1;
    const screenY = 1 - (event.clientY - box.top) / box.height * 2;
    let x = screenX, y = screenY;
    for (let i = 0; i < 8; i += 1) {
      const factor = 1 + CRT_CURVE * (x * x + y * y);
      x = screenX * factor;
      y = screenY * factor;
    }
    return { x: (x + 1) / 2 * box.width, y: (1 - y) / 2 * box.height };
  }

  function targetAt(event) {
    const point = sourcePoint(event);
    const frame = entry.getBoundingClientRect();
    if (options.menuOpen) {
      const target = menuTargets.find(({ box }) => point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height);
      return target ? entry.parentElement?.querySelector(`.r2-title-options ${target.selector}`) ?? null : null;
    }
    return [...buttons, menuButton].find(button => {
      const box = localRect(button, frame);
      return point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;
    }) ?? null;
  }

  listen(canvas, "wheel", event => {
    if (!options.menuOpen || !menuScrollMax) return;
    event.preventDefault();
    scrolls[menuPage] = Math.max(0, Math.min(menuScrollMax, scrolls[menuPage] + event.deltaY * .5));
    redraw();
  });
  listen(canvas, "pointermove", event => {
    if (!pressed || !options.menuOpen || !menuScrollMax || pressed.pointerId !== event.pointerId) return;
    const box = canvas.getBoundingClientRect();
    const scale = entry.getBoundingClientRect().height / Math.max(1, box.height);
    scrolls[menuPage] = Math.max(0, Math.min(menuScrollMax, scrolls[menuPage] - (event.clientY - (pressed.lastY ?? pressed.clientY)) * scale));
    pressed.lastY = event.clientY;
    redraw();
  });
  listen(canvas, "pointermove", event => { const next = targetAt(event); if (next !== hovered) { hovered = next; if (next) glitchStart.set(next, performance.now()); canvas.style.cursor = next ? "pointer" : "default"; redraw(); } });
  listen(canvas, "pointerdown", event => {
    if (event.button !== 0) return;
    pressed = { pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, target: targetAt(event) };
    try { canvas.setPointerCapture?.(event.pointerId); } catch { /* Synthetic pointer tests have no active native pointer. */ }
  });
  listen(canvas, "pointerup", event => {
    const end = { pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, target: targetAt(event) };
    const start = pressed;
    pressed = null;
    try { if (canvas.hasPointerCapture?.(event.pointerId)) canvas.releasePointerCapture(event.pointerId); } catch { /* Capture may already be released. */ }
    if (shouldActivateCrtPointer(start, end)) {
      event.preventDefault();
      activateCrtTarget(end.target);
    }
  });
  listen(canvas, "pointercancel", () => { pressed = null; });
  listen(canvas, "pointerleave", event => { if (!canvas.hasPointerCapture?.(event.pointerId)) pressed = null; hovered = null; redraw(); });
  listen(entry, "focusin", event => { if (buttons.includes(event.target)) glitchStart.set(event.target, performance.now()); redraw(); });
  listen(entry, "focusout", () => requestAnimationFrame(redraw));
  listen(menuButton, "focusin", redraw);
  listen(menuButton, "focusout", () => requestAnimationFrame(redraw));
  listen(logo, "load", redraw);
  // Focus moving in the title's hidden menu (.r2-title-options) is drawn on the glass too.
  listen(document, "focusin", touch);
  listen(document, "focusout", touch);
  listen(document, "visibilitychange", () => noise?.setHidden(document.hidden));
  if (motion) listen(motion, "change", () => { syncNoise(); dirty = true; });
  listen(canvas, "webglcontextlost", event => { event.preventDefault(); dispose(); });
  observer.observe(entry);
  entry.append(canvas);
  syncNoise();
  document.fonts.load('24px SZDotGothic', 'オプション全画面モバイル版通常タップで詳細演出音量閉じる対戦ログリプレイ件書き出す後に送信0123456789デバッグ◀▶戻る版保存したファイルを消して読み直すエラーの記録まとめてコピーメモリの見積もり更新合計描画の倍率演出のスピード×.%MB').then(redraw, redraw);
  document.fonts.ready.then(redraw);
  // 30 frames a second: the page is painted again only when it changed; otherwise the glass's time (and the noise) moves.
  function tick(now) {
    if (disposed) return;
    frameId = requestAnimationFrame(tick);
    if (document.hidden || (lastFrame && now - lastFrame < 1000 / 30)) return;
    lastFrame = now;
    if (noise?.failed) { noiseFailed = true; dropNoise(); }
    if (noiseShown !== noiseReady() || (devicePixelRatio || 1) !== paintedDpr) dirty = true;
    if (dirty) redraw();
    else if (ready) show(performance.now());
  }
  frameId = requestAnimationFrame(tick);

  function dispose() {
    if (disposed) return;
    disposed = true;
    fillHole();
    keepCrtPage(source, "entry");
    cancelAnimationFrame(frameId);
    observer.disconnect();
    for (const [node, type, handler] of listeners) node.removeEventListener(type, handler);
    publishReady(false);
    options = {};
    scrolls.options = 0; scrolls.debug = 0;
    canvas.remove();
    noise?.dispose(); noise = null;
    if (noiseFbo) gl.deleteFramebuffer(noiseFbo);
    if (noiseTexture) gl.deleteTexture(noiseTexture);
    gl.deleteTexture(texture); gl.deleteBuffer(buffer); gl.deleteProgram(program);
    gl.deleteShader(vertex); gl.deleteShader(fragment);
  }
  return { dispose, redraw, setOptions(next) { options = next; syncNoise(); redraw(); } };
}

let active = null;
let activeEntry = null;
export function syncEntryCrtViewport(root, enabled, options = {}) {
  const entry = enabled ? root.querySelector(".r2-entry") : null;
  if (entry !== activeEntry) {
    active?.dispose();
    active = null;
    activeEntry = entry;
  }
  if (entry && active && !entry.querySelector(".r2-crt-viewport")) {
    active.dispose();
    active = null;
  }
  if (entry && !active) active = mount(entry, options);
  else active?.setOptions(options);
  // True while the glass shows the title (and plays its logo noise).
  return Boolean(active);
}
