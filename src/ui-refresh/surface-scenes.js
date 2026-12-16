import { attachBoardCamera } from './wireframe/camera.js';
import { wireframePreviewHtml, fitPixelLines } from './wireframe/board-view.js';
import { attachLifeView } from './wireframe/life-view.js';
import { loadHudSprites } from './wireframe/hud-sprites.js';

// The WebGL board and HUD (three.js) are fetched only for full: compat never asks for them. Once in they are kept for
// the page; main.js asks once at the first render in full, so a match rarely waits. Until they are in, the SVG board and
// CSS HUD stand, as they do when WebGL fails. A failed load is forgotten here, so the next asker fetches again: each
// mounted match asks at most once (askWebgl), and no render asks twice.
let webglScenes = null, webglLoading = null;
export function loadWebglScenes() {
  webglLoading ??= Promise.all([import('./wireframe/board-scene.js'), import('./wireframe/hud-scene.js')])
    .then(([board, hud]) => { webglScenes = { createBoardScene: board.createBoardScene, createHudScene: hud.createHudScene }; return webglScenes; })
    .catch(error => { webglLoading = null; throw error; });
  return webglLoading;
}

// The drawn parts of a mounted match that live outside the HTML: the wireframe
// camera, its 3D board and hover preview, the PS1 turn/hex buttons and the life view.
// Each is re-attached when a re-render replaces its host node.
// `lowGpu` (compat render mode) keeps the board and HUD in their SVG/CSS form: no WebGL context is
// made. It can change during a match (setLowGpu); a lost context is reported through onContextLost.
// In compat the HUD shows the sprite sheets (V092-10) once they have all decoded; until then,
// or if one fails, the CSS hexes stay. `loadSprites` resolves true when every sheet decoded.
export function createSurfaceScenes({ root, boardStyle, renderQuality, latest, lowGpu = false, onContextLost = () => {}, loadSprites = loadHudSprites }) {
  let boardCamera = null, cameraNode = null, boardHover = null;
  let boardScene = null, lifeView = null, sceneNode = null;
  let hudScene = null, hudNode = null, hudSynced = null;
  // Each host node gets one attempt at a WebGL scene per mode, so a failing context is not retried every render.
  let boardTried = null, hudTried = null;
  // A lost WebGL context hides the drawn form (SVG/CSS take over) until the browser restores it.
  let boardUsable = true, hudUsable = true;
  const markBoard = () => root.querySelector('.wire-board-host')?.classList.toggle('wf-has-model', Boolean(boardScene) && boardUsable);
  const markHud = () => root.querySelector('.wf-hud-model')?.parentElement?.classList.toggle('wf-hud-rendered', Boolean(hudScene) && hudUsable);
  const lost = usable => { if (!usable) onContextLost(); };
  let spritesReady = false, spritesAsked = false, disposed = false;
  // the last sync's state: drawn again once the WebGL scenes have come in
  let lastSync = null, webglAsked = false;
  const askWebgl = () => {
    if (lowGpu || webglScenes || webglAsked) return;
    webglAsked = true;
    loadWebglScenes().then(() => { if (!disposed && !lowGpu && lastSync) scenes.sync(lastSync.next, lastSync.effectsEnabled, true); },
      () => { /* the SVG board and CSS HUD stay for this match; a match opened later asks again */ });
  };
  const markSprites = () => root.querySelector('.wf-turn-controls')?.classList.toggle('wf-hud-sprites', lowGpu && spritesReady);
  const askSprites = () => {
    if (!lowGpu || spritesAsked) return;
    spritesAsked = true;
    loadSprites().then(ok => { spritesReady = ok === true; if (!disposed) markSprites(); }, () => {});
  };
  const fitLines = event => fitPixelLines(event.currentTarget);
  const updateWirePreview = () => {
    const overlay = root.querySelector('.wf-preview');
    if (overlay && latest()) overlay.innerHTML = wireframePreviewHtml(latest(),boardHover);
  };
  const scenes = Object.freeze({
    // `redraw` is false for a UI-local render: the board, its camera and the HUD canvases
    // then keep what they drew, since only the runtime state or the hosts change them.
    sync(next, effectsEnabled, redraw = true) {
      lastSync = { next, effectsEnabled };
      askWebgl();
      if (boardStyle === 'wireframe') {
        const svg = root.querySelector('.wire-board');
        if (svg !== cameraNode) {
          boardScene?.dispose();boardScene=null;
          cameraNode?.removeEventListener('board-camera-change',fitLines);
          boardCamera?.dispose(); cameraNode = svg;
          svg?.addEventListener('board-camera-change',fitLines);
          boardCamera = svg ? attachBoardCamera(svg) : null;
          boardUsable = true;
        }
        if(svg && !lowGpu && webglScenes && !boardScene && boardTried !== svg){
          boardTried = svg;
          try { boardScene=webglScenes.createBoardScene(root.querySelector('.wf-board-model'),svg,renderQuality,{onUsable:usable => { boardUsable = usable; markBoard(); lost(usable); }}); }
          catch { /* SVG remains a complete operable fallback without WebGL. */ }
        }
        markBoard();
        const fresh = redraw || svg !== sceneNode;
        sceneNode = svg;
        if (fresh) { boardScene?.sync(next.model); boardCamera?.refresh(); fitPixelLines(svg); }
        updateWirePreview();
      }
      // Everything around the board is the same kit on both boards.
      const hudCanvas=root.querySelector('.wf-hud-model');
      if(hudNode!==hudCanvas){
        hudScene?.dispose();hudScene=null;hudNode=hudCanvas;hudUsable=true;
      }
      if(hudCanvas && !lowGpu && webglScenes && !hudScene && hudTried !== hudCanvas){
        hudTried = hudCanvas;
        try{hudScene=webglScenes.createHudScene(hudCanvas,renderQuality,{onUsable:usable => { hudUsable = usable; markHud(); lost(usable); }});}catch{/* The CSS buttons stay as they are. */}
      }
      markHud(); askSprites(); markSprites();
      const hudFresh = redraw || !lifeView || hudCanvas !== hudSynced;
      hudSynced = hudCanvas;
      if (hudFresh) {
        hudScene?.sync(root,effectsEnabled);
        lifeView??=attachLifeView(root,renderQuality);lifeView.sync(next.model,effectsEnabled);
      }
    },
    // Compat drops the WebGL board and HUD at once; full lets the next sync draw them again.
    // Their canvases stay in the page, so the full-size drawing buffers are shrunk as well.
    setLowGpu(value) {
      if (lowGpu === Boolean(value)) return;
      lowGpu = Boolean(value);
      markSprites(); askSprites();
      if (lowGpu) {
        boardScene?.dispose(); boardScene = null; hudScene?.dispose(); hudScene = null; markBoard(); markHud();
        for (const canvas of root.querySelectorAll('.wf-board-model, .wf-hud-model')) { canvas.width = 1; canvas.height = 1; }
      }
      else { boardTried = null; hudTried = null; boardUsable = true; hudUsable = true; sceneNode = null; hudSynced = null; askWebgl(); }
    },
    // The drawing resolution of the render mode. The life view resizes at once; the board and HUD
    // scenes only exist in full: a scale picked during a match (the debug window) drops them, and the
    // next sync makes them again at it.
    setRenderQuality(quality) {
      if (!quality || quality === renderQuality) return;
      if (quality.scale === renderQuality?.scale && quality.maxPixels === renderQuality?.maxPixels) return;
      renderQuality = quality; lifeView?.setQuality(quality);
      if (!lowGpu && (boardScene || hudScene)) {
        boardScene?.dispose(); boardScene = null; hudScene?.dispose(); hudScene = null;
        boardTried = null; hudTried = null; boardUsable = true; hudUsable = true; sceneNode = null; hudSynced = null; markBoard(); markHud();
      }
    },
    // Forgets the hovered board target without redrawing the preview.
    dropHover() { boardHover = null; },
    clearHover() { boardHover = null; updateWirePreview(); },
    hover(node) {
      if (boardStyle !== 'wireframe') return;
      boardHover = node?.dataset.cardRef ? {kind:'card',cardRef:node.dataset.cardRef}
        : node?.dataset.slot ? {kind:'slot',seatId:node.dataset.seat,zone:node.dataset.zone,slot:Number(node.dataset.slot)}
        : node?.dataset.fortress ? {kind:'user',seatId:node.dataset.fortress} : null;
      updateWirePreview();
    },
    dispose() {
      disposed = true;
      cameraNode?.removeEventListener('board-camera-change',fitLines);
      boardCamera?.dispose(); boardScene?.dispose();lifeView?.dispose();boardCamera = null; boardScene=null;lifeView=null;cameraNode = null;
      hudScene?.dispose();hudScene=null;hudNode=null;lastSync=null;
    }
  });
  return scenes;
}
