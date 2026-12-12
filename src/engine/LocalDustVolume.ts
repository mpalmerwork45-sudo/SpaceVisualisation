import * as THREE from 'three';
import {
  DUST_GRID, DUST_INNER_END, DUST_LOG_RANGE, DUST_OUTER_START, DUST_PLANE, DUST_STRUCTURE, DustLayer, structureSize
} from './LocalDustGrid';

export function localDustUniforms() {
  return {
    uLocalDust: { value: null as THREE.DataArrayTexture | null }, uSurveyReady: { value: false },
    uLocalDustPlane: { value: null as THREE.DataArrayTexture | null }, uPlaneReady: { value: false },
    uDustStructure: { value: null as THREE.DataTexture | null }, uStructureReady: { value: false }
  };
}

/** The diffuse sky and finite-distance stars share both resolved extinction volumes. */
export class LocalDustVolume {
  public readonly uniforms = localDustUniforms();
  private pending?: Promise<boolean>;
  private useDetail = true;
  private abort = new AbortController();

  constructor(private maxTextureSize = 4096) {}

  public get loading() { return this.pending !== undefined; }

  public get detailEnabled() { return this.useDetail; }
  public set detailEnabled(value: boolean) {
    this.useDetail = value;
    this.uniforms.uStructureReady.value = value && !!this.uniforms.uDustStructure.value;
  }

  public load(): Promise<boolean> {
    if (this.abort.signal.aborted) return Promise.resolve(false);
    if (this.uniforms.uPlaneReady.value && this.uniforms.uDustStructure.value) return Promise.resolve(true);
    return this.pending ??= this.loadSurveys().finally(() => { this.pending = undefined; });
  }

  private async loadSurveys() {
    try {
      if (!this.uniforms.uSurveyReady.value) {
        await this.loadTexture('allSky');
      }
      // Either refinement can work with the all-sky atlas on its own.
      // Wait for both, including on failure, so retries never duplicate a download.
      const results = await Promise.allSettled([
        this.uniforms.uPlaneReady.value || this.loadTexture('plane'),
        this.uniforms.uDustStructure.value || this.loadTexture('structure')
      ]);
      for (const result of results) if (result.status === 'rejected') throw result.reason;
    } catch (error) {
      if (!this.abort.signal.aborted) console.warn('Could not load a Galactic dust survey.', error);
    }
    return this.uniforms.uSurveyReady.value;
  }

  private async loadTexture(layer: DustLayer) {
    const file = {
      allSky: 'local-dust-edenhofer.bin',
      plane: 'local-dust-plane.bin',
      structure: 'planck-structure.bin'
    }[layer];
    const url = import.meta.env.BASE_URL + 'data/' + file;
    const signal = this.abort.signal;
    signal.throwIfAborted();
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`Dust data request failed (${response.status})`);
    const packed = await response.arrayBuffer();
    signal.throwIfAborted();
    const worker = new Worker(new URL('./localDust.worker.ts', import.meta.url), { type: 'module' });
    let rejectAborted: () => void = () => {};
    try {
      const grid = await new Promise<ArrayBuffer>((resolve, reject) => {
        rejectAborted = () => reject(new Error('Dust map load cancelled'));
        signal.addEventListener('abort', rejectAborted, { once: true });
        worker.onmessage = ({ data }: MessageEvent<ArrayBuffer | string>) => {
          if (typeof data === 'string') reject(new Error(data));
          else resolve(data);
        };
        worker.onerror = event => reject(new Error(event.message));
        worker.postMessage({ packed, layer, maxTextureSize: this.maxTextureSize }, [packed]);
      });
      signal.throwIfAborted();
      if (layer === 'structure') {
        const { width, height } = structureSize(this.maxTextureSize);
        const texture = new THREE.DataTexture(new Uint8Array(grid), width, height, THREE.RedFormat);
        texture.name = 'Planck GNILC relative dust structure';
        texture.wrapS = THREE.RepeatWrapping;
        texture.magFilter = THREE.LinearFilter;
        texture.minFilter = THREE.LinearMipmapLinearFilter;
        texture.generateMipmaps = true;
        texture.needsUpdate = true;
        this.uniforms.uDustStructure.value = texture;
        this.uniforms.uStructureReady.value = this.useDetail;
        return;
      }
      const plane = layer === 'plane';
      // 2D array layers work on WebGL 2 devices with a 256-texel 3D limit.
      const { longitude, latitude } = plane ? DUST_PLANE : DUST_GRID;
      const texture = new THREE.DataArrayTexture(new Uint16Array(grid), longitude, latitude, DUST_GRID.radius);
      texture.name = plane ? 'Edenhofer Galactic plane' : 'Edenhofer all sky';
      texture.format = THREE.RGFormat;
      texture.type = THREE.HalfFloatType;
      texture.wrapS = THREE.RepeatWrapping;
      texture.minFilter = texture.magFilter = THREE.LinearFilter;
      texture.needsUpdate = true;
      const { uLocalDustPlane, uPlaneReady, uLocalDust, uSurveyReady } = this.uniforms;
      if (plane) {
        uLocalDustPlane.value = texture;
        uPlaneReady.value = true;
      } else {
        uLocalDust.value = texture;
        uSurveyReady.value = true;
      }
    } finally {
      signal.removeEventListener('abort', rejectAborted);
      worker.terminate();
    }
  }

  public dispose() {
    this.abort.abort();
    this.uniforms.uLocalDust.value?.dispose();
    this.uniforms.uLocalDust.value = null;
    this.uniforms.uSurveyReady.value = false;
    this.uniforms.uLocalDustPlane.value?.dispose();
    this.uniforms.uLocalDustPlane.value = null;
    this.uniforms.uPlaneReady.value = false;
    this.uniforms.uDustStructure.value?.dispose();
    this.uniforms.uDustStructure.value = null;
    this.uniforms.uStructureReady.value = false;
  }
}

