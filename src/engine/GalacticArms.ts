import * as THREE from 'three';

// Reid et al. (2019), Table 2 and equation 1, doi:10.3847/1538-4357/ab4a11.
// Observed Galactocentric azimuth limits, kink azimuth, kink radius in kpc,
// pitches on either side in degrees, and Gaussian 1-sigma width in kpc.
const segments = [
  [15, 18, 15, 3.52, -4.2, -4.2, 0.18],  // Near 3-kpc arm
  [5, 54, 18, 4.46, -1.0, 19.5, 0.14],   // Norma
  [0, 104, 23, 4.91, 14.1, 12.1, 0.23],  // Scutum-Centaurus
  [2, 97, 24, 6.04, 17.1, 1.0, 0.27],    // Sagittarius-Carina
  [-8, 34, 9, 8.26, 11.4, 11.4, 0.31],   // Local
  [-23, 115, 40, 8.87, 10.3, 8.7, 0.35], // Perseus
  [-16, 71, 18, 12.24, 3.0, 9.4, 0.65]   // Outer
].map(([start, end, kink, radius, pitchBefore, pitchAfter, width]) => ({
  start, end, kink, radius, width,
  slopeBefore: Math.tan(THREE.MathUtils.degToRad(pitchBefore)),
  slopeAfter: Math.tan(THREE.MathUtils.degToRad(pitchAfter))
}));

/** In the published 8.15 kpc frame, +x points to Sol and +y to l=90°. */
export function armDensity(x: number, y: number) {
  const radius = Math.hypot(x, y);
  if (radius < 1.5 || radius > 19) return 0;
  const angle = Math.atan2(y, x);
  const beta = THREE.MathUtils.radToDeg(angle);
  let ridge = 0, covered = 0;
  for (const arm of segments) {
    const outside = Math.max(arm.start - beta, 0, beta - arm.end);
    // Continue the fit for at most a few tens of degrees beyond its tracers.
    const weight = 1 - THREE.MathUtils.smoothstep(outside, 0, 28);
    if (!weight) continue;
    const slope = beta < arm.kink ? arm.slopeBefore : arm.slopeAfter;
    const axis = arm.radius * Math.exp(-THREE.MathUtils.degToRad(beta - arm.kink) * slope);
    const sigma = Math.max(0.10, arm.width + 0.042 * (axis - arm.radius));
    const perpendicular = (radius - axis) / Math.sqrt(1 + slope * slope);
    ridge = Math.max(ridge, weight * Math.exp(-0.5 * (perpendicular / sigma) ** 2));
    covered = Math.max(covered, weight * (1 - THREE.MathUtils.smoothstep(Math.abs(radius - axis), 0.7, 1.7)));
  }

  // Low-contrast continuation for areas without maser distances, principally
  // on the far side. It winds in the same sense as the fitted segments.
  // Only the unconstrained continuation meanders. Evaluate the perturbations
  // in Cartesian coordinates so there is no branch cut at +/-180 degrees.
  const drift = field(x * 0.19 + 81, y * 0.19 - 39) - 0.5;
  const bend = field(0.55 * x, 0.55 * y + 80) - 0.5;
  const phase = angle + Math.log(radius / 9.8) / Math.tan(12 * Math.PI / 180)
    + 0.68 * drift + 0.074 * bend + 0.18 * y / radius;
  const strength = 0.18 + 0.30 * field(x * 0.31 - 13, y * 0.31 - 19);
  const prior = strength * (0.5 + 0.5 * Math.cos(4 * phase)) ** 4;
  return Math.max(ridge, (1 - covered) * prior)
    * THREE.MathUtils.smoothstep(radius, 1.5, 3) * (1 - THREE.MathUtils.smoothstep(radius, 16, 19));
}

const size = 768;
let cached: { solarRadius: number; pixels: Uint8Array<ArrayBuffer> } | undefined;

function lattice(x: number, y: number) {
  let bits = Math.imul(x, 1597334677) ^ Math.imul(y, 3812015801);
  bits = Math.imul(bits ^ bits >>> 16, 2246822507);
  return ((bits ^ bits >>> 13) >>> 0) / 4294967296;
}

function field(x: number, y: number) {
  const i = Math.floor(x), j = Math.floor(y);
  const u = THREE.MathUtils.smoothstep(x - i, 0, 1), v = THREE.MathUtils.smoothstep(y - j, 0, 1);
  return THREE.MathUtils.lerp(
    THREE.MathUtils.lerp(lattice(i, j), lattice(i + 1, j), u),
    THREE.MathUtils.lerp(lattice(i, j + 1), lattice(i + 1, j + 1), u), v);
}

// Fit membership occupies red. Sample its continuous profile a little to
// either side to place the modelled dust ridges and spurs beside each arm.
function sampleRidge(pixels: Uint8Array, x: number, y: number) {
  x = THREE.MathUtils.clamp(x, 0, size - 1.001);
  y = THREE.MathUtils.clamp(y, 0, size - 1.001);
  const i = Math.floor(x), j = Math.floor(y), start = 4 * (j * size + i);
  return THREE.MathUtils.lerp(
    THREE.MathUtils.lerp(pixels[start], pixels[start + 4], x - i),
    THREE.MathUtils.lerp(pixels[start + 4 * size], pixels[start + 4 * size + 4], x - i), y - j) / 255;
}

