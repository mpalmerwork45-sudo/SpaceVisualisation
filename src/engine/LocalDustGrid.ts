import { DataUtils } from 'three';

// Heliocentric Galactic longitude, latitude and logarithmic radius.
export const DUST_GRID = {
  longitude: 256, latitude: 128, radius: 64,
  nearKpc: 0.069, farKpc: 1.25
} as const;
// Both atlases wrap fully around Sol, with the same 64 radial boundaries.
export const DUST_PLANE = { longitude: 1536, latitude: 128, halfSpanDeg: 15 } as const;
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

/** The plane asset is gzip compressed. Each row encodes byte differences
 * against the preceding latitude, with an independent first row per shell. */
export async function unpackPlane(packed: ArrayBuffer) {
  const decoded = new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'));
  const rows = new Uint8Array(await new Response(decoded).arrayBuffer());
  const { longitude: width, latitude: height } = DUST_PLANE;
  const area = width * height;
  if (rows.length !== area * DUST_GRID.radius) throw new Error('Unexpected dust plane data length');
  for (let start = 0; start < rows.length; start += area) {
    for (let i = start + width; i < start + area; i++) rows[i] += rows[i - width];
  }
  return rows;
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
