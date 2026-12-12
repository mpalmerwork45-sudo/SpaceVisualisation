import { PerspectiveCamera, Vector3 } from 'three';

export type Rect = { left: number; top: number; right: number; bottom: number };
export type Anchor = { x: number; y: number; radius: number };
export type Disc = Anchor & { depth: number };

/** Start just inside the rounded label and stop two pixels short of the limb. */
export function planetLeader({ x, y, radius }: Anchor, box: Rect) {
  const left = Math.max(box.left + 3, Math.min(box.right - 3, x));
  const top = Math.max(box.top + 3, Math.min(box.bottom - 3, y));
  const dx = x - left, dy = y - top;
  return {
    x: left - box.left, y: top - box.top,
    angle: Math.atan2(dy, dx), length: Math.max(0, Math.hypot(dx, dy) - radius - 2)
  };
}

/** Avoid identifying the frontmost body with a hidden planet's name. */
export function obscured(planet: Disc, discs: Disc[], panels: Rect[]) {
  return discs.some(body => body.depth < planet.depth &&
    Math.hypot(planet.x - body.x, planet.y - body.y) < body.radius) ||
    panels.some(panel => planet.x >= panel.left && planet.x <= panel.right &&
      planet.y >= panel.top && planet.y <= panel.bottom);
}

/** Depth in view space stays meaningful at the full range of the catalogue.
 * With a near plane at 1e-11 ly, projected z rounds to 1 for distant stars. */
export function projectAnchor(camera: PerspectiveCamera, position: Vector3, width: number, height: number, size = 0) {
  const point = position.clone().applyMatrix4(camera.matrixWorldInverse);
  const depth = -point.z;
  if (depth <= camera.near || depth >= camera.far) return null;
  point.applyMatrix4(camera.projectionMatrix);
  if (Math.abs(point.x) > 1 || Math.abs(point.y) > 1) return null;
  const radius = size * height * camera.projectionMatrix.elements[5] / (2 * depth);
  return { x: (1 + point.x) * width / 2, y: (1 - point.y) * height / 2, radius, depth };
}

/** Fit the measured button alongside its marker. Prefer omission to moving a
 * name so far away that it could be assigned to the wrong object. */
export function placeLabel(anchor: Anchor, width: number, height: number, bounds: Rect, occupied: Rect[]) {
  const { x, y, radius } = anchor;
  const gap = radius + 9;
  const sides = [x + gap, x - gap - width];
  const candidates = [
    ...sides.map(left => [left, y - height / 2]),
    [x - width / 2, y - height - gap],
    [x - width / 2, y + gap],
    ...sides.flatMap(left => [[left, y - height - 7], [left, y + 7]]),
    ...sides.flatMap(left => [[left, y - height - 28], [left, y + 28]])
  ];
  for (const [left, top] of candidates) {
    const right = left + width, bottom = top + height;
    if (left < bounds.left || right > bounds.right || top < bounds.top || bottom > bounds.bottom) continue;
    if (occupied.some(rect => left < rect.right + 4 && right + 4 > rect.left &&
      top < rect.bottom + 4 && bottom + 4 > rect.top)) continue;
    return { left, top, right, bottom };
  }
  return null;
}
