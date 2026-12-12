import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { obscured, placeLabel, planetLeader, projectAnchor } from './labelLayout';

describe('celestial label layout', () => {
  it('keeps distant stars in the frustum while rejecting hidden or clipped anchors', () => {
    const camera = new PerspectiveCamera(55, 1, 1e-11, 1e8);
    const project = (x: number, z: number) => projectAnchor(camera, new Vector3(x, 0, z), 900, 900);
    expect(project(0, -1e7)).toEqual({ x: 450, y: 450, radius: 0, depth: 1e7 });
    expect(project(0, 1e7)).toBeNull();
    expect(project(0, -2e8)).toBeNull();
    expect(project(0, -1e-13)).toBeNull();
    expect(project(100, -1)).toBeNull();
  });

  it('distinguishes transits from occultations and hides centres behind UI panels', () => {
    const star = { x: 320, y: 200, radius: 14, depth: 20 };
    const planet = { x: 315, y: 202, radius: 3, depth: 19 };
    expect(obscured(planet, [star,planet], [])).toBe(false);
    expect(obscured({ ...planet, depth: 22 }, [star], [])).toBe(true);
    expect(obscured(planet, [], [{ left: 307, top: 190, right: 400, bottom: 210 }])).toBe(true);
    expect(obscured({ ...planet, x: 301, depth: 22 }, [star], [])).toBe(false);
  });

  it('ends the connector just outside the projected planet in every direction', () => {
    const box = { left: 40, top: 40, right: 100, bottom: 70 };
    for (const [x,y] of [[12,63],[80,110],[140,32],[8,14],[105,86]]) {
      const line = planetLeader({ x, y, radius: 8 }, box);
      const dx = x - box.left - line.x - Math.cos(line.angle)*line.length;
      const dy = y - box.top - line.y - Math.sin(line.angle)*line.length;
      expect(Math.hypot(dx,dy)).toBeCloseTo(10);
    }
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
