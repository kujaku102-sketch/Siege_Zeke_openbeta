import { logoVertexShader, logoFragmentShader } from './logo-noise-shader.js';
import { LOGO_FIT, LOGO_EFFECT_SPEED, logoEffectDelta, createLogoAreas, createLogoBands, updateLogoAreas, updateLogoBands } from './logo-noise-model.js';

// Owns only presentation resources. Nothing in this module touches game state.
// The noise in a WebGL context it is given: the title's CRT glass draws it into a texture of its own context
// (entry-crt-viewport.js), and mountLogoNoise gives it a canvas of its own where there is no glass. `units` are the
// texture units its logo and video stay bound on; it uses no others. It leaves UNPACK_FLIP_Y_WEBGL off.
// Null when the shaders do not build.
export function createLogoNoise(gl, { logoUrl, profile = 'random', videoFile = null, units = [0, 1] } = {}) {
  // Keep presentation randomness separate from the engine's shuffle RNG.
  const seedWords=new Uint32Array(1);
  if(globalThis.crypto?.getRandomValues)globalThis.crypto.getRandomValues(seedWords);
  let visualSeed=seedWords[0]||Math.floor(performance.now()*1000)||1;
  const visualRandom=()=>((visualSeed=(Math.imul(visualSeed,1664525)+1013904223)>>>0)/0x100000000);
  let disposed=false,failed=false,hidden=false,lastFrame=0,clock=.1,nextPattern=1,logoReady=false;
  let bands=createLogoBands(visualRandom);
  const areas=createLogoAreas(visualRandom),shaders=[],textures=[];
  // Filled again each frame; the uniforms that change only with the size or the video are set when they change.
  const bandsOut={positions:new Float32Array(92),styles:new Float32Array(92)},areasOut={state:new Float32Array(48),profiles:new Float32Array(48)};
  const shown={};
  let program=null,buffer=null,location=-1,uniforms=null,video=null,videoUrl=null,videoReady=false,videoTexture=null;
  const logo=new Image();
  function dispose(){
    if(disposed)return;
    disposed=true;
    logo.onload=null;logo.onerror=null;
    if(video){video.onloadeddata=null;video.onerror=null;video.pause();video.removeAttribute('src');video.load();}
    if(videoUrl)URL.revokeObjectURL(videoUrl);
    textures.forEach(texture=>gl.deleteTexture(texture));shaders.forEach(shader=>gl.deleteShader(shader));
    if(buffer)gl.deleteBuffer(buffer);if(program)gl.deleteProgram(program);
  }
  function shader(type,source){
    const item=gl.createShader(type);shaders.push(item);gl.shaderSource(item,source);gl.compileShader(item);
    if(!gl.getShaderParameter(item,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(item));
    return item;
  }
  function texture(unit){
    const item=gl.createTexture();textures.push(item);gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,item);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([0,0,0,0]));return item;
  }
  try {
    program=gl.createProgram();
    gl.attachShader(program,shader(gl.VERTEX_SHADER,logoVertexShader));gl.attachShader(program,shader(gl.FRAGMENT_SHADER,logoFragmentShader));gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,-1,1,1,-1,1,1]),gl.STATIC_DRAW);
    location=gl.getAttribLocation(program,'a_position');
    const names=['logo','video','bands[0]','styles[0]','time','aspect','videoReady','alpha','background','full','guides','cssSize','wear','warp','areas[0]','areaState[0]','profileState[0]','videoAspect','fit'];
    uniforms=Object.fromEntries(names.map(n=>[n,gl.getUniformLocation(program,`u_${n}`)]));
    // Set once: they never change while the noise plays.
    gl.uniform4fv(uniforms['areas[0]'],new Float32Array(areas.flatMap(area=>area.box)));
    gl.uniform2f(uniforms.fit,...LOGO_FIT);gl.uniform1i(uniforms.logo,units[0]);gl.uniform1i(uniforms.video,units[1]);
    gl.uniform1f(uniforms.alpha,.7);gl.uniform1f(uniforms.background,0);gl.uniform1f(uniforms.full,1);gl.uniform1f(uniforms.guides,0);
    gl.uniform4f(uniforms.wear,1,.45,1,.85);gl.uniform1f(uniforms.warp,1.2);
    const logoTexture=texture(units[0]);videoTexture=texture(units[1]);
    logo.onload=()=>{
      if(disposed)return;
      try{gl.activeTexture(gl.TEXTURE0+units[0]);gl.bindTexture(gl.TEXTURE_2D,logoTexture);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,logo);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);logoReady=true;
      }catch{failed=true;}
    };
    logo.onerror=()=>{failed=true;};logo.src=logoUrl;
    if(videoFile){
      video=document.createElement('video');video.muted=true;video.loop=true;video.playsInline=true;video.playbackRate=LOGO_EFFECT_SPEED;
      video.onloadeddata=()=>{if(disposed)return;videoReady=true;if(!hidden)video.play().catch(()=>{videoReady=false;});};
      video.onerror=()=>{videoReady=false;};videoUrl=URL.createObjectURL(videoFile);video.src=videoUrl;video.load();
    }
  }catch(error){dispose();console.warn('Logo effect unavailable; using static SVG.',error);return null;}
  const set=(key,value,apply)=>{if(shown[key]!==value){shown[key]=value;apply();}};
  return {
    dispose,
    get ready(){return logoReady&&!failed&&!disposed;},
    get failed(){return failed;},
    setProfile(value){profile=value;},
    // Stopped while the page is hidden: the video pauses, and the clock does not jump when it comes back.
    setHidden(value){
      hidden=value;lastFrame=0;
      if(hidden)video?.pause();else if(videoReady)video.play().catch(()=>{videoReady=false;});
    },
    // At most 30 frames a second: true when the clock moved and a new frame is due.
    advance(now){
      if(disposed||now-lastFrame<1000/30)return false;
      clock+=lastFrame?logoEffectDelta((now-lastFrame)/1000):0;lastFrame=now;
      if(clock>=nextPattern){bands=createLogoBands(visualRandom);nextPattern=clock+1;}
      return true;
    },
    // Draws the frame into whatever framebuffer is bound, `width`×`height` device pixels for a logo box `cssWidth`×`cssHeight`.
    render(width,height,cssWidth,cssHeight){
      if(!logoReady||failed||disposed||cssWidth<1||cssHeight<1)return false;
      gl.useProgram(program);gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
      gl.enableVertexAttribArray(location);gl.vertexAttribPointer(location,2,gl.FLOAT,false,0,0);
      gl.viewport(0,0,width,height);
      const {positions,styles}=updateLogoBands(bands,clock,nextPattern,cssWidth,cssHeight,bandsOut);
      const {state,profiles}=updateLogoAreas(areas,clock,profile,visualRandom,areasOut);
      let ready=videoReady&&video.readyState>=2;
      if(ready){try{gl.activeTexture(gl.TEXTURE0+units[1]);gl.bindTexture(gl.TEXTURE_2D,videoTexture);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,video);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
      }catch{gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);ready=false;videoReady=false;video.pause();}}
      gl.uniform4fv(uniforms['bands[0]'],positions);gl.uniform4fv(uniforms['styles[0]'],styles);
      gl.uniform4fv(uniforms['areaState[0]'],state);gl.uniform4fv(uniforms['profileState[0]'],profiles);
      gl.uniform1f(uniforms.time,clock);
      set('videoAspect',ready?video.videoWidth/video.videoHeight:16/9,()=>gl.uniform1f(uniforms.videoAspect,shown.videoAspect));
      set('videoReady',ready?1:0,()=>gl.uniform1f(uniforms.videoReady,shown.videoReady));
      set('size',`${cssWidth}x${cssHeight}`,()=>{gl.uniform1f(uniforms.aspect,cssWidth/cssHeight);gl.uniform2f(uniforms.cssSize,cssWidth,cssHeight);});
      gl.drawArrays(gl.TRIANGLES,0,6);
      return true;
    }
  };
}