/** Physical origin and all integration distances are heliocentric Galactic kpc. */
export const LOCAL_DUST_GLSL = /* glsl */ `
  uniform highp sampler2DArray uLocalDust;
  uniform bool uSurveyReady;
  uniform highp sampler2DArray uLocalDustPlane;
  uniform bool uPlaneReady;
  uniform highp sampler2D uDustStructure;
  uniform bool uStructureReady;
  const float dustNear = ${DUST_GRID.nearKpc};
  const float dustFar = ${DUST_GRID.farKpc};
  const float dustInnerEnd = ${DUST_INNER_END};
  const float dustOuterStart = ${DUST_OUTER_START};
  const float dustLogRange = ${DUST_LOG_RANGE};
  const float dustBins = ${DUST_GRID.radius.toFixed(1)};

  vec2 dustUV(vec3 p) {
    float latitude = asin(clamp(p.y / max(length(p), 1e-12), -1.0, 1.0));
    float longitude = dot(p.xz,p.xz) > 0.0 ? atan(-p.z,p.x) : 0.0;
    return vec2(longitude / 6.28318530718, latitude / 3.14159265359 + 0.5);
  }
  // Magnified bilinear cells have visible creases along their boundaries.
  // Catmull-Rom passes through each log-opacity sample with a continuous
  // slope. Combine the two positive inner weights into one hardware lookup
  // per axis, giving nine reads for a 4x4 footprint. The texture wraps at l=0.
  float structureRow(vec3 x, float y, vec3 weights) {
    return dot(weights, vec3(
      textureLod(uDustStructure, vec2(x.x, y), 0.0).r,
      textureLod(uDustStructure, vec2(x.y, y), 0.0).r,
      textureLod(uDustStructure, vec2(x.z, y), 0.0).r
    ));
  }
  float magnifiedStructure(vec2 uv, vec2 size) {
    vec2 pixel = uv * size - 0.5;
    vec2 t = fract(pixel);
    vec2 w0 = -0.5 * t * (1.0-t) * (1.0-t);
    vec2 w3 = -0.5 * t * t * (1.0-t);
    vec2 inner = 1.0 - w0 - w3;
    vec2 w2 = t * (0.5 + t * (2.0 - 1.5*t));
    vec2 centre = floor(pixel) + 0.5;
    vec2 a = (centre - 1.0) / size;
    vec2 b = (centre + w2/inner) / size;
    vec2 c = (centre + 2.0) / size;
    vec3 x = vec3(a.x, b.x, c.x), wx = vec3(w0.x, inner.x, w3.x);
    float value = w0.y * structureRow(x, a.y, wx)
                + inner.y * structureRow(x, b.y, wx)
                + w3.y * structureRow(x, c.y, wx);
    return clamp(value, 0.0, 1.0);
  }

  // Relative angular contrast in the full column, with no distance
  // information. Sample it at the heliocentric coordinates of the dust,
  // never at the observer's screen coordinates. Fade at the survey cut.
  float dustStructure(vec2 uv, float angularWidth) {
    float v = (uv.y - 0.5) * ${DUST_STRUCTURE.longitude / (2 * DUST_STRUCTURE.latitude)};
    if (!uStructureReady || abs(v) >= 0.5) return 1.0;
    vec2 size = vec2(textureSize(uDustStructure, 0));
    vec2 coords = vec2(uv.x, v + 0.5);
    float footprint = angularWidth * size.x / 6.28318530718;
    float code = textureLod(uDustStructure, coords, log2(max(1.0,footprint))).r;
    if (footprint < 1.0) {
      code = mix(magnifiedStructure(coords, size), code, smoothstep(0.25, 1.0, footprint));
    }
    float factor = exp2((code * 255.0 - 128.0) / 80.0);
    return mix(factor, 1.0, smoothstep(0.40, 0.5, abs(v)));
  }
  // Interpolate both differential density and the cumulative column with the
  // same angular weight, so finite source distances stay continuous at seams.
  vec2 surveySamples(vec2 uv, float bin) {
    float latitude = (uv.y - 0.5)*180.0;
    const float edge = ${DUST_PLANE.halfSpanDeg.toFixed(1)};
    if (uPlaneReady && abs(latitude) < edge) {
      vec2 plane = textureLod(uLocalDustPlane, vec3(uv.x, latitude/(2.0*edge) + 0.5, bin), 0.0).rg;
      if (abs(latitude) <= edge - 3.0) return plane;
      return mix(plane, textureLod(uLocalDust,vec3(uv,bin),0.0).rg, smoothstep(edge-3.0,edge,abs(latitude)));
    }
    return textureLod(uLocalDust,vec3(uv,bin),0.0).rg;
  }
  float dustRampIntegral(float r, float lo, float hi) {
    float t = clamp((r-lo)/(hi-lo), 0.0, 1.0);
    return (hi-lo)*t*t*t*(1.0-0.5*t) + max(0.0,r-hi);
  }
  float coveredDistance(float r) {
    r = clamp(r,dustNear,dustFar);
    return dustRampIntegral(r,dustNear,dustInnerEnd)-dustRampIntegral(r,dustOuterStart,dustFar);
  }
  // Finite extinction to a star or a diffuse segment end as seen from Sol.
  float solarDustColumn(vec2 uv, float r) {
    if (r <= dustNear) return 0.0;
    r = min(r,dustFar);
    float bin = min(floor(log(r/dustNear)/dustLogRange*dustBins),dustBins-1.0);
    float farEdge = dustNear*exp((bin+1.0)/dustBins*dustLogRange);
    vec2 densities = surveySamples(uv,bin);
    return max(0.0,densities.g - densities.r*(coveredDistance(farEdge)-coveredDistance(r)));
  }

  // A ray can enter and leave the survey even when the observer is outside it.
  // Closest approach and impact parameter are reused by each diffuse segment.
  vec4 surveyChord(vec3 origin, vec3 ray, float end) {
    float mid = -dot(origin,ray);
    float impact = length(cross(origin,ray));
    float halfChord = sqrt(max(0.0,dustFar*dustFar-impact*impact));
    return vec4(max(0.0,mid-halfChord),min(end,mid+halfChord),mid,impact);
  }

  vec2 dustShellSegment(vec3 closest, vec3 ray, float impact, float lo, float hi, float layer) {
    if (hi <= lo) return vec2(0.0);
    // A nearly tangential ray can sweep many angular texels inside one radial layer.
    float angle = impact > 0.000001 ? atan((hi-lo)*impact,impact*impact+lo*hi) : 0.0;
    float samplesPerRadian = 40.0;
    if (uPlaneReady && angle > 0.004) {
      vec3 midDir = normalize(closest + ray * (0.5*(lo+hi)));
      if (abs(midDir.y) < sin(radians(${DUST_PLANE.halfSpanDeg.toFixed(1)})) + angle) samplesPerRadian = 250.0;
    }
    int count = int(clamp(ceil(angle*samplesPerRadian),1.0,80.0));
    float ds = (hi-lo)/float(count);
    vec2 measured = vec2(0.0);
    for (int j=0; j<80; j++) {
      if (j>=count) break;
      vec3 p = closest + ray*(lo+(float(j)+0.5)*ds);
      float r = length(p);
      float weight = smoothstep(dustNear,dustInnerEnd,r)*(1.0-smoothstep(dustOuterStart,dustFar,r));
      vec2 uv = dustUV(p);
      float density = surveySamples(uv,layer).r * dustStructure(uv, angle/float(count));
      measured += weight*ds*vec2(density,1.0);
    }
    return measured;
  }

  // Result is (measured optical depth, length covered by measurements).
  // Intersect the actual radial bin boundaries, so narrow, dense clouds retain
  // their measured column as the observer moves sideways or passes through.
  vec2 offSunDust(vec3 origin, vec3 ray, vec4 chord, float lo, float hi) {
    lo = max(lo,chord.x) - chord.z;
    hi = min(hi,chord.y) - chord.z;
    if (hi <= lo) return vec2(0.0);
    float impact = chord.w;
    float nearest = length(vec2(impact,clamp(0.0,lo,hi)));
    float farthest = length(vec2(impact,max(abs(lo),abs(hi))));
    if (farthest <= dustNear || nearest >= dustFar) return vec2(0.0);
    int lower = int(clamp(floor(log(max(nearest,dustNear)/dustNear)*dustBins/dustLogRange),0.0,dustBins-1.0));
    int upper = int(clamp(floor(log(farthest/dustNear)*dustBins/dustLogRange),0.0,dustBins-1.0));
    float edge = dustNear*exp(float(lower)*dustLogRange/dustBins);
    float inner = sqrt(max(0.0,edge*edge-impact*impact));
    vec3 closest = origin + ray*chord.z;
    vec2 measured = vec2(0.0);
    for (int i=0; i<${DUST_GRID.radius}; i++) {
      int layer = lower+i;
      if (layer>upper) break;
      edge *= ${Math.exp(DUST_LOG_RANGE / DUST_GRID.radius)};
      float outer = sqrt(max(0.0,edge*edge-impact*impact));
      if (lo < -inner) measured += dustShellSegment(closest,ray,impact,max(lo,-outer),min(hi,-inner),float(layer));
      if (hi > inner) measured += dustShellSegment(closest,ray,impact,max(lo,inner),min(hi,outer),float(layer));
      inner = outer;
    }
    return measured;
  }
`;
