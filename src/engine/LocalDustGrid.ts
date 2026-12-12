import { DataUtils } from 'three';

// Heliocentric Galactic longitude, latitude and logarithmic radius.
export const DUST_GRID = {
  longitude: 256, latitude: 128, radius: 64,
  nearKpc: 0.069, farKpc: 1.25
} as const;
// Both atlases wrap fully around Sol, with the same 64 radial boundaries.
export const DUST_PLANE = { longitude: 1536, latitude: 128, halfSpanDeg: 15 } as const;
export const DUST_STRUCTURE = { longitude: 8192, latitude: 1536 } as const;
export type DustLayer = 'allSky' | 'plane' | 'structure';
export const DUST_LOG_RANGE = Math.log(DUST_GRID.farKpc / DUST_GRID.nearKpc);
const taperWidthBins = 2;
export const DUST_INNER_END = DUST_GRID.nearKpc * Math.exp(taperWidthBins * DUST_LOG_RANGE / DUST_GRID.radius);
export const DUST_OUTER_START = DUST_GRID.farKpc * Math.exp(-taperWidthBins * DUST_LOG_RANGE / DUST_GRID.radius);

function rampIntegral(radius: number, lo: number, hi: number) {
  const t = Math.max(0, Math.min(1, (radius - lo) / (hi - lo)));
  return (hi - lo) * t ** 3 * (1 - 0.5 * t) + Math.max(0, radius - hi);
}

export function coveredRadialDistance(r: number) {
  return rampIntegral(r, DUST_GRID.nearKpc, DUST_INNER_END) - rampIntegral(r, DUST_OUTER_START, DUST_GRID.farKpc);
}

const decoded = Float64Array.from({ length: 256 }, (_, i) => 0.125 * (2 ** (12 * i / 255) - 1));

/** Both refinements use gzip-compressed byte differences against the
 * preceding latitude, with an independent first row per shell. */
async function unpackRows(packed: ArrayBuffer, width: number, height: number, depth: number) {
  const decoded = new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'));
  const rows = new Uint8Array(await new Response(decoded).arrayBuffer());
  const area = width * height;
  if (rows.length !== area * depth) throw new Error('Unexpected dust data length');
  for (let start = 0; start < rows.length; start += area) {
    for (let i = start + width; i < start + area; i++) rows[i] += rows[i - width];
  }
  return rows;
}

export function unpackPlane(packed: ArrayBuffer) {
  return unpackRows(packed, DUST_PLANE.longitude, DUST_PLANE.latitude, DUST_GRID.radius);
}

// WebGL 2 guarantees 2048. Keep the angular coverage on smaller devices.
export function structureSize(maxTextureSize: number) {
  let width: number = DUST_STRUCTURE.longitude;
  while (width > Math.max(maxTextureSize, 2048)) width /= 2;
  return { width, height: DUST_STRUCTURE.latitude * width / DUST_STRUCTURE.longitude };
}

export async function unpackStructure(packed: ArrayBuffer, maxTextureSize: number) {
  const { width } = structureSize(maxTextureSize);
  let w: number = DUST_STRUCTURE.longitude, h: number = DUST_STRUCTURE.latitude;
  const pixels = await unpackRows(packed, w, h, 1);
  // Average adjacent log factors in place. A neutral block stays neutral.
  while (w > width) {
    let out = 0;
    for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
      const i = y * w + x;
      pixels[out++] = Math.round((pixels[i] + pixels[i+1] + pixels[i+w] + pixels[i+w+1]) / 4);
    }
    w /= 2;
    h /= 2;
  }
  return w === DUST_STRUCTURE.longitude ? pixels : pixels.slice(0, w * h);
}

/** RG16F stores the measured density per kpc and cumulative optical depth at
 * each radial bin's far edge. This preserves every cell without inventing
 * sub-cell density patterns, and lets the GPU integrate from Sol in one read. */
export function prepareLocalDust(source: Uint8Array, plane = false) {
  const { longitude, latitude } = plane ? DUST_PLANE : DUST_GRID;
  const area = longitude * latitude;
  if (source.length !== area * DUST_GRID.radius) throw new Error('Unexpected local dust data length');
  const output = new Uint16Array(2 * source.length);
  const column = new Float64Array(area);
  let previous = 0;
  for (let shell = 0; shell < DUST_GRID.radius; shell++) {
    const covered = coveredRadialDistance(DUST_GRID.nearKpc * Math.exp((shell + 1) * DUST_LOG_RANGE / DUST_GRID.radius));
    const length = covered - previous;
    const offset = shell * area;
    for (let i = 0; i < area; i++) {
      const density = decoded[source[offset + i]];
      column[i] += density * length;
      output[2 * (offset + i)] = DataUtils.toHalfFloat(density);
      output[2 * (offset + i) + 1] = DataUtils.toHalfFloat(column[i]);
    }
    previous = covered;
  }
  return output;
}