function bakeDiscStructure(pixels: Uint8Array, pixelKpc: number) {
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = (i + 0.5 - size / 2) * pixelKpc, y = (j + 0.5 - size / 2) * pixelKpc;
      const r = Math.hypot(x, y);
      if (r < 1.5 || r > 19) continue;
      const index = 4 * (j * size + i);
      const broad = field(x * 0.39 + 12, y * 0.39 - 3);
      // Unwind a trailing spiral before sampling noise. Cloud filaments are
      // stretched along the local shear, including across the azimuth seam.
      const shear = 3.9 * Math.log(r / 8.15), c = Math.cos(shear), s = Math.sin(shear);
      const u = c * x - s * y, v = s * x + c * y;
      const waviness = field(u * 0.57 - 14, v * 0.57 + 6);
      const nx = x / (r * pixelKpc), ny = y / (r * pixelKpc);
      const offsetRidge = (offset: number) => sampleRidge(pixels, i + nx * offset, j + ny * offset);
      const streams = field(u * 1.05 + broad * 2, v * 1.05 - 6);
      const wisps = field(3.84 * u + 2 * streams, 3.84 * v - 22);
      const ridge = offsetRidge(0.25 * (waviness - 0.5) + 0.13 * (streams - 0.5));
      const spur = offsetRidge(1.55 * (broad - 0.32)) * THREE.MathUtils.smoothstep(waviness, 0.33, 0.81);
      const associations = field(x * 1.34 + waviness, y * 1.34 - 19);
      const clusters = field(x * 4.2 + 91, y * 4.2 + 11);
      const knots = field(x * 10.53 + streams, y * 10.53 + 6.5);
      const complexes = THREE.MathUtils.smoothstep(
        0.46 * associations + 0.24 * clusters + 0.16 * wisps + 0.14 * knots, 0.30, 0.75);
      const young = Math.min(1, Math.max(ridge, 0.78 * spur) ** 0.66 *
        (0.12 + complexes * (0.37 + 0.76 * streams + 0.51 * knots)));
      // Dust tends to the inner arm edge; its secondary lane intermittently
      // peels off into the inter-arm region instead of outlining every arm.
      const lane = offsetRidge(0.31 + 0.29 * (waviness - 0.5));
      const fork = offsetRidge(0.26 + 1.4 * (broad - 0.28)) * (0.25 + 0.65 * waviness);
      const fibre = field(u * 1.62 + 3 * broad, v * 1.62 + 17);
      const dust = Math.min(1, Math.max(lane, fork) * (0.10 + 0.91 * fibre + 0.47 * wisps));
      const hii = young * THREE.MathUtils.smoothstep(
        0.32 * associations + 0.38 * clusters + 0.30 * knots, 0.64, 0.82);
      pixels[index + 1] = Math.round(255 * young);
      pixels[index + 2] = Math.round(255 * dust);
      pixels[index + 3] = Math.round(255 * hii);
    }
  }
}

function armPixels(solarRadius: number) {
  if (cached?.solarRadius !== solarRadius) {
    const pixels = new Uint8Array(4 * size * size);
    const pixelKpc = (40 / size) * (8.15 / solarRadius);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        pixels[4 * (y * size + x)] = Math.round(255 * armDensity(
          (x + 0.5 - size / 2) * pixelKpc, (y + 0.5 - size / 2) * pixelKpc));
      }
    }
    bakeDiscStructure(pixels, pixelKpc);
    cached = { solarRadius, pixels };
  }
  return cached.pixels;
}

/** Distribute synthetic young stars using the same associations as the
 * emissive gas, so a change of viewpoint produces consistent parallax. */
export function sampleArmStar(solarRadius: number, random: () => number, out: THREE.Vector2) {
  const pixels = armPixels(solarRadius);
  // Sample the disc by area, with a small inter-arm population. The image
  // centre is the Galactic centre. The atlas spans 40 kpc.
  for (let attempt = 0; attempt < 256; attempt++) {
    const x = random(), y = random();
    const dx = (x-0.5) * 40, dy = (y-0.5) * 40;
    const r2 = dx*dx + dy*dy;
    if (r2 < 4 || r2 > 17**2 || (solarRadius-dx)**2 + dy*dy < 0.125**2) continue;
    const young = pixels[4 * (Math.floor(y * size) * size + Math.floor(x * size)) + 1] / 255;
    if (random() < (0.015 + young) * (1 - THREE.MathUtils.smoothstep(Math.sqrt(r2), 12, 17))) {
      return out.set(dx, dy);
    }
  }
  // Bounded fallback for low acceptance rates.
  const angle = 2 * Math.PI * random(), radius = 3 + 4 * random();
  return out.set(Math.cos(angle) * radius, Math.sin(angle) * radius);
}

/** Bake once on the CPU. Each ray step then needs just one filtered texture read. */
export function createGalacticArmTexture(solarRadius: number) {
  const texture = new THREE.DataTexture(armPixels(solarRadius), size, size, THREE.RGBAFormat);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
