import { PerspectiveCamera, Vector3 } from 'three';
import { CelestialAlignment, frameRotation } from '../utils/coordinates';

export type GuidePlane = 'galactic' | 'ecliptic';

/** A great circle projects to a straight line on a perspective image.
 * Intersect the ray equation with the actual viewport, including roll and
 * narrow fields. The plane is parallel to the reference and passes through
 * the observer, so travelling never moves the horizon. */
export function projectHorizon(camera: PerspectiveCamera, frame: CelestialAlignment,
  plane: GuidePlane, width: number, height: number) {
  if (width < 1 || height < 1) return null;
  const normal = new Vector3(0, 1, 0).applyQuaternion(frameRotation(plane, frame))
    .applyQuaternion(camera.quaternion.clone().invert());
  const projection = camera.projectionMatrix.elements;
  // Screen coordinates have y down. A ray in camera space has z = -1.
  const a = normal.x / projection[0], b = -normal.y / projection[5];
  const c = normal.z;
  if (Math.abs(c) >= Math.abs(a) + Math.abs(b)) return null;
  const clipped = (v: number) => Math.max(-1, Math.min(1, v));
  const at = (u: number, v: number) => ({ x: (1 + u) * width / 2, y: (1 + v) * height / 2 });
  if (Math.abs(a) > Math.abs(b)) {
    const x = (y: number) => (c - b * y) / a;
    const y = (v: number) => Math.abs(x(v)) <= 1 ? v : clipped((c - a * Math.sign(x(v))) / b);
    return [at(clipped(x(-1)), y(-1)), at(clipped(x(1)), y(1))] as const;
  }
  const y = (x: number) => (c - a * x) / b;
  const x = (u: number) => Math.abs(y(u)) <= 1 ? u : clipped((c - b * Math.sign(y(u))) / a);
  return [at(x(-1), clipped(y(-1))), at(x(1), clipped(y(1)))] as const;
}