// The noise on a canvas of its own (where the title has no CRT glass).
export function mountLogoNoise(canvas, { capture = false, ...options } = {}) {
  const gl=canvas.getContext('webgl',{alpha:false,antialias:false,powerPreference:'low-power',preserveDrawingBuffer:Boolean(capture)});
  if(!gl) return null;
  const noise=createLogoNoise(gl,options);
  if(!noise){canvas.dataset.noise='static';return null;}
  let disposed=false,frameId=0,rect=canvas.getBoundingClientRect();
  function dispose(){
    if(disposed)return;
    disposed=true;cancelAnimationFrame(frameId);frameId=0;observer.disconnect();
    document.removeEventListener('visibilitychange',visibility);
    canvas.removeEventListener('webglcontextlost',lost);
    noise.dispose();
    canvas.dataset.noise='static';
  }
  function lost(event){event.preventDefault();dispose();}
  // Stop scheduling entirely while hidden; cap visible rendering at 30fps.
  function visibility(){
    if(disposed)return;
    noise.setHidden(document.hidden);
    if(document.hidden){cancelAnimationFrame(frameId);frameId=0;return;}
    if(!frameId)frameId=requestAnimationFrame(frame);
  }
  function frame(now){
    frameId=0;
    if(disposed||document.hidden)return;
    try{
      if(noise.failed){dispose();return;}
      if(noise.advance(now)){
        const dpr=Math.min(window.devicePixelRatio||1,1.5),width=Math.max(1,Math.round(rect.width*dpr)),height=Math.max(1,Math.round(rect.height*dpr));
        if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
        if(noise.render(width,height,rect.width,rect.height))canvas.dataset.noise='playing';
      }
      frameId=requestAnimationFrame(frame);
    }catch{dispose();}
  }
  const observer=new ResizeObserver(()=>{rect=canvas.getBoundingClientRect();});observer.observe(canvas);
  canvas.addEventListener('webglcontextlost',lost);
  document.addEventListener('visibilitychange',visibility);visibility();
  return { dispose, get disposed(){return disposed;}, setProfile(value){noise.setProfile(value);}, refresh(){rect=canvas.getBoundingClientRect();} };
}
