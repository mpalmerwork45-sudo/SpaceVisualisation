import { PerspectiveCamera, Vector3 } from 'three';

export type Rect = { left: number; top: number; right: number; bottom: number };
export type Anchor = { x: number; y: number; radius: number };

/** Depth in view space stays meaningful at the full range of the catalogue.
 * With a near plane at 1e-11 ly, projected z rounds to 1 for distant stars. */
export function projectAnchor(camera: PerspectiveCamera, position: Vector3, width: number, height: number, size = 0) {
  const point = position.clone().applyMatrix4(camera.matrixWorldInverse);
  const depth = -point.z;
  if (depth <= camera.near || depth >= camera.far) return null;
  point.applyMatrix4(camera.projectionMatrix);
  if (Math.abs(point.x) > 1 || Math.abs(point.y) > 1) return null;
  const radius = size * height * camera.projectionMatrix.elements[5] / (2 * depth);
  return { x: (1 + point.x) * width / 2, y: (1 - point.y) * height / 2, radius };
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
