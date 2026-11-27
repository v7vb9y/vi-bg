import { blur, composite, vertex } from './shaders.js';
import { bounded, DEFAULT_MAX_PIXELS, DEFAULT_PARAMETERS, DEFAULT_PRESET, DEFAULT_STAGES } from './settings.js';
import type { RenderOptions, RenderResolution } from './settings.js';

export type ImageSource = HTMLImageElement | ImageBitmap | HTMLCanvasElement;
export type RendererStatus = 'ready' | 'lost' | 'error';

export interface RendererOptions {
  onStatusChange?: (status: RendererStatus) => void;
}

export interface ViBgRenderer {
  setSource(image: ImageSource): void;
  resize(width: number, height: number, dpr?: number, resolution?: RenderResolution): void;
  render(options?: RenderOptions): boolean;
  dispose(): void;
}

interface Program {
  handle: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

interface Target {
  texture: WebGLTexture;
  framebuffer: WebGLFramebuffer;
}

const activeCanvases = new WeakSet<HTMLCanvasElement>();

function requireResource<T>(value: T | null): T {
  if (value === null) throw new Error('Could not allocate a WebGL resource');
  return value;
}

function makeProgram(gl: WebGL2RenderingContext, fragment: string, names: string[]): Program {
  const handle = requireResource(gl.createProgram());
  const shaders: WebGLShader[] = [];
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = requireResource(gl.createShader(type));
      shaders.push(shader);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(shader) || 'Shader compilation failed');
      }
      gl.attachShader(handle, shader);
    }
    gl.linkProgram(handle);
    if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(handle) || 'Program linking failed');
    }
    return { handle, uniforms: Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(handle, name)])) };
  } catch (error) {
    gl.deleteProgram(handle);
    throw error;
  } finally {
    for (const shader of shaders) {
      if (gl.isProgram(handle)) gl.detachShader(handle, shader);
      gl.deleteShader(shader);
    }
  }
}

function makeTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const texture = requireResource(gl.createTexture());
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

function makeTarget(gl: WebGL2RenderingContext, width: number, height: number): Target {
  const texture = makeTexture(gl);
  const framebuffer = gl.createFramebuffer();
  try {
    gl.bindFramebuffer(gl.FRAMEBUFFER, requireResource(framebuffer));
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('Incomplete WebGL framebuffer');
    }
    return { texture, framebuffer: requireResource(framebuffer) };
  } catch (error) {
    gl.deleteTexture(texture);
    gl.deleteFramebuffer(framebuffer);
    throw error;
  }
}

