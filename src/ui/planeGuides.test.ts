import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { frameRotation } from '../utils/coordinates';
import { projectHorizon } from './planeGuides';

describe('sky plane guides', () => {
  const width = 943, height = 671;
  it('levels the selected frame and hides the horizon looking down a pole', () => {
    const camera = new PerspectiveCamera(55, width / height);
    camera.lookAt(1,0,0);
    const line = projectHorizon(camera,'galactic','galactic',width,height)!;
    expect(line[0].x).toBeCloseTo(0);
    expect(line[1].x).toBeCloseTo(width);
    expect(line[1].y).toBeCloseTo(height / 2);
    expect(line[0].y).toBeCloseTo(line[1].y);
    camera.rotateX(Math.PI/2);
    expect(projectHorizon(camera,'galactic','galactic',width,height)).toBeNull();
  });

  it('projects both poles correctly through roll and at clipped corners', () => {
    const camera = new PerspectiveCamera(74, width / height);
    for (const frame of ['galactic','ecliptic'] as const) {
      for (const plane of ['galactic','ecliptic'] as const) {
        const pole = new Vector3(0,1,0).applyQuaternion(frameRotation(plane,frame));
        let hits = 0;
        for (let i = 0; i < 40; i++) {
          camera.rotation.set(Math.sin(i * 0.8), i * 0.7, i * 0.61, 'YXZ');
          const line = projectHorizon(camera,frame,plane,width,height);
          if (!line) continue;
          hits++;
          for (const {x,y} of line) {
            const ray = new Vector3(x*2/width-1,1-y*2/height,1).applyMatrix4(camera.projectionMatrixInverse)
              .normalize().applyQuaternion(camera.quaternion);
            expect(ray.dot(pole)).toBeCloseTo(0, 10);
            expect(Math.min(x,y,width-x,height-y)).toBeCloseTo(0, 10);
          }
        }
        expect(hits).toBeGreaterThan(10);
      }
    }
  });
});
