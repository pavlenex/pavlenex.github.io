import { CHARACTERS, type CharacterId, type CharacterSpec } from "./characters";

const clamp = (v: number, min: number, max: number) => (v < min ? min : v > max ? max : v);

const smoothstep = (edge0: number, edge1: number, x: number) => {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

const capsuleWeight = (
  u: number,
  v: number,
  au: number,
  av: number,
  bu: number,
  bv: number,
  innerRadius: number,
  outerRadius: number,
  aspect: number,
) => {
  const px = u * aspect;
  const py = v;
  const ax = au * aspect;
  const ay = av;
  const bx = bu * aspect;
  const by = bv;
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const lenSq = vx * vx + vy * vy;
  const t = lenSq > 1e-6 ? clamp((wx * vx + wy * vy) / lenSq, 0, 1) : 0;
  const dx = px - (ax + t * vx);
  const dy = py - (ay + t * vy);
  return 1 - smoothstep(innerRadius, outerRadius, Math.hypot(dx, dy));
};

const ellipseWeight = (
  u: number,
  v: number,
  cu: number,
  cv: number,
  ru: number,
  rv: number,
  feather = 0.35,
) => {
  const du = (u - cu) / ru;
  const dv = (v - cv) / rv;
  return 1 - smoothstep(1 - feather, 1 + feather * 0.5, Math.hypot(du, dv));
};

const rotateAspect = (
  u: number,
  v: number,
  pu: number,
  pv: number,
  angle: number,
  aspect: number,
): [number, number] => {
  const dx = (u - pu) * aspect;
  const dy = v - pv;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [pu + (dx * c - dy * s) / aspect, pv + (dx * s + dy * c)];
};

type MeshVertex = {
  u: number;
  v: number;
  island: number;
  islandCu: number;
  islandCv: number;
};

type CharacterAsset = {
  spec: CharacterSpec;
  image: HTMLImageElement;
  texture: WebGLTexture | null;
  islandTexture: WebGLTexture | null;
  hasIslands: boolean;
  ibo: WebGLBuffer | null;
  vertices: MeshVertex[];
  indexCount: number;
  posBufferData: Float32Array;
};

const VERT_CHAR_SRC = `
attribute vec2 aPos;
attribute vec2 aUv;
attribute float aIsland;
varying vec2 vUv;
varying float vIsland;
void main() {
  vUv = aUv;
  vIsland = aIsland;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAG_CHAR_SRC = `
precision mediump float;
varying vec2 vUv;
varying float vIsland;
uniform sampler2D uTex;
uniform sampler2D uIslandTex;
uniform float uHasIslands;
uniform float uOpacity;
void main() {
  if (vUv.x < 0.0 || vUv.x > 1.0 || vUv.y < 0.0 || vUv.y > 1.0) {
    discard;
  }
  if (uHasIslands > 0.5) {
    float maskId = floor(texture2D(uIslandTex, vUv).r * 255.0 + 0.5);
    if (abs(maskId - vIsland) > 0.4) {
      discard;
    }
  }
  vec4 c = texture2D(uTex, vUv);
  gl_FragColor = c * uOpacity;
}
`;

const VERT_SHADOW_SRC = `
attribute vec2 aPos;
attribute vec2 aUv;
varying vec2 vUv;
void main() {
  vUv = aUv;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAG_SHADOW_SRC = `
precision mediump float;
varying vec2 vUv;
uniform float uAlpha;
uniform float uLeftScale;
uniform float uRightScale;
uniform vec3 uShadowColor;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float sideScale = mix(uLeftScale, uRightScale, smoothstep(-0.25, 0.25, p.x));
  vec2 sp = vec2(p.x, p.y / max(0.35, sideScale));
  float r2 = dot(sp, sp);
  float falloff = exp(-r2 * 3.1) * smoothstep(1.05, 0.25, length(sp));
  float a = falloff * uAlpha * sideScale;
  gl_FragColor = vec4(uShadowColor * a, a);
}
`;

function compileProgram(gl: WebGLRenderingContext, vsSource: string, fsSource: string): WebGLProgram | null {
  const compile = (type: number, src: string) => {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  };
  const vs = compile(gl.VERTEX_SHADER, vsSource);
  const fs = compile(gl.FRAGMENT_SHADER, fsSource);
  if (!vs || !fs) return null;
  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

type BuiltMesh = {
  vertices: MeshVertex[];
  indices: Uint16Array;
  islandMask: Uint8Array | null;
  maskW: number;
  maskH: number;
};

function buildMeshAndIslands(img: HTMLImageElement, spec: CharacterSpec): BuiltMesh {
  const meshCols = 48;
  const meshRows = 60;

  // Full untrimmed [0..1]x[0..1] grid ensures zero hairline details (antennas, mop strands, hats) can ever be clipped
  const appendSubGrid = (
    vertices: MeshVertex[],
    indices: number[],
    u0: number,
    v0: number,
    u1: number,
    v1: number,
    cols: number,
    rows: number,
    island: number,
    cu: number,
    cv: number,
  ) => {
    const baseIdx = vertices.length;
    const stride = cols + 1;
    for (let r = 0; r <= rows; r += 1) {
      const v = v0 + ((v1 - v0) * r) / rows;
      for (let c = 0; c <= cols; c += 1) {
        const u = u0 + ((u1 - u0) * c) / cols;
        vertices.push({ u, v, island, islandCu: cu, islandCv: cv });
      }
    }
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const i0 = baseIdx + r * stride + c;
        const i1 = i0 + 1;
        const i2 = i0 + stride;
        const i3 = i2 + 1;
        indices.push(i0, i2, i1, i1, i2, i3);
      }
    }
  };

  const buildSingleGrid = (): BuiltMesh => {
    const vertices: MeshVertex[] = [];
    const indices: number[] = [];
    appendSubGrid(vertices, indices, 0, 0, 1, 1, meshCols, meshRows, 0, 0.5, 0.5);
    return { vertices, indices: new Uint16Array(indices), islandMask: null, maskW: 0, maskH: 0 };
  };

  if (spec.id !== "apricot") {
    return buildSingleGrid();
  }

  try {
    // High-resolution Voronoi partition for Apricot's 4 independent hovering mini-bots
    const maskW = 220;
    const maskH = 285;
    const totalPx = maskW * maskH;
    const probe = document.createElement("canvas");
    probe.width = maskW;
    probe.height = maskH;
    const ctx = probe.getContext("2d", { willReadFrequently: true });
    if (!ctx) return buildSingleGrid();

    ctx.clearRect(0, 0, maskW, maskH);
    ctx.drawImage(img, 0, 0, maskW, maskH);
    const rgba = ctx.getImageData(0, 0, maskW, maskH).data;

    const solid = new Uint8Array(totalPx);
    for (let i = 0; i < totalPx; i += 1) {
      if (rgba[i * 4 + 3] > 14) solid[i] = 1;
    }

    const rawComp = new Int16Array(totalPx).fill(-1);
    const compAreas: number[] = [];
    const queue = new Int32Array(totalPx);

    for (let i = 0; i < totalPx; i += 1) {
      if (!solid[i] || rawComp[i] !== -1) continue;
      const cid = compAreas.length;
      let head = 0;
      let tail = 0;
      queue[tail++] = i;
      rawComp[i] = cid;
      let area = 0;
      while (head < tail) {
        const cur = queue[head++];
        area += 1;
        const x = cur % maskW;
        const y = (cur / maskW) | 0;
        if (x > 0 && solid[cur - 1] && rawComp[cur - 1] === -1) {
          rawComp[cur - 1] = cid;
          queue[tail++] = cur - 1;
        }
        if (x + 1 < maskW && solid[cur + 1] && rawComp[cur + 1] === -1) {
          rawComp[cur + 1] = cid;
          queue[tail++] = cur + 1;
        }
        if (y > 0 && solid[cur - maskW] && rawComp[cur - maskW] === -1) {
          rawComp[cur - maskW] = cid;
          queue[tail++] = cur - maskW;
        }
        if (y + 1 < maskH && solid[cur + maskW] && rawComp[cur + maskW] === -1) {
          rawComp[cur + maskW] = cid;
          queue[tail++] = cur + maskW;
        }
      }
      compAreas.push(area);
    }

    if (compAreas.length === 0) return buildSingleGrid();

    let mainCid = 0;
    for (let i = 1; i < compAreas.length; i += 1) {
      if (compAreas[i] > compAreas[mainCid]) mainCid = i;
    }

    const cidToIsland = new Int16Array(compAreas.length);
    let islandCount = 1;
    for (let i = 0; i < compAreas.length; i += 1) {
      if (i !== mainCid && compAreas[i] >= 120) {
        cidToIsland[i] = islandCount++;
      }
    }

    if (islandCount <= 1) return buildSingleGrid();

    const minU = new Float32Array(islandCount).fill(1);
    const maxU = new Float32Array(islandCount).fill(0);
    const minV = new Float32Array(islandCount).fill(1);
    const maxV = new Float32Array(islandCount).fill(0);
    const sumU = new Float32Array(islandCount);
    const sumV = new Float32Array(islandCount);
    const counts = new Int32Array(islandCount);

    const owner = new Int16Array(totalPx).fill(-1);
    let vHead = 0;
    let vTail = 0;

    for (let i = 0; i < totalPx; i += 1) {
      const cid = rawComp[i];
      if (cid !== -1) {
        const isl = cidToIsland[cid];
        owner[i] = isl;
        queue[vTail++] = i;
        const u = ((i % maskW) + 0.5) / maskW;
        const v = (((i / maskW) | 0) + 0.5) / maskH;
        sumU[isl] += u;
        sumV[isl] += v;
        counts[isl] += 1;
        if (u < minU[isl]) minU[isl] = u;
        if (u > maxU[isl]) maxU[isl] = u;
        if (v < minV[isl]) minV[isl] = v;
        if (v > maxV[isl]) maxV[isl] = v;
      }
    }

    // Flood Voronoi regions across transparent gaps so anti-aliased borders never clip
    while (vHead < vTail) {
      const cur = queue[vHead++];
      const isl = owner[cur];
      const x = cur % maskW;
      const y = (cur / maskW) | 0;
      if (x > 0 && owner[cur - 1] === -1) {
        owner[cur - 1] = isl;
        queue[vTail++] = cur - 1;
      }
      if (x + 1 < maskW && owner[cur + 1] === -1) {
        owner[cur + 1] = isl;
        queue[vTail++] = cur + 1;
      }
      if (y > 0 && owner[cur - maskW] === -1) {
        owner[cur - maskW] = isl;
        queue[vTail++] = cur - maskW;
      }
      if (y + 1 < maskH && owner[cur + maskW] === -1) {
        owner[cur + maskW] = isl;
        queue[vTail++] = cur + maskW;
      }
    }

    const islandMask = new Uint8Array(totalPx);
    for (let i = 0; i < totalPx; i += 1) {
      islandMask[i] = owner[i] >= 0 ? owner[i] : 0;
    }

    const vertices: MeshVertex[] = [];
    const indices: number[] = [];

    // Full [0..1]x[0..1] mesh for main body (island 0)
    const c0u = counts[0] > 0 ? sumU[0] / counts[0] : 0.5;
    const c0v = counts[0] > 0 ? sumV[0] / counts[0] : 0.5;
    appendSubGrid(vertices, indices, 0, 0, 1, 1, meshCols, meshRows, 0, c0u, c0v);

    // Generously padded sub-grids for each floating companion bot (islands 1..4)
    for (let isl = 1; isl < islandCount; isl += 1) {
      if (counts[isl] === 0) continue;
      const cu = sumU[isl] / counts[isl];
      const cv = sumV[isl] / counts[isl];
      const u0 = clamp(minU[isl] - 0.06, 0, 1);
      const u1 = clamp(maxU[isl] + 0.06, 0, 1);
      const v0 = clamp(minV[isl] - 0.06, 0, 1);
      const v1 = clamp(maxV[isl] + 0.06, 0, 1);
      appendSubGrid(vertices, indices, u0, v0, u1, v1, 14, 16, isl, cu, cv);
    }

    return {
      vertices,
      indices: new Uint16Array(indices),
      islandMask,
      maskW,
      maskH,
    };
  } catch {
    return buildSingleGrid();
  }
}

type FrameRigPose = {
  hipSwayU: number;
  bounceV: number;
  bodyTilt: number;
  breathScale: number;
  squashX: number;
  squashY: number;
  leftStepV: number;
  rightStepV: number;
  leftStepTilt: number;
  rightStepTilt: number;
};

export class StageRenderer {
  private canvas: HTMLCanvasElement;
  private stageEl: HTMLElement;
  private gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
  private isWebGL2 = false;
  private ctx2d: CanvasRenderingContext2D | null = null;

  private charProg: WebGLProgram | null = null;
  private shadowProg: WebGLProgram | null = null;
  private vbo: WebGLBuffer | null = null;
  private shadowVbo: WebGLBuffer | null = null;
  private dummyIslandTex: WebGLTexture | null = null;

  private assets = new Map<CharacterId, CharacterAsset>();
  private loadingPromises = new Map<CharacterId, Promise<CharacterAsset | null>>();

  private activeId: CharacterId = "avo";
  private activeAsset: CharacterAsset | null = null;

  private rafId: number | null = null;
  private running = false;
  private reducedMotion = false;

  private startTime = performance.now();
  private lastTime = performance.now();

  // Pointer look spring
  private targetPointerX = 0;
  private targetPointerY = 0;
  private pointerX = 0;
  private pointerY = 0;
  private pointerVelX = 0;
  private pointerVelY = 0;

  // Hover & Press springs (continuous C2 velocity, never jump)
  private targetHover = 0;
  private hoverVal = 0;
  private hoverVel = 0;

  private targetPress = 0;
  private pressVal = 0;
  private pressVel = 0;

  // Monotonic continuous action phase + smooth spring envelope (zero reset cuts even on rapid clicks!)
  private actionHoldTimer = 0;
  private actionEnv = 0;
  private actionEnvVel = 0;
  private actionPhase = 0;
  private popVel = 0;
  private popVal = 0;

  // Character arrival spring
  private switchStart = -100;
  private switchDir = 1;

  private resizeObserver: ResizeObserver | null = null;
  private canvasW = 1000;
  private canvasH = 800;
  private stageLeft = 250;
  private stageTop = 100;
  private stageW = 500;
  private stageH = 600;
  private dpr = 1;

  constructor(canvas: HTMLCanvasElement, stageEl: HTMLElement, reducedMotion: boolean) {
    this.canvas = canvas;
    this.stageEl = stageEl;
    this.reducedMotion = reducedMotion;
    this.initContext();
    this.setupResizeObserver();
  }

  private initContext(): void {
    const gl2 = this.canvas.getContext("webgl2", {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      powerPreference: "high-performance",
    });
    const gl =
      gl2 ??
      this.canvas.getContext("webgl", {
        alpha: true,
        antialias: true,
        premultipliedAlpha: true,
      });

    if (gl) {
      this.gl = gl;
      this.isWebGL2 = Boolean(gl2);
      this.charProg = compileProgram(gl, VERT_CHAR_SRC, FRAG_CHAR_SRC);
      this.shadowProg = compileProgram(gl, VERT_SHADOW_SRC, FRAG_SHADOW_SRC);
      this.vbo = gl.createBuffer();
      this.shadowVbo = gl.createBuffer();
      this.dummyIslandTex = gl.createTexture();

      if (this.dummyIslandTex) {
        gl.bindTexture(gl.TEXTURE_2D, this.dummyIslandTex);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.LUMINANCE,
          1,
          1,
          0,
          gl.LUMINANCE,
          gl.UNSIGNED_BYTE,
          new Uint8Array([0]),
        );
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      }

      if (this.charProg && this.shadowProg && this.vbo && this.shadowVbo && this.dummyIslandTex) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        return;
      }
      this.gl = null;
    }

    this.ctx2d = this.canvas.getContext("2d");
  }

  private syncSize(): boolean {
    const cRect = this.canvas.getBoundingClientRect();
    const sRect = this.stageEl.getBoundingClientRect();
    if (cRect.width < 4 || cRect.height < 4 || sRect.width < 4 || sRect.height < 4) {
      return false;
    }
    this.canvasW = cRect.width;
    this.canvasH = cRect.height;
    this.stageLeft = sRect.left - cRect.left;
    this.stageTop = sRect.top - cRect.top;
    this.stageW = sRect.width;
    this.stageH = sRect.height;

    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const bw = Math.round(this.canvasW * this.dpr);
    const bh = Math.round(this.canvasH * this.dpr);
    if (this.canvas.width !== bw || this.canvas.height !== bh) {
      this.canvas.width = bw;
      this.canvas.height = bh;
      if (this.gl) {
        this.gl.viewport(0, 0, bw, bh);
      }
    }
    return true;
  }

  private setupResizeObserver(): void {
    this.syncSize();
    this.resizeObserver = new ResizeObserver(() => {
      if (this.syncSize() && !this.running) {
        this.renderFrame(performance.now());
      }
    });
    this.resizeObserver.observe(this.canvas);
    this.resizeObserver.observe(this.stageEl);
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    if (reduced) {
      this.targetPointerX = 0;
      this.targetPointerY = 0;
      this.pointerX = 0;
      this.pointerY = 0;
      this.targetHover = 0;
      this.hoverVal = 0;
      this.targetPress = 0;
      this.pressVal = 0;
      this.actionHoldTimer = 0;
      this.actionEnv = 0;
      this.popVal = 0;
    }
    if (this.syncSize()) {
      this.renderFrame(performance.now());
    }
  }

  setPointer(normX: number, normY: number): void {
    if (this.reducedMotion) return;
    this.targetPointerX = clamp(normX, -1, 1);
    this.targetPointerY = clamp(normY, -1, 1);
  }

  resetPointer(): void {
    this.targetPointerX = 0;
    this.targetPointerY = 0;
  }

  setHovered(hovered: boolean): void {
    if (this.reducedMotion) return;
    this.targetHover = hovered ? 1 : 0;
  }

  setPressed(pressed: boolean): void {
    if (this.reducedMotion) return;
    this.targetPress = pressed ? 1 : 0;
  }

  triggerSpecial(): void {
    if (this.reducedMotion) return;
    // Inject smooth upward spring pop + hold active dance envelope without resetting phase!
    this.actionHoldTimer = 1.05;
    this.popVel = 0.58;
    if (!this.running && this.syncSize()) {
      this.renderFrame(performance.now());
    }
  }

  async setCharacter(id: CharacterId, animateArrival = true, direction = 1): Promise<void> {
    this.activeId = id;
    this.switchDir = direction >= 0 ? 1 : -1;
    this.actionHoldTimer = 0;
    this.targetPress = 0;
    const asset = await this.loadCharacter(id);
    if (this.activeId !== id || !asset) return;
    this.activeAsset = asset;
    if (animateArrival && !this.reducedMotion) {
      this.switchStart = (performance.now() - this.startTime) / 1000;
    } else {
      this.switchStart = -100;
    }
    if (this.syncSize()) {
      this.renderFrame(performance.now());
    }
  }

  preloadAll(): void {
    const schedule =
      "requestIdleCallback" in window
        ? (cb: () => void) =>
            (window as Window & { requestIdleCallback: (fn: () => void) => void }).requestIdleCallback(cb)
        : (cb: () => void) => window.setTimeout(cb, 120);

    schedule(() => {
      for (const spec of CHARACTERS) {
        if (!this.assets.has(spec.id)) {
          void this.loadCharacter(spec.id);
        }
      }
    });
  }

  private loadCharacter(id: CharacterId): Promise<CharacterAsset | null> {
    const existing = this.assets.get(id);
    if (existing) return Promise.resolve(existing);

    const inflight = this.loadingPromises.get(id);
    if (inflight) return inflight;

    const spec = CHARACTERS.find((c) => c.id === id);
    if (!spec) return Promise.resolve(null);

    const promise = new Promise<CharacterAsset | null>((resolve) => {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => {
        const finalize = () => {
          const built = buildMeshAndIslands(img, spec);
          let texture: WebGLTexture | null = null;
          let islandTexture: WebGLTexture | null = null;
          let ibo: WebGLBuffer | null = null;
          const gl = this.gl;

          if (gl) {
            texture = gl.createTexture();
            if (texture) {
              gl.bindTexture(gl.TEXTURE_2D, texture);
              gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
              gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
              if (this.isWebGL2) {
                gl.generateMipmap(gl.TEXTURE_2D);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
              } else {
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
              }
            }

            if (built.islandMask && built.maskW > 0 && built.maskH > 0) {
              islandTexture = gl.createTexture();
              if (islandTexture) {
                gl.bindTexture(gl.TEXTURE_2D, islandTexture);
                gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
                gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
                gl.texImage2D(
                  gl.TEXTURE_2D,
                  0,
                  gl.LUMINANCE,
                  built.maskW,
                  built.maskH,
                  0,
                  gl.LUMINANCE,
                  gl.UNSIGNED_BYTE,
                  built.islandMask,
                );
              }
            }

            ibo = gl.createBuffer();
            if (ibo) {
              gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
              gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, built.indices, gl.STATIC_DRAW);
            }
          }

          const asset: CharacterAsset = {
            spec,
            image: img,
            texture,
            islandTexture,
            hasIslands: Boolean(islandTexture),
            ibo,
            vertices: built.vertices,
            indexCount: built.indices.length,
            posBufferData: new Float32Array(built.vertices.length * 5),
          };
          this.assets.set(id, asset);
          this.loadingPromises.delete(id);
          resolve(asset);
        };

        if (typeof img.decode === "function") {
          img.decode().then(finalize, finalize);
        } else {
          finalize();
        }
      };
      img.onerror = () => {
        this.loadingPromises.delete(id);
        resolve(null);
      };
      img.src = spec.image;
    });

    this.loadingPromises.set(id, promise);
    return promise;
  }

  start(): void {
    if (this.running) return;
    this.syncSize();
    this.running = true;
    this.lastTime = performance.now();
    const tick = (now: number) => {
      if (!this.running) return;
      this.renderFrame(now);
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  stop(): void {
    this.running = false;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private stepPhysics(dt: number): void {
    const h = Math.min(dt, 0.04);

    // 1. Pointer look spring
    const pStiff = 90;
    const pDamp = 17;
    this.pointerVelX += ((this.targetPointerX - this.pointerX) * pStiff - this.pointerVelX * pDamp) * h;
    this.pointerVelY += ((this.targetPointerY - this.pointerY) * pStiff - this.pointerVelY * pDamp) * h;
    this.pointerX += this.pointerVelX * h;
    this.pointerY += this.pointerVelY * h;

    // 2. Hover spring (smooth buoyant perk-up)
    const hStiff = 120;
    const hDamp = 19;
    this.hoverVel += ((this.targetHover - this.hoverVal) * hStiff - this.hoverVel * hDamp) * h;
    this.hoverVal += this.hoverVel * h;

    // 3. Mouse/Pointer Press spring (playful elastic squash & rebound on release)
    const prStiff = 310;
    const prDamp = 21;
    this.pressVel += ((this.targetPress - this.pressVal) * prStiff - this.pressVel * prDamp) * h;
    this.pressVal += this.pressVel * h;

    // 4. Click Pop spring (upward elastic impulse on click)
    const popStiff = 210;
    const popDamp = 15;
    this.popVel += (-this.popVal * popStiff - this.popVel * popDamp) * h;
    this.popVal += this.popVel * h;

    // 5. Continuous Click Signature Action envelope & monotonic phase (never jumps!)
    if (this.actionHoldTimer > 0) {
      this.actionHoldTimer = Math.max(0, this.actionHoldTimer - h);
    }
    const targetEnv = this.actionHoldTimer > 0 ? 1 : 0;
    const envStiff = targetEnv > 0.5 ? 115 : 42;
    const envDamp = targetEnv > 0.5 ? 19 : 13;
    this.actionEnvVel += ((targetEnv - this.actionEnv) * envStiff - this.actionEnvVel * envDamp) * h;
    this.actionEnv = clamp(this.actionEnv + this.actionEnvVel * h, 0, 1.15);
    this.actionPhase += h * (4.2 + 3.2 * this.actionEnv);
  }

  private computeArrival(t: number): { offsetX: number; offsetY: number; scale: number; opacity: number } {
    const elapsed = t - this.switchStart;
    const dur = 0.36;
    if (elapsed < 0 || elapsed >= dur || this.reducedMotion) {
      return { offsetX: 0, offsetY: 0, scale: 1, opacity: 1 };
    }
    const p = elapsed / dur;
    const decay = Math.exp(-6.5 * p);
    const wave = Math.cos(p * Math.PI * 1.65);
    const spring = 1 - decay * wave;
    return {
      offsetX: (1 - smoothstep(0, 0.85, p)) * 0.028 * this.switchDir,
      offsetY: (1 - spring) * 0.026,
      scale: 0.93 + 0.07 * spring,
      opacity: smoothstep(0, 0.38, p),
    };
  }

  private computeBodyPose(spec: CharacterSpec, t: number): FrameRigPose {
    if (this.reducedMotion) {
      return {
        hipSwayU: 0,
        bounceV: 0,
        bodyTilt: 0,
        breathScale: 1,
        squashX: 1,
        squashY: 1,
        leftStepV: 0,
        rightStepV: 0,
        leftStepTilt: 0,
        rightStepTilt: 0,
      };
    }

    const specEnv = this.actionEnv;
    const specPhase = this.actionPhase;
    const hov = this.hoverVal;
    const prs = this.pressVal;

    // Locked to 118 BPM groove: 118 / 60 = 1.9667 beats/sec -> half-time sway omega = pi * (118 / 60) = 3.0892 rad/s
    const baseOmega = Math.PI * (118 / 60);
    const s1 = Math.sin(t * baseOmega);
    const c1 = Math.cos(t * baseOmega);
    const s2 = Math.sin(t * baseOmega * 2 - 0.3);

    let swayAmp = 0.015;
    let bounceAmp = 0.009;
    let tiltAmp = 0.026;
    let stepAmp = 0.012;

    if (spec.id === "potato") {
      swayAmp = 0.021;
      bounceAmp = 0.013;
      tiltAmp = 0.036;
      stepAmp = 0.017;
    } else if (spec.id === "hatopus") {
      swayAmp = 0.013;
      bounceAmp = 0.010;
      tiltAmp = 0.020;
      stepAmp = 0.008;
    } else if (spec.id === "avo") {
      swayAmp = 0.018;
      bounceAmp = 0.008;
      tiltAmp = 0.028;
      stepAmp = 0.011;
    }

    const grooveBoost = 1 + hov * 0.22 + specEnv * 0.95;
    let hipSwayU = s1 * swayAmp * grooveBoost + this.pointerX * (0.013 + hov * 0.006);
    let bounceV =
      s2 * bounceAmp * grooveBoost -
      hov * 0.008 -
      this.popVal * 0.075 -
      this.pointerY * (0.005 + hov * 0.003);
    let bodyTilt =
      (s1 * tiltAmp + c1 * 0.005) * grooveBoost + this.pointerX * (0.025 + hov * 0.012);

    if (spec.id === "pm1" && specEnv > 0.001) {
      bounceV -= (0.5 + 0.5 * Math.sin(specPhase)) * 0.026 * specEnv;
      hipSwayU += Math.sin(specPhase * 1.5) * 0.016 * specEnv;
    }

    if (spec.id === "potato" && specEnv > 0.001) {
      bounceV -= Math.abs(Math.sin(specPhase)) * 0.018 * specEnv;
      bodyTilt += Math.sin(specPhase * 1.5) * 0.042 * specEnv;
    }

    // Alternating left & right boot steps synced to 118 BPM
    const leftRaw = Math.max(0, Math.sin(t * baseOmega + 0.35));
    const rightRaw = Math.max(0, Math.sin(t * baseOmega + Math.PI + 0.35));
    const leftPulse = leftRaw * leftRaw * (3 - 2 * leftRaw);
    const rightPulse = rightRaw * rightRaw * (3 - 2 * rightRaw);

    const stepBoost = (1 + hov * 0.25 + specEnv * 1.25) * clamp(1 - prs * 0.7, 0.2, 1.2);
    const leftStepV = -leftPulse * stepAmp * stepBoost;
    const rightStepV = -rightPulse * stepAmp * stepBoost;

    // Volume-preserving elastic squash on mouse press + subtle stretch on pop rebound!
    const squashX = 1 + prs * 0.052 - this.popVal * 0.07;
    const squashY = 1 - prs * 0.056 + this.popVal * 0.085;
    const breathScale = 1 + Math.sin(t * 1.8) * 0.005 + hov * 0.022 + specEnv * 0.01;

    return {
      hipSwayU,
      bounceV,
      bodyTilt,
      breathScale,
      squashX,
      squashY,
      leftStepV,
      rightStepV,
      leftStepTilt: -leftPulse * 0.042 * stepBoost,
      rightStepTilt: rightPulse * 0.042 * stepBoost,
    };
  }

  private deformVertex(
    vert: MeshVertex,
    spec: CharacterSpec,
    aspect: number,
    t: number,
    pose: FrameRigPose,
  ): [number, number] {
    let u = vert.u;
    let v = vert.v;

    if (this.reducedMotion) return [u, v];

    const specEnv = this.actionEnv;
    const specPhase = this.actionPhase;
    const hov = this.hoverVal;
    const prs = this.pressVal;
    const w = Math.PI * (118 / 60);

    // 1. Apricot's 4 independent floating mini-bots
    if (vert.island > 0 && spec.id === "apricot") {
      const cu = vert.islandCu;
      const cv = vert.islandCv;
      const isLeft = cu < 0.5;
      const isTop = cv < 0.5;

      // Press tucks bots slightly closer toward Apricot; hover lifts them perkily
      const tuckU = (0.52 - cu) * prs * 0.065;
      const tuckV = (0.48 - cv) * prs * 0.045 - hov * 0.012;

      if (isTop && isLeft) {
        const hoverU = Math.sin(t * 2.2 + 0.4) * (0.014 + hov * 0.005) + Math.sin(specPhase * 1.5) * 0.028 * specEnv + tuckU;
        const hoverV = Math.sin(t * 3.1) * 0.017 - specEnv * 0.024 * Math.sin(specPhase) + tuckV;
        const bank = Math.cos(t * 2.2 + 0.4) * 0.065 + Math.sin(specPhase * 1.5) * 0.14 * specEnv;
        [u, v] = rotateAspect(u, v, cu, cv, bank, aspect);
        return [u + hoverU + this.pointerX * 0.018, v + hoverV + this.pointerY * 0.014];
      }
      if (isTop && !isLeft) {
        const hoverU = Math.cos(t * 1.95 + 1.2) * (0.016 + hov * 0.005) - Math.sin(specPhase * 1.5) * 0.028 * specEnv + tuckU;
        const hoverV = Math.sin(t * 3.6 + 0.9) * 0.016 - specEnv * 0.026 * Math.cos(specPhase) + tuckV;
        const bank = Math.sin(t * 1.95 + 1.2) * -0.075 - Math.cos(specPhase * 1.5) * 0.15 * specEnv;
        [u, v] = rotateAspect(u, v, cu, cv, bank, aspect);
        return [u + hoverU + this.pointerX * 0.022, v + hoverV + this.pointerY * 0.016];
      }
      if (!isTop && isLeft) {
        const hoverU = Math.sin(t * 2.5 + 2.3) * (0.012 + hov * 0.004) + Math.cos(specPhase * 1.5) * 0.024 * specEnv + tuckU;
        const hoverV = Math.cos(t * 3.3 + 1.1) * 0.016 - Math.abs(Math.sin(specPhase)) * 0.028 * specEnv + tuckV;
        const bank = Math.sin(t * 2.5 + 2.3) * 0.055 + Math.sin(specPhase * 1.5) * 0.12 * specEnv;
        [u, v] = rotateAspect(u, v, cu, cv, bank, aspect);
        return [u + hoverU + this.pointerX * 0.014, v + hoverV + this.pointerY * 0.01];
      }
      const hop = -Math.abs(Math.sin(t * w)) * 0.013 * (1 + hov * 0.3 + specEnv * 1.7) + prs * 0.008;
      const rollU = Math.sin(t * w * 0.5) * 0.012 * (1 + specEnv * 1.4) + tuckU * 0.5;
      const tilt = Math.cos(t * w * 0.5) * 0.042 * (1 + specEnv * 1.4);
      [u, v] = rotateAspect(u, v, cu, 0.92, tilt, aspect);
      return [u + rollU + this.pointerX * 0.008, v + hop];
    }

    // 2. Local anatomical appendage articulation (Forward Kinematics)
    switch (spec.id) {
      case "avo": {
        const faceShield = ellipseWeight(u, v, 0.48, 0.27, 0.2, 0.24, 0.25);
        const wMop = clamp((1 - smoothstep(0.24, 0.36, u)) * (1 - faceShield), 0, 1);
        if (wMop > 0.001) {
          const sweepAngle =
            (Math.sin(t * w - 0.65) * 0.055 +
              hov * 0.032 -
              prs * 0.05 +
              Math.sin(specPhase * 1.6) * 0.14 * specEnv) *
            wMop;
          const sweepSlideU =
            Math.cos(t * w - 0.4) * 0.008 * (1 + specEnv * 1.8) * wMop * smoothstep(0.4, 0.92, v);
          [u, v] = rotateAspect(u, v, 0.29, 0.40, sweepAngle, aspect);
          u += sweepSlideU;
        }
        const wRightHand = capsuleWeight(u, v, 0.72, 0.42, 0.88, 0.56, 0.06, 0.13, aspect) * (1 - faceShield);
        if (wRightHand > 0.001) {
          const patAngle =
            (Math.sin(t * w * 2 + 0.8) * 0.058 - hov * 0.035 + prs * 0.06 + Math.sin(specPhase * 2.2) * 0.14 * specEnv) *
            wRightHand;
          [u, v] = rotateAspect(u, v, 0.71, 0.43, patAngle, aspect);
        }
        const wVac = smoothstep(0.60, 0.69, u) * smoothstep(0.56, 0.66, v);
        if (wVac > 0.001) {
          const purrV =
            -Math.abs(Math.sin(t * w * 2)) *
            0.007 *
            (1 + hov * 0.45 + specEnv * 2.0) *
            wVac *
            (1 - smoothstep(0.86, 0.95, v));
          const lidPop =
            ellipseWeight(u, v, 0.84, 0.66, 0.11, 0.09, 0.4) *
            (-(0.004 * hov + 0.014 * specEnv * (0.5 + 0.5 * Math.sin(specPhase * 2))));
          v += purrV + lidPop;
        }
        break;
      }

      case "apricot": {
        const faceShield = ellipseWeight(u, v, 0.52, 0.35, 0.22, 0.24, 0.28);
        const wBaton = capsuleWeight(u, v, 0.21, 0.47, 0.41, 0.08, 0.085, 0.16, aspect) * (1 - faceShield);
        if (wBaton > 0.001) {
          const beatArc =
            Math.sin(t * w - 0.45) * 0.072 +
            Math.sin(t * w * 2) * 0.026 -
            hov * 0.035 +
            prs * 0.07 +
            Math.sin(specPhase * 1.6) * 0.16 * specEnv;
          [u, v] = rotateAspect(u, v, 0.27, 0.50, beatArc * wBaton, aspect);
        }
        const wLeftHand = capsuleWeight(u, v, 0.73, 0.55, 0.94, 0.48, 0.07, 0.14, aspect) * (1 - faceShield);
        if (wLeftHand > 0.001) {
          const cueAngle =
            (Math.cos(t * w - 0.3) * 0.065 - hov * 0.03 + prs * 0.06 - Math.sin(specPhase * 1.6) * 0.14 * specEnv) *
            wLeftHand;
          [u, v] = rotateAspect(u, v, 0.72, 0.56, cueAngle, aspect);
        }
        break;
      }

      case "hatopus": {
        const headCore = ellipseWeight(u, v, 0.48, 0.37, 0.185, 0.23, 0.32);
        const aboveBoots = 1 - smoothstep(0.68, 0.80, v);
        const wTentacle = clamp((1 - headCore) * aboveBoots, 0, 1);
        if (wTentacle > 0.001) {
          const dx = (u - 0.48) * aspect;
          const dy = v - 0.43;
          const dist = Math.hypot(dx, dy);
          const theta = Math.atan2(dy, dx);
          const radialAmp = smoothstep(0.12, 0.36, dist) * wTentacle;

          // Hover gently fans all 7 hats outward; press curls them slightly inward!
          const radialBloom = 1 + (hov * 0.026 - prs * 0.042) * radialAmp;
          u = 0.48 + (u - 0.48) * radialBloom;
          v = 0.43 + (v - 0.43) * radialBloom;

          const wavePhase = t * (2.6 + hov * 0.4) - dist * 6.0 - theta * 2.0;
          const juggleWave = specEnv * Math.sin(specPhase * 1.6 - theta * 2.5) * 0.038;
          const tangAngle = (Math.sin(wavePhase) * (0.046 + hov * 0.01) + juggleWave * 1.4) * radialAmp;
          const bobV = (Math.cos(wavePhase) * 0.011 - Math.abs(juggleWave) * 0.85) * radialAmp;

          [u, v] = rotateAspect(u, v, 0.48, 0.43, tangAngle, aspect);
          v += bobV;
        }
        break;
      }

      case "pm1": {
        const consoleBody = ellipseWeight(u, v, 0.51, 0.39, 0.25, 0.27, 0.22);
        const wCtrlHigh = clamp(
          (1 - smoothstep(0.24, 0.35, u)) * (1 - smoothstep(0.50, 0.62, v)) * (1 - consoleBody),
          0,
          1,
        );
        if (wCtrlHigh > 0.001) {
          const cordBounce =
            (Math.sin(t * w - 0.8) * 0.065 +
              hov * 0.038 -
              prs * 0.075 +
              Math.sin(specPhase * 2.0) * 0.14 * specEnv) *
            wCtrlHigh;
          [u, v] = rotateAspect(u, v, 0.26, 0.46, cordBounce, aspect);
        }
        const wCtrlLow = clamp(smoothstep(0.70, 0.80, u) * smoothstep(0.42, 0.52, v) * (1 - consoleBody), 0, 1);
        if (wCtrlLow > 0.001) {
          const cordSwing =
            (Math.cos(t * w - 0.5) * 0.065 -
              hov * 0.04 +
              prs * 0.075 -
              Math.sin(specPhase * 2.0) * 0.15 * specEnv) *
            wCtrlLow;
          [u, v] = rotateAspect(u, v, 0.74, 0.49, cordSwing, aspect);
        }
        break;
      }

      case "routary": {
        const bodyFace = ellipseWeight(u, v, 0.48, 0.35, 0.18, 0.14, 0.25);
        const wHandset = clamp(
          (1 - smoothstep(0.21, 0.28, v)) *
            smoothstep(0.20, 0.28, u) *
            (1 - smoothstep(0.78, 0.86, u)) *
            (1 - bodyFace),
          0,
          1,
        );
        if (wHandset > 0.001) {
          const ringLift =
            (-0.004 * (0.5 + 0.5 * Math.sin(t * w * 2)) - hov * 0.008 + prs * 0.006 - specEnv * 0.025) *
            wHandset;
          const ringBuzz = (Math.sin(t * 42) * 0.028 * specEnv + Math.sin(t * 24) * 0.005 * hov) * wHandset;
          [u, v] = rotateAspect(u, v, 0.53, 0.17, ringBuzz, aspect);
          v += ringLift;
        }
        const wDial = ellipseWeight(u, v, 0.435, 0.525, 0.115, 0.095, 0.32);
        if (wDial > 0.001) {
          const dialSpin =
            (Math.sin(t * w) * 0.08 + hov * 0.12 - prs * 0.18 + Math.sin(specPhase) * 0.65 * specEnv) * wDial;
          [u, v] = rotateAspect(u, v, 0.435, 0.525, dialSpin, aspect);
        }
        const wPlugLeft = clamp((1 - smoothstep(0.22, 0.32, u)) * (1 - smoothstep(0.50, 0.60, v)), 0, 1);
        if (wPlugLeft > 0.001) {
          const ang =
            (Math.sin(t * w - 0.7) * 0.07 + hov * 0.035 - prs * 0.065 + Math.sin(specPhase * 1.6) * 0.15 * specEnv) *
            wPlugLeft;
          [u, v] = rotateAspect(u, v, 0.28, 0.44, ang, aspect);
        }
        const wPlugRight = clamp(
          smoothstep(0.68, 0.77, u) * smoothstep(0.40, 0.50, v) * (1 - smoothstep(0.76, 0.84, v)),
          0,
          1,
        );
        if (wPlugRight > 0.001) {
          const ang =
            (Math.cos(t * w - 0.6) * 0.07 - hov * 0.035 + prs * 0.065 - Math.cos(specPhase * 1.6) * 0.15 * specEnv) *
            wPlugRight;
          [u, v] = rotateAspect(u, v, 0.71, 0.47, ang, aspect);
        }
        break;
      }

      case "potato": {
        const potatoCore = ellipseWeight(u, v, 0.48, 0.44, 0.22, 0.29, 0.22);
        const wDiscoArm = clamp(
          (1 - smoothstep(0.22, 0.32, u)) * (1 - smoothstep(0.46, 0.56, v)) * (1 - potatoCore),
          0,
          1,
        );
        if (wDiscoArm > 0.001) {
          const pump =
            (Math.sin(t * w - 0.4) * 0.085 +
              hov * 0.045 -
              prs * 0.08 +
              Math.sin(specPhase * 1.6) * 0.18 * specEnv) *
            wDiscoArm;
          [u, v] = rotateAspect(u, v, 0.28, 0.44, pump, aspect);
        }
        const wDrinkArm = clamp(
          smoothstep(0.66, 0.75, u) * (1 - smoothstep(0.54, 0.62, v)) * (1 - potatoCore),
          0,
          1,
        );
        if (wDrinkArm > 0.001) {
          const gyroStabilize = -pose.bodyTilt * 0.82 - hov * 0.03 + Math.sin(specPhase * 1.5) * 0.07 * specEnv;
          const toastLift = (-hov * 0.007 - specEnv * 0.02 * (0.5 + 0.5 * Math.sin(specPhase))) * wDrinkArm;
          [u, v] = rotateAspect(u, v, 0.69, 0.46, gyroStabilize * wDrinkArm, aspect);
          v += toastLift;
        }
        break;
      }
    }

    // 3. Grounded Spine & Alternating Foot Kinematics
    const groundV = spec.groundV;
    const hipV = groundV - 0.27;
    const upperWeight = smoothstep(groundV - 0.025, hipV, v);

    if (upperWeight > 0.001) {
      const s = 1 + (pose.breathScale - 1) * upperWeight;
      u = 0.5 + (u - 0.5) * s;
      v = hipV + (v - hipV) * s;
    }

    const tilt = pose.bodyTilt * upperWeight;
    if (Math.abs(tilt) > 1e-5) {
      [u, v] = rotateAspect(u, v, 0.5, hipV, tilt, aspect);
    }
    u += pose.hipSwayU * upperWeight;
    v += pose.bounceV * upperWeight;

    const footZone = 1 - upperWeight;
    if (footZone > 0.001) {
      const rightSide = smoothstep(0.45, 0.55, vert.u);
      const leftSide = 1 - rightSide;
      const stepLift = (leftSide * pose.leftStepV + rightSide * pose.rightStepV) * footZone;
      const stepTilt = (leftSide * pose.leftStepTilt + rightSide * pose.rightStepTilt) * footZone;
      if (Math.abs(stepTilt) > 1e-5) {
        const footPivotU = leftSide > 0.5 ? 0.36 : 0.64;
        [u, v] = rotateAspect(u, v, footPivotU, hipV + 0.12, stepTilt, aspect);
      }
      v += stepLift;
    }

    // 4. Tactile Squash & Stretch anchored cleanly at the boot soles (groundV)
    if (Math.abs(pose.squashX - 1) > 1e-4 || Math.abs(pose.squashY - 1) > 1e-4) {
      u = 0.5 + (u - 0.5) * pose.squashX;
      v = groundV + (v - groundV) * pose.squashY;
    }

    return [u, v];
  }

  private renderFrame(nowMs: number): void {
    const dt = Math.max(0, (nowMs - this.lastTime) / 1000);
    this.lastTime = nowMs;
    const t = (nowMs - this.startTime) / 1000;

    this.stepPhysics(dt);

    const asset = this.activeAsset;
    if (!asset || this.canvasW < 4 || this.canvasH < 4 || this.stageW < 4 || this.stageH < 4) return;

    const { spec } = asset;
    const aspect = spec.width / spec.height;
    const arrival = this.computeArrival(t);
    const pose = this.computeBodyPose(spec, t);

    // Center the character's visible vertical span [topV..groundV] inside #character-stage
    // while the oversized hero canvas provides abundant headroom on all 4 sides (zero clipping!)
    const cw = this.canvasW;
    const ch = this.canvasH;
    const topV = 0.02;
    const visibleSpanV = Math.max(0.75, spec.groundV - topV);
    const fitScale =
      Math.min((this.stageW * 0.92) / spec.width, (this.stageH * 0.94) / (spec.height * visibleSpanV)) *
      arrival.scale;
    const drawW = spec.width * fitScale;
    const drawH = spec.height * fitScale;
    const visibleDrawH = drawH * visibleSpanV;
    const originX = this.stageLeft + (this.stageW - drawW) * 0.5 + arrival.offsetX * this.stageW;
    const originY =
      this.stageTop + (this.stageH - visibleDrawH) * 0.5 - drawH * topV + arrival.offsetY * this.stageH;

    const gl = this.gl;
    if (
      gl &&
      this.charProg &&
      this.shadowProg &&
      this.vbo &&
      this.shadowVbo &&
      this.dummyIslandTex &&
      asset.texture &&
      asset.ibo
    ) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      const toClipX = (px: number) => (px / cw) * 2 - 1;
      const toClipY = (py: number) => 1 - (py / ch) * 2;

      // 1. Grounded contact shadow beneath boots
      const isDark = document.documentElement.classList.contains("dark");
      const shadowCenterU = 0.5 + pose.hipSwayU * 0.45;
      const shadowCenterX = originX + shadowCenterU * drawW;
      const shadowCenterY = originY + (spec.groundV + 0.006) * drawH;
      const shadowRx = drawW * (spec.id === "avo" ? 0.40 : 0.33) * pose.squashX;
      const shadowRy = Math.max(10, drawH * 0.042);

      const sx0 = toClipX(shadowCenterX - shadowRx);
      const sx1 = toClipX(shadowCenterX + shadowRx);
      const sy0 = toClipY(shadowCenterY - shadowRy);
      const sy1 = toClipY(shadowCenterY + shadowRy);

      const shadowQuad = new Float32Array([
        sx0, sy0, 0, 0,
        sx1, sy0, 1, 0,
        sx0, sy1, 0, 1,
        sx1, sy0, 1, 0,
        sx1, sy1, 1, 1,
        sx0, sy1, 0, 1,
      ]);

      gl.useProgram(this.shadowProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.shadowVbo);
      gl.bufferData(gl.ARRAY_BUFFER, shadowQuad, gl.STREAM_DRAW);

      const sPosLoc = gl.getAttribLocation(this.shadowProg, "aPos");
      const sUvLoc = gl.getAttribLocation(this.shadowProg, "aUv");
      gl.enableVertexAttribArray(sPosLoc);
      gl.enableVertexAttribArray(sUvLoc);
      gl.vertexAttribPointer(sPosLoc, 2, gl.FLOAT, false, 16, 0);
      gl.vertexAttribPointer(sUvLoc, 2, gl.FLOAT, false, 16, 8);

      const baseShadowAlpha =
        (isDark ? 0.50 : 0.20) *
        arrival.opacity *
        clamp(1 + pose.bounceV * 7 + this.pressVal * 0.18, 0.58, 1.2);
      const leftScale = clamp(1 + pose.leftStepV * 14, 0.62, 1.05);
      const rightScale = clamp(1 + pose.rightStepV * 14, 0.62, 1.05);

      gl.uniform1f(gl.getUniformLocation(this.shadowProg, "uAlpha"), baseShadowAlpha);
      gl.uniform1f(gl.getUniformLocation(this.shadowProg, "uLeftScale"), leftScale);
      gl.uniform1f(gl.getUniformLocation(this.shadowProg, "uRightScale"), rightScale);
      gl.uniform3f(
        gl.getUniformLocation(this.shadowProg, "uShadowColor"),
        isDark ? 0.01 : 0.08,
        isDark ? 0.01 : 0.07,
        isDark ? 0.02 : 0.06,
      );
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      // 2. Deform & draw character mesh
      const { vertices, posBufferData } = asset;
      for (let i = 0; i < vertices.length; i += 1) {
        const vert = vertices[i];
        const [du, dv] = this.deformVertex(vert, spec, aspect, t, pose);
        const px = originX + du * drawW;
        const py = originY + dv * drawH;
        const base = i * 5;
        posBufferData[base] = toClipX(px);
        posBufferData[base + 1] = toClipY(py);
        posBufferData[base + 2] = vert.u;
        posBufferData[base + 3] = vert.v;
        posBufferData[base + 4] = vert.island;
      }

      gl.useProgram(this.charProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, posBufferData, gl.STREAM_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, asset.ibo);

      const cPosLoc = gl.getAttribLocation(this.charProg, "aPos");
      const cUvLoc = gl.getAttribLocation(this.charProg, "aUv");
      const cIslLoc = gl.getAttribLocation(this.charProg, "aIsland");
      gl.enableVertexAttribArray(cPosLoc);
      gl.enableVertexAttribArray(cUvLoc);
      gl.enableVertexAttribArray(cIslLoc);
      gl.vertexAttribPointer(cPosLoc, 2, gl.FLOAT, false, 20, 0);
      gl.vertexAttribPointer(cUvLoc, 2, gl.FLOAT, false, 20, 8);
      gl.vertexAttribPointer(cIslLoc, 1, gl.FLOAT, false, 20, 16);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, asset.texture);
      gl.uniform1i(gl.getUniformLocation(this.charProg, "uTex"), 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, asset.islandTexture ?? this.dummyIslandTex);
      gl.uniform1i(gl.getUniformLocation(this.charProg, "uIslandTex"), 1);

      gl.uniform1f(gl.getUniformLocation(this.charProg, "uHasIslands"), asset.hasIslands ? 1 : 0);
      gl.uniform1f(gl.getUniformLocation(this.charProg, "uOpacity"), arrival.opacity);

      gl.drawElements(gl.TRIANGLES, asset.indexCount, gl.UNSIGNED_SHORT, 0);
      if (cIslLoc >= 0) gl.disableVertexAttribArray(cIslLoc);
      return;
    }

    // 2D Canvas fallback
    const ctx = this.ctx2d;
    if (ctx) {
      ctx.save();
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, cw, ch);
      ctx.globalAlpha = arrival.opacity;

      const pivotX = originX + 0.5 * drawW + pose.hipSwayU * drawW;
      const pivotY = originY + spec.groundV * drawH + pose.bounceV * drawH;

      ctx.fillStyle = document.documentElement.classList.contains("dark")
        ? "rgba(0,0,0,0.45)"
        : "rgba(20,19,18,0.16)";
      ctx.beginPath();
      ctx.ellipse(
        pivotX,
        originY + spec.groundV * drawH + 4,
        drawW * 0.28 * pose.squashX,
        12,
        0,
        0,
        Math.PI * 2,
      );
      ctx.fill();

      ctx.translate(pivotX, pivotY);
      ctx.rotate(pose.bodyTilt);
      ctx.scale(pose.breathScale * pose.squashX, pose.breathScale * pose.squashY);
      ctx.drawImage(asset.image, -0.5 * drawW, -spec.groundV * drawH, drawW, drawH);
      ctx.restore();
    }
  }

  destroy(): void {
    this.stop();
    this.resizeObserver?.disconnect();
  }
}