export function createViBgRenderer(canvas: HTMLCanvasElement, hooks: RendererOptions = {}): ViBgRenderer {
  if (activeCanvases.has(canvas)) throw new Error('This canvas already has a ViBgRenderer');
  const gl = canvas.getContext('webgl2', {
    alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false,
  });
  if (!gl) throw new Error('WebGL 2 is unavailable');
  const gpu = gl;
  let programs: { blur: Program; composite: Program } | undefined;
  let vao: WebGLVertexArrayObject | null = null;
  let sourceTexture: WebGLTexture | null = null;
  let source: ImageSource | undefined;
  let sourceWidth = 0;
  let sourceHeight = 0;
  let textureLimit = 0;
  let viewportLimit = [0, 0];
  let targets: Target[] = [];
  let targetWidth = 0;
  let targetHeight = 0;
  let cachedSigma = -1;
  let cachedFit: RenderOptions['fit'];
  let disposed = false;
  let lost = false;
  let displaySize: [number, number, number, RenderResolution?] = [canvas.width, canvas.height, 1];
  let drawable = Boolean(canvas.width && canvas.height);

  function releaseTargets() {
    for (const target of targets) {
      gpu.deleteFramebuffer(target.framebuffer);
      gpu.deleteTexture(target.texture);
    }
    targets = [];
    cachedSigma = -1;
  }

  function release() {
    if (!gpu.isContextLost()) {
      gpu.useProgram(null);
      gpu.bindFramebuffer(gpu.FRAMEBUFFER, null);
      gpu.bindVertexArray(null);
      gpu.activeTexture(gpu.TEXTURE1);
      gpu.bindTexture(gpu.TEXTURE_2D, null);
      gpu.activeTexture(gpu.TEXTURE0);
      gpu.bindTexture(gpu.TEXTURE_2D, null);
    }
    releaseTargets();
    if (programs) {
      gpu.deleteProgram(programs.blur.handle);
      gpu.deleteProgram(programs.composite.handle);
    }
    gpu.deleteVertexArray(vao);
    gpu.deleteTexture(sourceTexture);
    programs = undefined;
    vao = sourceTexture = null;
  }

  function initialize() {
    textureLimit = gpu.getParameter(gpu.MAX_TEXTURE_SIZE);
    viewportLimit = gpu.getParameter(gpu.MAX_VIEWPORT_DIMS);
    vao = requireResource(gpu.createVertexArray());
    gpu.bindVertexArray(vao);
    gpu.disable(gpu.DITHER);
    const blurProgram = makeProgram(gpu, blur, ['uInput', 'uStep', 'uSigma', 'uHorizontal', 'uImageScale', 'uBounds']);
    try {
      programs = {
        blur: blurProgram,
        composite: makeProgram(gpu, composite, [
          'uSource', 'uSoft', 'uBlurred', 'uIntensity', 'uFringe', 'uTone', 'uIridescence',
          'uSpatialScale', 'uPhase', 'uAspect', 'uImageScale', 'uBounds',
        ]),
      };
    } catch (error) {
      gpu.deleteProgram(blurProgram.handle);
      throw error;
    }
  }

  function upload(image: ImageSource, width: number, height: number) {
    const scale = Math.min(1, textureLimit / Math.max(width, height), Math.sqrt(DEFAULT_MAX_PIXELS / (width * height)));
    let input = image;
    // WebGL ignores pixel-store flip and premultiplication for ImageBitmap uploads.
    if (scale < 1 || 'close' in image) {
      const staging = canvas.ownerDocument.createElement('canvas');
      staging.width = Math.max(1, Math.floor(width * scale));
      staging.height = Math.max(1, Math.floor(height * scale));
      const context = requireResource(staging.getContext('2d'));
      context.drawImage(image, 0, 0, staging.width, staging.height);
      input = staging;
    }
    gpu.activeTexture(gpu.TEXTURE0);
    const next = makeTexture(gpu);
    try {
      gpu.pixelStorei(gpu.UNPACK_FLIP_Y_WEBGL, true);
      gpu.pixelStorei(gpu.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gpu.texImage2D(gpu.TEXTURE_2D, 0, gpu.RGBA8, gpu.RGBA, gpu.UNSIGNED_BYTE, input);
      gpu.texParameteri(gpu.TEXTURE_2D, gpu.TEXTURE_MIN_FILTER, gpu.LINEAR_MIPMAP_LINEAR);
      gpu.generateMipmap(gpu.TEXTURE_2D);
      const error = gpu.getError();
      if (error !== gpu.NO_ERROR) throw new Error(`WebGL texture upload failed (${error})`);
    } catch (error) {
      gpu.deleteTexture(next);
      throw error;
    }
    gpu.deleteTexture(sourceTexture);
    sourceTexture = next;
    cachedSigma = -1;
  }

  function setSource(image: ImageSource) {
    if (disposed) return;
    const width = 'naturalWidth' in image ? image.naturalWidth : image.width;
    const height = 'naturalHeight' in image ? image.naturalHeight : image.height;
    if (!width || !height) throw new Error('The image must be decoded and nonempty');
    if (!lost && !gpu.isContextLost()) upload(image, width, height);
    source = image;
    sourceWidth = width;
    sourceHeight = height;
  }

  function resize(width: number, height: number, dpr = 1, resolution?: RenderResolution) {
    if (disposed) return;
    const maxDpr = bounded(resolution?.maxDpr, Infinity, 0.1, Infinity);
    const maxPixels = Math.floor(bounded(resolution?.maxPixels, DEFAULT_MAX_PIXELS, 1, DEFAULT_MAX_PIXELS));
    const quality = bounded(resolution?.scale, 1, 0.1, 1);
    displaySize = [width, height, dpr, { maxDpr, maxPixels, scale: quality }];
    drawable = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
    if (lost || !drawable) return;
    const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
    const scale = Math.min(ratio, maxDpr, viewportLimit[0] / width, viewportLimit[1] / height,
      Math.sqrt(maxPixels / (width * height))) * quality;
    let w = Math.max(1, Math.round(width * scale));
    let h = Math.max(1, Math.round(height * scale));
    if (w * h > maxPixels) {
      w = Math.max(1, Math.min(maxPixels, Math.floor(width * scale)));
      h = Math.max(1, Math.min(Math.floor(maxPixels / w), Math.floor(height * scale)));
    }
    if (w === canvas.width && h === canvas.height) return;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    releaseTargets();
  }

  function render(options: RenderOptions = {}) {
    if (disposed || lost || gpu.isContextLost() || !drawable || !programs || !sourceTexture) return false;
    const width = canvas.width;
    const height = canvas.height;
    const fit = options.fit ?? DEFAULT_PRESET.fit;
    const intensity = bounded(options.intensity, DEFAULT_PRESET.intensity, 0, 1);
    const stages = {
      blur: options.stages?.blur ?? DEFAULT_STAGES.blur,
      fringe: options.stages?.fringe ?? DEFAULT_STAGES.fringe,
      grade: options.stages?.grade ?? DEFAULT_STAGES.grade,
      iridescence: options.stages?.iridescence ?? DEFAULT_STAGES.iridescence,
    };
    const p = { ...DEFAULT_PARAMETERS, ...options.parameters };
    const factor = (fit === 'contain' ? Math.min : Math.max)(width / sourceWidth, height / sourceHeight);
    const imageWidth = sourceWidth * factor;
    const imageHeight = sourceHeight * factor;
    const imageScale = [width / imageWidth, height / imageHeight];
    const bounds = [Math.max(0, (1 - imageWidth / width) / 2), Math.max(0, (1 - imageHeight / height) / 2)];
    const short = Math.min(width, height, imageWidth, imageHeight);
    const sigma = stages.blur ? bounded(p.blur, DEFAULT_PARAMETERS.blur, 0, 0.08) * short * intensity : 0;
    const hasBlur = sigma > 0.15;

    gpu.bindVertexArray(vao);
    gpu.activeTexture(gpu.TEXTURE0);
    if (hasBlur && (cachedSigma !== sigma || cachedFit !== fit)) {
      // Keep the Gaussian support dense at large radii. Sample the prefiltered
      // source mip chain in the first pass before reducing along the second axis.
      const divisor = 2 ** Math.max(0, Math.floor(Math.log2(sigma / 1.4)));
      const tw = Math.min(textureLimit, Math.max(1, Math.ceil(width / divisor)));
      const th = Math.min(textureLimit, Math.max(1, Math.ceil(height / divisor)));
      if (targets.length === 0 || tw !== targetWidth || th !== targetHeight) {
        releaseTargets();
        try {
          targets.push(makeTarget(gpu, tw, th));
          targets.push(makeTarget(gpu, tw, th));
        } catch (error) {
          releaseTargets();
          throw error;
        }
        targetWidth = tw;
        targetHeight = th;
      }
      const program = programs.blur;
      const u = program.uniforms;
      gpu.useProgram(program.handle);
      gpu.uniform1i(u.uInput, 0);
      gpu.uniform2f(u.uImageScale, imageScale[0], imageScale[1]);
      gpu.uniform2f(u.uBounds, bounds[0], bounds[1]);
      gpu.viewport(0, 0, tw, th);
      for (let pass = 0; pass < 2; pass++) {
        gpu.bindFramebuffer(gpu.FRAMEBUFFER, targets[pass].framebuffer);
        gpu.bindTexture(gpu.TEXTURE_2D, pass === 0 ? sourceTexture : targets[0].texture);
        gpu.uniform1i(u.uHorizontal, pass === 0 ? 1 : 0);
        gpu.uniform2f(u.uStep, pass === 0 ? 1 / tw : 0, pass === 1 ? 1 / th : 0);
        gpu.uniform1f(u.uSigma, sigma * (pass === 0 ? tw / width : th / height));
        gpu.drawArrays(gpu.TRIANGLES, 0, 3);
      }
      cachedSigma = sigma;
      cachedFit = fit;
    }

    const program = programs.composite;
    const u = program.uniforms;
    gpu.bindFramebuffer(gpu.FRAMEBUFFER, null);
    gpu.viewport(0, 0, width, height);
    gpu.useProgram(program.handle);
    gpu.bindTexture(gpu.TEXTURE_2D, sourceTexture);
    gpu.uniform1i(u.uSource, 0);
    gpu.activeTexture(gpu.TEXTURE1);
    gpu.bindTexture(gpu.TEXTURE_2D, hasBlur ? targets[1].texture : sourceTexture);
    gpu.uniform1i(u.uSoft, 1);
    gpu.uniform1i(u.uBlurred, Number(hasBlur));
    gpu.uniform2f(u.uImageScale, imageScale[0], imageScale[1]);
    gpu.uniform2f(u.uBounds, bounds[0], bounds[1]);
    gpu.uniform1f(u.uIntensity, intensity);
    gpu.uniform1f(u.uFringe, stages.fringe ? bounded(p.fringe, DEFAULT_PARAMETERS.fringe, 0, 0.08) * short / width * intensity : 0);
    const grade = stages.grade ? intensity : 0;
    gpu.uniform3f(u.uTone,
      1 + (bounded(p.contrast, DEFAULT_PARAMETERS.contrast, 0, 2) - 1) * grade,
      bounded(p.lift, DEFAULT_PARAMETERS.lift, -0.25, 0.25) * grade,
      1 + (bounded(p.saturation, DEFAULT_PARAMETERS.saturation, 0, 2) - 1) * grade);
    gpu.uniform1f(u.uIridescence, stages.iridescence ? bounded(p.iridescence, DEFAULT_PARAMETERS.iridescence, 0, 1) * intensity : 0);
    gpu.uniform1f(u.uSpatialScale, bounded(p.scale, DEFAULT_PARAMETERS.scale, 0.25, 4));
    gpu.uniform1f(u.uPhase, bounded(options.timeSeconds, DEFAULT_PRESET.timeSeconds, 0, 86400) *
      bounded(p.speed, DEFAULT_PARAMETERS.speed, 0, 4));
    gpu.uniform2f(u.uAspect, width / short, height / short);
    gpu.drawArrays(gpu.TRIANGLES, 0, 3);
    return true;
  }

  function onLost(event: Event) {
    event.preventDefault();
    lost = true;
    release();
    hooks.onStatusChange?.('lost');
  }

  function onRestored() {
    if (disposed) return;
    lost = false;
    try {
      initialize();
      resize(...displaySize);
      if (source) upload(source, sourceWidth, sourceHeight);
    } catch {
      release();
      hooks.onStatusChange?.('error');
      return;
    }
    hooks.onStatusChange?.('ready');
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    activeCanvases.delete(canvas);
    canvas.removeEventListener('webglcontextlost', onLost);
    canvas.removeEventListener('webglcontextrestored', onRestored);
    release();
    source = undefined;
  }

  try {
    initialize();
    resize(...displaySize);
  } catch (error) {
    release();
    throw error;
  }
  activeCanvases.add(canvas);
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);
  return { setSource, resize, render, dispose };
}
