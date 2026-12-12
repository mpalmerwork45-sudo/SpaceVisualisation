import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { placeLabel, projectAnchor } from './labelLayout';

describe('celestial label layout', () => {
  it('keeps distant stars in the frustum while rejecting hidden or clipped anchors', () => {
    const camera = new PerspectiveCamera(55, 1, 1e-11, 1e8);
    const project = (x: number, z: number) => projectAnchor(camera, new Vector3(x, 0, z), 900, 900);
    expect(project(0, -1e7)).toEqual({ x: 450, y: 450, radius: 0 });
    expect(project(0, 1e7)).toBeNull();
    expect(project(0, -2e8)).toBeNull();
    expect(project(0, -1e-13)).toBeNull();
    expect(project(100, -1)).toBeNull();
  });

  it('reserves the apparent disc, actual label dimensions and neighbouring panels', () => {
    const anchor = { x: 180, y: 120, radius: 24 };
    const bounds = { left: 8, right: 340, top: 40, bottom: 200 };
    const first = placeLabel(anchor, 120, 40, bounds, [])!;
    expect(first.left).toBeGreaterThan(anchor.x + anchor.radius);
    const second = placeLabel(anchor, 120, 40, bounds, [first])!;
    expect(second.right).toBeLessThan(anchor.x - anchor.radius);
    const third = placeLabel(anchor, 190, 40, bounds, [first, second])!;
    expect(third.bottom).toBeLessThan(anchor.y - anchor.radius);
    expect(placeLabel(anchor, 200, 100, bounds, [first, second, third])).toBeNull();
  });
});
