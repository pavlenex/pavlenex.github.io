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
  island: number; // 0 = main character, 1..4 = floating companion bots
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
  posBufferData: Float32Array; // interleaved [x, y, u, v, island] -> 5 floats (20 bytes)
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
  const meshCols = 46;
  const meshRows = 58;

  const buildSingleGrid = (): BuiltMesh => {
    const vertices: MeshVertex[] = [];
    const idx: number[] = [];
    const stride = meshCols + 1;
    for (let r = 0; r <= meshRows; r += 1) {
      for (let c = 0; c <= meshCols; c += 1) {
        vertices.push({ u: c / meshCols, v: r / meshRows, island: 0, islandCu: 0.5, islandCv: 0.5 });
      }
    }
    for (let r = 0; r < meshRows; r += 1) {
      for (let c = 0; c < meshCols; c += 1) {
        const i0 = r * stride + c;
        const i1 = i0 + 1;
        const i2 = i0 + stride;
        const i3 = i2 + 1;
        idx.push(i0, i2, i1, i1, i2, i3);
      }
    }
    return { vertices, indices: new Uint16Array(idx), islandMask: null, maskW: 0, maskH: 0 };
  };

  try {
    // High-precision 220x285 probe cleanly separates disjoint floating companions (Apricot's 4 bots)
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

    // 4-connected BFS for connected components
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
    if (spec.id === "apricot") {
      for (let i = 0; i < compAreas.length; i += 1) {
        if (i !== mainCid && compAreas[i] >= 120) {
          cidToIsland[i] = islandCount++;
        }
      }
    }

    // Build Voronoi-dilated pixel ownership map when multiple islands exist
    let islandMask: Uint8Array | null = null;
    const islandCentroidsU = new Float32Array(islandCount);
    const islandCentroidsV = new Float32Array(islandCount);
    const islandPixelCounts = new Int32Array(islandCount);

    const owner = new Int16Array(totalPx).fill(-1);
    let vHead = 0;
    let vTail = 0;

    for (let i = 0; i < totalPx; i += 1) {
      const cid = rawComp[i];
      if (cid !== -1) {
        const isl = cidToIsland[cid];
        owner[i] = isl;
        queue[vTail++] = i;
        const x = i % maskW;
        const y = (i / maskW) | 0;
        islandCentroidsU[isl] += (x + 0.5) / maskW;
        islandCentroidsV[isl] += (y + 0.5) / maskH;
        islandPixelCounts[isl] += 1;
      }
    }

    for (let isl = 0; isl < islandCount; isl += 1) {
      if (islandPixelCounts[isl] > 0) {
        islandCentroidsU[isl] /= islandPixelCounts[isl];
        islandCentroidsV[isl] /= islandPixelCounts[isl];
      }
    }

    if (islandCount > 1) {
      // Multi-source BFS Voronoi flood across transparent air so anti-aliased fringes stay cleanly partitioned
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

      islandMask = new Uint8Array(totalPx);
      for (let i = 0; i < totalPx; i += 1) {
        islandMask[i] = owner[i] >= 0 ? owner[i] : 0;
      }
    }

    // Emit trimmed mesh cells per island (46x58 grid)
    const vertices: MeshVertex[] = [];
    const indices: number[] = [];

    for (let isl = 0; isl < islandCount; isl += 1) {
      const cellOccupied = new Uint8Array(meshCols * meshRows);
      for (let py = 0; py < maskH; py += 1) {
        const cy = Math.min(meshRows - 1, ((py * meshRows) / maskH) | 0);
        const rowBase = py * maskW;
        for (let px = 0; px < maskW; px += 1) {
          const cid = rawComp[rowBase + px];
          if (cid !== -1 && cidToIsland[cid] === isl) {
            const cx = Math.min(meshCols - 1, ((px * meshCols) / maskW) | 0);
            cellOccupied[cy * meshCols + cx] = 1;
          }
        }
      }

      // 1-cell margin dilation around occupied mesh cells for anti-aliased edges
      const dilated = new Uint8Array(meshCols * meshRows);
      for (let cy = 0; cy < meshRows; cy += 1) {
        for (let cx = 0; cx < meshCols; cx += 1) {
          if (!cellOccupied[cy * meshCols + cx]) continue;
          for (let dy = -1; dy <= 1; dy += 1) {
            for (let dx = -1; dx <= 1; dx += 1) {
              const nx = cx + dx;
              const ny = cy + dy;
              if (nx >= 0 && nx < meshCols && ny >= 0 && ny < meshRows) {
                dilated[ny * meshCols + nx] = 1;
              }
            }
          }
        }
      }

      const cu = islandCentroidsU[isl];
      const cv = islandCentroidsV[isl];
      const vertMap = new Int32Array((meshCols + 1) * (meshRows + 1)).fill(-1);
      const getVert = (vx: number, vy: number) => {
        const key = vy * (meshCols + 1) + vx;
        let idx = vertMap[key];
        if (idx === -1) {
          idx = vertices.length;
          vertMap[key] = idx;
          vertices.push({
            u: vx / meshCols,
            v: vy / meshRows,
            island: isl,
            islandCu: cu,
            islandCv: cv,
          });
        }
        return idx;
      };

      for (let cy = 0; cy < meshRows; cy += 1) {
        for (let cx = 0; cx < meshCols; cx += 1) {
          if (!dilated[cy * meshCols + cx]) continue;
          const i0 = getVert(cx, cy);
          const i1 = getVert(cx + 1, cy);
          const i2 = getVert(cx, cy + 1);
          const i3 = getVert(cx + 1, cy + 1);
          indices.push(i0, i2, i1, i1, i2, i3);
        }
      }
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
  leftStepV: number;
  rightStepV: number;
  leftStepTilt: number;
  rightStepTilt: number;
};

export class StageRenderer {
  private canvas: HTMLCanvasElement;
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

  private targetPointerX = 0;
  private targetPointerY = 0;
  private pointerX = 0;
  private pointerY = 0;
  private pointerVelX = 0;
  private pointerVelY = 0;

  private specialStart = -100;
  private specialDuration = 1.5;

  private switchStart = -100;
  private switchDir = 1;

  private resizeObserver: ResizeObserver | null = null;
  private cssWidth = 400;
  private cssHeight = 520;
  private dpr = 1;

  constructor(canvas: HTMLCanvasElement, reducedMotion: boolean) {
    this.canvas = canvas;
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
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, 1, 1, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, new Uint8Array([0]));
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
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return false;
    this.cssWidth = rect.width;
    this.cssHeight = rect.height;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const bw = Math.round(this.cssWidth * this.dpr);
    const bh = Math.round(this.cssHeight * this.dpr);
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
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    if (reduced) {
      this.targetPointerX = 0;
      this.targetPointerY = 0;
      this.pointerX = 0;
      this.pointerY = 0;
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

  triggerSpecial(): void {
    if (this.reducedMotion) return;
    const nowSec = (performance.now() - this.startTime) / 1000;
    const elapsed = nowSec - this.specialStart;
    if (elapsed > 0 && elapsed < this.specialDuration) {
      this.specialStart = nowSec - 0.18;
    } else {
      this.specialStart = nowSec;
    }
    if (!this.running && this.syncSize()) {
      this.renderFrame(performance.now());
    }
  }

  async setCharacter(id: CharacterId, animateArrival = true, direction = 1): Promise<void> {
    this.activeId = id;
    this.switchDir = direction >= 0 ? 1 : -1;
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

  private stepSprings(dt: number): void {
    const clampedDt = Math.min(dt, 0.05);
    const stiffness = 85;
    const damping = 16;

    const ax = (this.targetPointerX - this.pointerX) * stiffness - this.pointerVelX * damping;
    const ay = (this.targetPointerY - this.pointerY) * stiffness - this.pointerVelY * damping;
    this.pointerVelX += ax * clampedDt;
    this.pointerVelY += ay * clampedDt;
    this.pointerX += this.pointerVelX * clampedDt;
    this.pointerY += this.pointerVelY * clampedDt;
  }

  private computeSpecialEnvelope(t: number): { env: number; phase: number } {
    const elapsed = t - this.specialStart;
    if (elapsed <= 0 || elapsed >= this.specialDuration) {
      return { env: 0, phase: 0 };
    }
    const p = elapsed / this.specialDuration;
    const attack = smoothstep(0, 0.22, p);
    const release = 1 - smoothstep(0.68, 1.0, p);
    return { env: attack * release, phase: p * Math.PI * 2 };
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
      offsetX: (1 - smoothstep(0, 0.85, p)) * 0.035 * this.switchDir,
      offsetY: (1 - spring) * 0.032,
      scale: 0.92 + 0.08 * spring,
      opacity: smoothstep(0, 0.42, p),
    };
  }

  private computeBodyPose(spec: CharacterSpec, t: number, specEnv: number, specPhase: number): FrameRigPose {
    if (this.reducedMotion) {
      return {
        hipSwayU: 0,
        bounceV: 0,
        bodyTilt: 0,
        breathScale: 1,
        leftStepV: 0,
        rightStepV: 0,
        leftStepTilt: 0,
        rightStepTilt: 0,
      };
    }

    const tempoByChar: Record<CharacterId, number> = {
      avo: 2.35,
      apricot: 2.15,
      hatopus: 1.95,
      pm1: 2.65,
      routary: 2.25,
      potato: 2.83,
    };
    const w = tempoByChar[spec.id];
    const s1 = Math.sin(t * w);
    const c1 = Math.cos(t * w);
    const s2 = Math.sin(t * w * 2 - 0.35);

    let swayAmp = 0.015;
    let bounceAmp = 0.009;
    let tiltAmp = 0.026;
    let stepAmp = 0.012;

    if (spec.id === "potato") {
      swayAmp = 0.021;
      bounceAmp = 0.013;
      tiltAmp = 0.038;
      stepAmp = 0.018;
    } else if (spec.id === "hatopus") {
      swayAmp = 0.013;
      bounceAmp = 0.011;
      tiltAmp = 0.02;
      stepAmp = 0.008;
    } else if (spec.id === "avo") {
      swayAmp = 0.019;
      bounceAmp = 0.008;
      tiltAmp = 0.03;
      stepAmp = 0.011;
    }

    const boost = 1 + specEnv * 1.15;
    let hipSwayU = s1 * swayAmp * boost + this.pointerX * 0.014;
    let bounceV = s2 * bounceAmp * boost - this.pointerY * 0.006;
    let bodyTilt = (s1 * tiltAmp + c1 * 0.006) * boost + this.pointerX * 0.028;

    if (spec.id === "pm1" && specEnv > 0.001) {
      bounceV += -Math.sin(specPhase * 0.5) * 0.038 * specEnv;
      hipSwayU += Math.sin(specPhase * 2) * 0.018 * specEnv;
    }

    if (spec.id === "potato" && specEnv > 0.001) {
      bounceV -= Math.abs(Math.sin(specPhase)) * 0.022 * specEnv;
      bodyTilt += Math.sin(specPhase * 2) * 0.045 * specEnv;
    }

    const leftRaw = Math.max(0, Math.sin(t * w + 0.35));
    const rightRaw = Math.max(0, Math.sin(t * w + Math.PI + 0.35));
    const leftPulse = leftRaw * leftRaw * (3 - 2 * leftRaw);
    const rightPulse = rightRaw * rightRaw * (3 - 2 * rightRaw);

    const stepBoost = 1 + specEnv * 1.35;
    const leftStepV = -leftPulse * stepAmp * stepBoost;
    const rightStepV = -rightPulse * stepAmp * stepBoost;
    const breathScale = 1 + Math.sin(t * 1.7) * 0.0055 + specEnv * 0.012;

    return {
      hipSwayU,
      bounceV,
      bodyTilt,
      breathScale,
      leftStepV,
      rightStepV,
      leftStepTilt: -leftPulse * 0.045 * stepBoost,
      rightStepTilt: rightPulse * 0.045 * stepBoost,
    };
  }

  private deformVertex(
    vert: MeshVertex,
    spec: CharacterSpec,
    aspect: number,
    t: number,
    pose: FrameRigPose,
    specEnv: number,
    specPhase: number,
  ): [number, number] {
    let u = vert.u;
    let v = vert.v;

    if (this.reducedMotion) return [u, v];

    // 1. Independent floating companion islands (Apricot's 4 mini-bots)
    if (vert.island > 0 && spec.id === "apricot") {
      const cu = vert.islandCu;
      const cv = vert.islandCv;
      const isLeft = cu < 0.5;
      const isTop = cv < 0.5;

      if (isTop && isLeft) {
        const hoverU = Math.sin(t * 2.1 + 0.4) * 0.014 + Math.sin(specPhase * 2) * 0.026 * specEnv;
        const hoverV = Math.sin(t * 3.1) * 0.018 - specEnv * 0.024 * Math.sin(specPhase);
        const bank = Math.cos(t * 2.1 + 0.4) * 0.065 + Math.sin(specPhase * 2) * 0.14 * specEnv;
        [u, v] = rotateAspect(u, v, cu, cv, bank, aspect);
        return [u + hoverU + this.pointerX * 0.018, v + hoverV + this.pointerY * 0.014];
      }
      if (isTop && !isLeft) {
        const hoverU = Math.cos(t * 1.85 + 1.2) * 0.016 - Math.sin(specPhase * 2) * 0.028 * specEnv;
        const hoverV = Math.sin(t * 3.7 + 0.9) * 0.016 - specEnv * 0.028 * Math.cos(specPhase);
        const bank = Math.sin(t * 1.85 + 1.2) * -0.075 - Math.cos(specPhase * 2) * 0.15 * specEnv;
        [u, v] = rotateAspect(u, v, cu, cv, bank, aspect);
        return [u + hoverU + this.pointerX * 0.022, v + hoverV + this.pointerY * 0.016];
      }
      if (!isTop && isLeft) {
        const hoverU = Math.sin(t * 2.4 + 2.3) * 0.012 + Math.cos(specPhase * 2) * 0.022 * specEnv;
        const hoverV = Math.cos(t * 3.4 + 1.1) * 0.016 - Math.abs(Math.sin(specPhase)) * 0.03 * specEnv;
        const bank = Math.sin(t * 2.4 + 2.3) * 0.055 + Math.sin(specPhase * 2) * 0.12 * specEnv;
        [u, v] = rotateAspect(u, v, cu, cv, bank, aspect);
        return [u + hoverU + this.pointerX * 0.014, v + hoverV + this.pointerY * 0.01];
      }
      const hop = -Math.abs(Math.sin(t * 2.15 * 2)) * 0.012 * (1 + specEnv * 1.8);
      const rollU = Math.sin(t * 2.15) * 0.012 * (1 + specEnv * 1.4);
      const tilt = Math.cos(t * 2.15) * 0.04 * (1 + specEnv * 1.5);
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
            (Math.sin(t * 2.35 - 0.65) * 0.055 + Math.sin(specPhase * 2) * 0.13 * specEnv) * wMop;
          const sweepSlideU =
            Math.cos(t * 2.35 - 0.4) * 0.008 * (1 + specEnv * 1.8) * wMop * smoothstep(0.4, 0.92, v);
          [u, v] = rotateAspect(u, v, 0.29, 0.40, sweepAngle, aspect);
          u += sweepSlideU;
        }
        const wRightHand = capsuleWeight(u, v, 0.72, 0.42, 0.88, 0.56, 0.06, 0.13, aspect) * (1 - faceShield);
        if (wRightHand > 0.001) {
          const patAngle = (Math.sin(t * 4.7 + 0.8) * 0.06 + Math.sin(specPhase * 3) * 0.14 * specEnv) * wRightHand;
          [u, v] = rotateAspect(u, v, 0.71, 0.43, patAngle, aspect);
        }
        const wVac = smoothstep(0.60, 0.69, u) * smoothstep(0.56, 0.66, v);
        if (wVac > 0.001) {
          const purrV =
            -Math.abs(Math.sin(t * 7.05)) * 0.007 * (1 + specEnv * 2.1) * wVac * (1 - smoothstep(0.86, 0.95, v));
          const lidPop =
            ellipseWeight(u, v, 0.84, 0.66, 0.11, 0.09, 0.4) *
            (-0.012 * specEnv * Math.abs(Math.sin(specPhase * 2)));
          v += purrV + lidPop;
        }
        break;
      }

      case "apricot": {
        const faceShield = ellipseWeight(u, v, 0.52, 0.35, 0.22, 0.24, 0.28);
        const wBaton = capsuleWeight(u, v, 0.21, 0.47, 0.41, 0.08, 0.085, 0.16, aspect) * (1 - faceShield);
        if (wBaton > 0.001) {
          const beatArc =
            Math.sin(t * 2.15 - 0.45) * 0.075 +
            Math.sin(t * 4.3) * 0.028 +
            Math.sin(specPhase * 2) * 0.16 * specEnv;
          [u, v] = rotateAspect(u, v, 0.27, 0.50, beatArc * wBaton, aspect);
        }
        const wLeftHand = capsuleWeight(u, v, 0.73, 0.55, 0.94, 0.48, 0.07, 0.14, aspect) * (1 - faceShield);
        if (wLeftHand > 0.001) {
          const cueAngle = (Math.cos(t * 2.15 - 0.3) * 0.065 - Math.sin(specPhase * 2) * 0.14 * specEnv) * wLeftHand;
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

          const wavePhase = t * 2.5 - dist * 6.2 - theta * 2.0;
          const juggleWave = specEnv * Math.sin(specPhase * 2 - theta * 2.5) * 0.036;
          const tangAngle = (Math.sin(wavePhase) * 0.048 + juggleWave * 1.4) * radialAmp;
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
            (Math.sin(t * 2.65 - 0.8) * 0.065 + Math.sin(specPhase * 3) * 0.14 * specEnv) * wCtrlHigh;
          [u, v] = rotateAspect(u, v, 0.26, 0.46, cordBounce, aspect);
        }
        const wCtrlLow = clamp(smoothstep(0.70, 0.80, u) * smoothstep(0.42, 0.52, v) * (1 - consoleBody), 0, 1);
        if (wCtrlLow > 0.001) {
          const cordSwing =
            (Math.cos(t * 2.65 - 0.5) * 0.065 - Math.sin(specPhase * 3) * 0.15 * specEnv) * wCtrlLow;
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
          const ringLift = (-0.004 * (0.5 + 0.5 * Math.sin(t * 4.5)) - specEnv * 0.024) * wHandset;
          const ringBuzz = Math.sin(t * 42) * 0.028 * specEnv * wHandset;
          [u, v] = rotateAspect(u, v, 0.53, 0.17, ringBuzz, aspect);
          v += ringLift;
        }
        const wDial = ellipseWeight(u, v, 0.435, 0.525, 0.115, 0.095, 0.32);
        if (wDial > 0.001) {
          const dialSpin = (Math.sin(t * 2.25) * 0.08 + Math.sin(specPhase) * 0.65 * specEnv) * wDial;
          [u, v] = rotateAspect(u, v, 0.435, 0.525, dialSpin, aspect);
        }
        const wPlugLeft = clamp((1 - smoothstep(0.22, 0.32, u)) * (1 - smoothstep(0.50, 0.60, v)), 0, 1);
        if (wPlugLeft > 0.001) {
          const ang = (Math.sin(t * 2.25 - 0.7) * 0.07 + Math.sin(specPhase * 2) * 0.15 * specEnv) * wPlugLeft;
          [u, v] = rotateAspect(u, v, 0.28, 0.44, ang, aspect);
        }
        const wPlugRight = clamp(
          smoothstep(0.68, 0.77, u) * smoothstep(0.40, 0.50, v) * (1 - smoothstep(0.76, 0.84, v)),
          0,
          1,
        );
        if (wPlugRight > 0.001) {
          const ang = (Math.cos(t * 2.25 - 0.6) * 0.07 - Math.cos(specPhase * 2) * 0.15 * specEnv) * wPlugRight;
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
            (Math.sin(t * 2.83 - 0.4) * 0.085 + Math.sin(specPhase * 2) * 0.18 * specEnv) * wDiscoArm;
          [u, v] = rotateAspect(u, v, 0.28, 0.44, pump, aspect);
        }
        const wDrinkArm = clamp(
          smoothstep(0.66, 0.75, u) * (1 - smoothstep(0.54, 0.62, v)) * (1 - potatoCore),
          0,
          1,
        );
        if (wDrinkArm > 0.001) {
          const gyroStabilize = -pose.bodyTilt * 0.82 + Math.sin(specPhase * 2) * 0.08 * specEnv;
          const toastLift = -specEnv * 0.018 * Math.sin(specPhase * 0.5) * wDrinkArm;
          [u, v] = rotateAspect(u, v, 0.69, 0.46, gyroStabilize * wDrinkArm, aspect);
          v += toastLift;
        }
        break;
      }
    }

    // 3. Grounded Spine & Alternating Foot Kinematics (rigid similarity transform above hipV)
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

    return [u, v];
  }

  private renderFrame(nowMs: number): void {
    const dt = Math.max(0, (nowMs - this.lastTime) / 1000);
    this.lastTime = nowMs;
    const t = (nowMs - this.startTime) / 1000;

    this.stepSprings(dt);

    const asset = this.activeAsset;
    if (!asset || this.cssWidth < 4 || this.cssHeight < 4) return;

    const { spec } = asset;
    const aspect = spec.width / spec.height;
    const { env: specEnv, phase: specPhase } = this.computeSpecialEnvelope(t);
    const arrival = this.computeArrival(t);
    const pose = this.computeBodyPose(spec, t, specEnv, specPhase);

    const cw = this.cssWidth;
    const ch = this.cssHeight;
    const fitScale = Math.min((cw * 0.84) / spec.width, (ch * 0.86) / spec.height) * arrival.scale;
    const drawW = spec.width * fitScale;
    const drawH = spec.height * fitScale;
    const originX = (cw - drawW) * 0.5 + arrival.offsetX * cw;
    const originY = ch * 0.94 - drawH * spec.groundV + arrival.offsetY * ch;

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

      // 1. Contact shadow beneath boots
      const isDark = document.documentElement.classList.contains("dark");
      const shadowCenterU = 0.5 + pose.hipSwayU * 0.45;
      const shadowCenterX = originX + shadowCenterU * drawW;
      const shadowCenterY = originY + (spec.groundV + 0.006) * drawH;
      const shadowRx = drawW * (spec.id === "avo" ? 0.40 : 0.33);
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

      const baseShadowAlpha = (isDark ? 0.52 : 0.22) * arrival.opacity * clamp(1 + pose.bounceV * 8, 0.65, 1.15);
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
        const [du, dv] = this.deformVertex(vert, spec, aspect, t, pose, specEnv, specPhase);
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
      ctx.ellipse(pivotX, originY + spec.groundV * drawH + 4, drawW * 0.28, 12, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.translate(pivotX, pivotY);
      ctx.rotate(pose.bodyTilt);
      ctx.scale(pose.breathScale, pose.breathScale);
      ctx.drawImage(asset.image, -0.5 * drawW, -spec.groundV * drawH, drawW, drawH);
      ctx.restore();
    }
  }

  destroy(): void {
    this.stop();
    this.resizeObserver?.disconnect();
  }
}
