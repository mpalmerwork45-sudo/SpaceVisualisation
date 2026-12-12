import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { SpaceEngine } from './SpaceEngine';
import { equatorialToCartesian, equatorialToEcliptic, frameRotation, inwardViewDirection, orbitOffset } from '../utils/coordinates';
import { LY_PER_AU } from '../utils/ephemeris';
import { StarRenderer } from './StarRenderer';
import { SolSystemRenderer } from './SolSystemRenderer';
import { DeepSpaceRenderer } from './DeepSpaceRenderer';
import { ConstellationRenderer } from './ConstellationRenderer';
import { CONSTELLATIONS } from '../data/constellations';
import { STARS_CATALOG } from '../data/stars';

// Exercise the real preset logic without requiring a WebGL context.
function cameraHarness(): SpaceEngine {
  return Object.assign(Object.create(SpaceEngine.prototype), {
    targetCameraTarget: new THREE.Vector3(20, 30, 40),
    targetCameraRadius: 85,
    targetCameraRoll: 1,
    cameraTarget: new THREE.Vector3(20,30,40),
    cameraRadius: 0.0003,
    cameraTheta: 1,
    cameraPhi: 1.2,
    cameraRoll: 0,
    cameraFov: 55,
    targetCameraFov: 55,
    targetCameraTheta: 1,
    targetCameraPhi: 1.2,
    lookAngles: null,
    freeLook: false,
    spectralFilter: 'ALL',
    camera: new THREE.PerspectiveCamera(55,1,1e-11,1e8),
    viewMode: 'linear',
    planeAlignment: 'ecliptic',
    solSystemRenderer: { group: { visible: true } },
    milkyWay: { setPlaneAlignment: vi.fn() },
    starField: { setPlaneAlignment: vi.fn() },
    gridRenderer: { setRingsVisible: vi.fn(), setGridVisible: vi.fn() },
    rebuildAllData: vi.fn()
  });
}

describe('Solar System opening/reset preset', () => {
  it('faces the Galactic centre in the planetary coordinate frame', () => {
    const engine = cameraHarness();
    engine.setPresetViewpoint('sol_center');
    const sightline = inwardViewDirection(engine.targetCameraTheta, engine.targetCameraPhi);
    // Independent ICRS anchor for l=0, b=0, rather than the preset transform.
    const centre = equatorialToEcliptic(equatorialToCartesian(17.7607, -28.9362, 1));
    expect(sightline.distanceTo(centre)).toBeLessThan(1e-4);
    expect(engine.planeAlignment).toBe('ecliptic');
  });

  it('returns to a close, centred planetary view after a distant preset', () => {
    const engine = cameraHarness();
    engine.setPresetViewpoint('galactic_center');
    engine.setPresetViewpoint('sol_center');
    expect(engine.targetCameraTarget.length()).toBe(0);
    expect(engine.targetCameraRadius / LY_PER_AU).toBeGreaterThan(10);
    expect(engine.targetCameraRadius / LY_PER_AU).toBeLessThan(25);
    expect(engine.targetCameraRoll).toBe(0);
    expect(engine.targetCameraFov).toBe(55);
    expect(engine.viewMode).toBe('linear');
    expect(engine.gridRenderer.setRingsVisible).toHaveBeenLastCalledWith(false);
  });

  it('turns toward the bulge without moving the observer or changing focus and zoom', () => {
    const engine = cameraHarness();
    engine.updateCameraPosition();
    const before = engine.camera.position.clone();
    const focus = engine.cameraTarget.clone();
    engine.setPresetViewpoint('galactic_center');
    engine.updateCameraPosition();
    expect(engine.camera.position.distanceTo(before)).toBeLessThan(1e-12);
    expect(engine.targetCameraTarget.distanceTo(focus)).toBe(0);
    expect(engine.targetCameraRadius).toBe(engine.cameraRadius);
    expect(engine.targetCameraFov).toBe(engine.cameraFov);
    expect(engine.planeAlignment).toBe('ecliptic');
    expect(engine.rebuildAllData).not.toHaveBeenCalled();
    const centre = equatorialToEcliptic(equatorialToCartesian(17.7607,-28.9362,26700));
    const expected = centre.sub(before).normalize();
    expect(engine.camera.getWorldDirection(new THREE.Vector3()).distanceTo(expected)).toBeLessThan(1e-4);
  });

  it('reverses a polar sightline in place and restores it on a second turn', () => {
    const engine = cameraHarness();
    engine.setNavigationMode('free');
    engine.cameraPhi = 0.0001;
    engine.cameraRoll = 0.3;
    engine.updateCameraPosition();
    const origin = engine.camera.position.clone();
    const heading = engine.camera.getWorldDirection(new THREE.Vector3());
    const expected = heading.clone().negate();
    engine.turnAround180();
    engine.updateCameraPosition();
    expect(engine.camera.position.distanceTo(origin)).toBeLessThan(1e-12);
    expect(engine.camera.getWorldDirection(new THREE.Vector3()).distanceTo(expected)).toBeLessThan(1e-10);
    expect(engine.targetCameraRoll).toBe(0.3);
    engine.turnAround180();
    engine.updateCameraPosition();
    expect(engine.camera.getWorldDirection(new THREE.Vector3()).distanceTo(heading)).toBeLessThan(1e-10);
  });

  it('changes orbit elevation and optical framing independently of focus distance', () => {
    const engine = cameraHarness();
    const target = engine.targetCameraTarget.clone();
    const distance = engine.targetCameraRadius;
    const heading = engine.targetCameraTheta;
    engine.setOrbitElevation(75);
    engine.setFieldOfView(0.1);
    expect(engine.targetCameraPhi).toBeCloseTo(Math.PI/12,8);
    expect(engine.targetCameraRadius).toBe(distance);
    expect(engine.targetCameraTarget.distanceTo(target)).toBe(0);
    expect(engine.targetCameraTheta).toBe(heading);
    expect(engine.targetCameraFov).toBe(0.1);
    engine.setFieldOfView(NaN);
    expect(engine.targetCameraFov).toBe(0.1);
    engine.setFieldOfView(200);
    expect(engine.targetCameraFov).toBe(90);
  });
});

function settle(engine: SpaceEngine) {
  engine.cameraTarget.copy(engine.targetCameraTarget);
  engine.cameraRadius = engine.targetCameraRadius;
  engine.cameraTheta = engine.targetCameraTheta;
  engine.cameraPhi = engine.targetCameraPhi;
  engine.cameraRoll = engine.targetCameraRoll;
  engine.cameraFov = engine.targetCameraFov;
  engine.updateCameraPosition();
}

function checkLevel(engine: SpaceEngine) {
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(engine.camera.quaternion);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(engine.camera.quaternion);
  expect(right.y).toBeCloseTo(0, 12);
  expect(up.y).toBeGreaterThan(-1e-12);
  expect(engine.cameraRoll).toBe(0);
  expect(engine.targetCameraRoll).toBe(0);
}

describe('camera travel', () => {
  function fly(fps: number, seconds: number) {
    const engine = cameraHarness();
    engine.cameraTarget.set(2_500_000, 2_000, 500_000);
    engine.cameraRadius = 200_000;
    engine.cameraTheta = 2 * Math.PI - 0.05;
    engine.cameraFov = 0.05;
    engine.setPresetViewpoint('sol_center');
    engine.targetCameraTheta = 0.05;
    for (let i = 0; i < fps * seconds; i++) {
      const distance = engine.cameraTarget.length();
      const radius = engine.cameraRadius;
      engine['advanceCamera'](1/fps);
      expect(engine.cameraTarget.length()).toBeLessThanOrEqual(distance);
      expect(engine.cameraRadius).toBeLessThanOrEqual(radius);
      expect(engine.cameraRadius).toBeGreaterThanOrEqual(engine.targetCameraRadius);
      expect(Math.cos(engine.cameraTheta)).toBeGreaterThan(0.99);
    }
    return engine;
  }

  it('travels the same distance across scales and takes the short turn at any frame rate', () => {
    const slow = fly(4, 0.25), fast = fly(120, 0.25);
    expect(slow.cameraRadius).toBeCloseTo(fast.cameraRadius, 11);
    expect(slow.cameraTarget.distanceTo(fast.cameraTarget)).toBeLessThan(1e-10);
    expect(slow.cameraFov).toBeCloseTo(fast.cameraFov, 11);
    expect(slow.cameraTheta).toBeCloseTo(fast.cameraTheta, 11);
  });

  it.each([5, 60, 144])('finishes a trip to Sol exactly within 2.5 seconds at %i fps', fps => {
    const engine = fly(fps, 2.5);
    expect(engine.cameraTarget.equals(engine.targetCameraTarget)).toBe(true);
    expect(engine.cameraRadius).toBe(engine.targetCameraRadius);
    expect(engine.cameraTheta).toBe(engine.targetCameraTheta);
    expect(engine.cameraPhi).toBe(engine.targetCameraPhi);
    expect(engine.cameraRoll).toBe(engine.targetCameraRoll);
    expect(engine.cameraFov).toBe(engine.targetCameraFov);
  });
});

describe('altitude and azimuth navigation', () => {
  it.each(['galactic', 'ecliptic'] as const)('keeps the %s horizon level around a focus and at both poles', frame => {
    const engine = cameraHarness();
    engine.setNavigationMode(frame);
    engine.setPresetViewpoint('sol_center');
    settle(engine);
    const start = engine.camera.getWorldDirection(new THREE.Vector3());
    const focus = engine.cameraTarget.clone();
    const distance = engine.cameraRadius;
    engine.adjustYaw(37);
    engine.adjustRoll(90);
    settle(engine);
    const heading = engine.camera.getWorldDirection(new THREE.Vector3());
    expect(heading.y).toBeCloseTo(start.y, 12);
    expect(heading.angleTo(start)).toBeGreaterThan(0.5);
    checkLevel(engine);
    const meridian = engine.cameraTheta;
    for (const sign of [1, -1]) {
      engine.adjustPitch(sign * 270);
      settle(engine);
      expect(engine.camera.getWorldDirection(new THREE.Vector3()).y).toBeCloseTo(sign, 12);
      checkLevel(engine);
      engine.adjustPitch(-sign * 5);
      settle(engine);
      expect(engine.cameraTheta).toBe(meridian);
      expect(engine.camera.getWorldDirection(new THREE.Vector3()).y).toBeCloseTo(sign * Math.cos(Math.PI / 36), 12);
      expect(engine.camera.position.distanceTo(focus)).toBeCloseTo(distance, 12);
      checkLevel(engine);
    }
    expect(engine.navigationMode).toBe(frame);
    expect(engine.activePreset).toBeNull();
  });

  it('levels an in-place turn and restores the exact focus at its current zoom', () => {
    const engine = cameraHarness();
    engine.setNavigationMode('galactic');
    engine.updateCameraPosition();
    const start = engine.camera.position.clone();
    const orientation = engine.camera.quaternion.clone();
    engine.setPresetViewpoint('galactic_center');
    engine.adjustPitch(190);
    engine.adjustYaw(75);
    engine.adjustPitch(-20);
    expect(engine.lookingAway).toBe(true);
    expect(engine.camera.position.distanceTo(start)).toBeLessThan(1e-12);
    expect(engine.camera.getWorldDirection(new THREE.Vector3()).y).toBeCloseTo(Math.cos(Math.PI / 9), 12);
    checkLevel(engine);
    engine.setFieldOfView(2);
    settle(engine);
    engine.returnToFocus();
    expect(engine.lookingAway).toBe(false);
    expect(engine.camera.fov).toBe(2);
    expect(engine.camera.quaternion.angleTo(orientation)).toBeLessThan(1e-7);
    expect(engine.camera.position.distanceTo(start)).toBeLessThan(1e-12);
  });

  it('allows local turns through the pole only in Free and re-levels on exit even in the same frame', () => {
    const engine = cameraHarness();
    engine.setNavigationMode('galactic');
    engine.setPresetViewpoint('sol_center');
    settle(engine);
    const before = engine.camera.position.clone();
    engine.setNavigationMode('free');
    const expected = engine.camera.clone();
    expected.rotateX(THREE.MathUtils.degToRad(110));
    expected.rotateY(THREE.MathUtils.degToRad(-35));
    expected.rotateZ(THREE.MathUtils.degToRad(20));
    engine.adjustPitch(110);
    engine.adjustYaw(35);
    engine.adjustRoll(20);
    settle(engine);
    expect(engine.camera.quaternion.angleTo(expected.quaternion)).toBeLessThan(1e-7);
    expect(engine.camera.position.distanceTo(before)).toBeLessThan(1e-12);
    engine.setNavigationMode('galactic');
    checkLevel(engine);
    expect(engine.camera.getWorldDirection(new THREE.Vector3()).distanceTo(expected.getWorldDirection(new THREE.Vector3()))).toBeLessThan(1e-12);
    expect(engine.camera.position.distanceTo(before)).toBeLessThan(1e-12);
  });

  it('uses sky altitude when viewing from Sol, preserving angular zoom', () => {
    const engine = cameraHarness();
    engine.viewMode = 'realistic';
    engine.focusSkyDirection(new THREE.Vector3(0, 0, -1), 3);
    engine.setOrbitElevation(75);
    settle(engine);
    expect(engine.camera.getWorldDirection(new THREE.Vector3()).y).toBeCloseTo(Math.sin(75 * Math.PI / 180), 12);
    engine.setNavigationMode('galactic');
    engine.adjustYaw(-10);
    settle(engine);
    checkLevel(engine);
    expect(engine.camera.position.lengthSq()).toBe(0);
    expect(engine.camera.fov).toBe(3);
  });
});

describe('frame and catalogue state regressions', () => {
  it.each(['galactic', 'ecliptic'] as const)('reveals the terminator and sunlit rings in the %s frame across orbital dates', frame => {
    const engine = cameraHarness();
    engine.solSystemRenderer = new SolSystemRenderer();
    engine.setNavigationMode(frame);
    engine.solSystemRenderer.setPlaneAlignment(frame);
    for (const date of ['2010-01-01', '2025-07-01', '2041-03-01']) {
      engine.solSystemRenderer.updateDate(new Date(date));
      for (const id of ['earth', 'saturn']) {
        engine.focusPlanet(id);
        const { mesh, rings } = engine.solSystemRenderer.planetsMap.get(id)!;
        expect(engine.navigationMode).toBe(frame);
        const sun = mesh.getWorldPosition(new THREE.Vector3()).normalize().negate();
        const observer = orbitOffset(1, engine.targetCameraTheta, engine.targetCameraPhi);
        const phase = THREE.MathUtils.radToDeg(observer.angleTo(sun));
        expect(phase).toBeGreaterThan(40);
        expect(phase).toBeLessThan(60);
        if (rings) {
          const pole = new THREE.Vector3(0, 1, 0).applyQuaternion(mesh.getWorldQuaternion(new THREE.Quaternion()));
          expect(pole.dot(observer) * pole.dot(sun)).toBeGreaterThan(0);
        }
      }
    }
    engine.solSystemRenderer.dispose();
  });

  it('switches between map scales at a useful radius without a catalogue focus', () => {
    const engine = cameraHarness();
    engine.setPresetViewpoint('sol_center');
    settle(engine);
    const heading = engine.camera.getWorldDirection(new THREE.Vector3());
    engine.setViewMode('logarithmic');
    expect(engine.cameraRadius).toBeGreaterThan(150);
    expect(engine.solSystemRenderer.group.visible).toBe(false);
    expect(engine.camera.getWorldDirection(new THREE.Vector3()).angleTo(heading)).toBeLessThan(1e-7);
    engine.setViewMode('linear');
    expect(engine.cameraRadius).toBeGreaterThan(100);
    expect(engine.cameraRadius).toBeLessThan(130);
    expect(engine.cameraTarget.length()).toBe(0);
    expect(engine.camera.getWorldDirection(new THREE.Vector3()).angleTo(heading)).toBeLessThan(1e-7);
  });

  it('changes sky altitude on the current meridian after turning around', () => {
    const engine = cameraHarness();
    engine.viewMode = 'realistic';
    engine.focusSkyDirection(new THREE.Vector3(2, 1, -1));
    settle(engine);
    const direction = () => engine.camera.getWorldDirection(new THREE.Vector3());
    const meridian = () => direction().setY(0).normalize();
    const initial = direction();
    engine.turnAround180();
    const before = meridian();
    engine.setOrbitElevation(-45);
    settle(engine);
    expect(direction().y).toBeCloseTo(-Math.SQRT1_2, 10);
    expect(meridian().distanceTo(before)).toBeLessThan(1e-10);
    engine.returnToFocus();
    expect(direction().distanceTo(initial)).toBeLessThan(1e-10);
  });

  it.each(['galactic','ecliptic'] as const)('fits catalogue outlines in the %s frame', frame => {
    const engine = cameraHarness();
    engine.starRenderer = new StarRenderer();
    engine.planeAlignment = frame;
    engine.targetCameraRoll = 0;
    for (const mode of ['linear', 'logarithmic', 'realistic'] as const) {
      engine.viewMode = mode;
      for (const aspect of [1.6, 0.46]) {
        engine.camera.aspect = aspect;
        engine.camera.updateProjectionMatrix();
        for (const item of CONSTELLATIONS) {
          engine.focusObject('constellation', item.id);
          settle(engine);
          engine.camera.updateMatrixWorld();
          const ids = new Set(item.lines.flat());
          const stars = STARS_CATALOG.filter(star => ids.has(star.id));
          const tag = [item.id, mode, aspect].join(' ');
          let extent = 0;
          for (const star of stars) {
            const point = engine.starRenderer.calculateStarPosition(star, mode, frame)
              .applyMatrix4(engine.camera.matrixWorldInverse);
            expect(point.z, tag).toBeLessThan(0);
            point.applyMatrix4(engine.camera.projectionMatrix);
            extent = Math.max(extent, Math.abs(point.x), Math.abs(point.y));
          }
          expect(extent, tag).toBeGreaterThan(0.73);
          expect(extent, tag).toBeLessThan(1);
        }
      }
    }
  });

  it('frames a compact nebula and an extended galaxy on the shorter viewport axis', () => {
    const engine = cameraHarness();
    engine.deepSpaceRenderer = new DeepSpaceRenderer();
    for (const mode of ['linear', 'logarithmic', 'realistic'] as const) {
      engine.viewMode = mode;
      engine.deepSpaceRenderer.updateDeepSpace(mode, 'ecliptic');
      for (const aspect of [1.6, 0.46]) {
        engine.camera.aspect = aspect;
        engine.camera.updateProjectionMatrix();
        for (const id of ['m57_ring_nebula', 'andromeda_m31']) {
          const node = engine.deepSpaceRenderer.objectsMap.get(id)!;
          engine.focusObject('deepSpace', id);
          engine.cameraTarget.copy(engine.targetCameraTarget);
          engine.cameraRadius = engine.targetCameraRadius;
          engine.cameraFov = engine.targetCameraFov;
          engine.cameraPhi = engine.targetCameraPhi;
          engine.cameraTheta = engine.targetCameraTheta;
          engine.updateCameraPosition();
          engine.camera.updateMatrixWorld();
          expect(engine.camera.getWorldDirection(new THREE.Vector3()).angleTo(node.position)).toBeLessThan(1e-6);
          const axis = new THREE.Vector3(node.mesh.scale.x, 0, 0).applyQuaternion(node.mesh.quaternion);
          const edge = node.position.clone().add(axis).project(engine.camera);
          const fraction = Math.hypot(edge.x * aspect, edge.y) / Math.min(1, aspect);
          expect(fraction).toBeGreaterThan(0.4);
          expect(fraction).toBeLessThan(0.85);
        }
      }
    }
    engine.deepSpaceRenderer.dispose();
  });

  it('transforms both orbit anchors and sightlines, levelling the camera in the new frame', () => {
    const engine = cameraHarness();
    engine.cameraRoll = 0.35;
    engine.targetCameraRadius = 12;
    engine.targetCameraTheta = 2.4;
    engine.targetCameraPhi = 0.6;
    engine.targetCameraTarget.set(13, 2, 5);
    engine.updateCameraPosition();
    const position = engine.camera.position.clone();
    const direction = engine.camera.getWorldDirection(new THREE.Vector3());
    const target = engine.targetCameraTarget.clone();
    const futureOffset = orbitOffset(12,2.4,0.6);
    const rotation = frameRotation('ecliptic', 'galactic');
    engine.setPlaneAlignment('galactic');
    expect(engine.camera.position.distanceTo(position.applyQuaternion(rotation))).toBeLessThan(1e-12);
    expect(engine.camera.getWorldDirection(new THREE.Vector3()).distanceTo(direction.applyQuaternion(rotation))).toBeLessThan(1e-10);
    checkLevel(engine);
    expect(engine.targetCameraTarget.distanceTo(target.applyQuaternion(rotation))).toBeLessThan(1e-12);
    expect(orbitOffset(12,engine.targetCameraTheta,engine.targetCameraPhi).distanceTo(futureOffset.applyQuaternion(rotation))).toBeLessThan(1e-12);
    expect(engine.cameraRadius).toBe(0.0003);
    expect(engine.targetCameraRadius).toBe(12);
    engine.setPlaneAlignment('ecliptic');
    expect(engine.targetCameraTarget.distanceTo(new THREE.Vector3(13,2,5))).toBeLessThan(1e-12);
  });

  it('preserves turn-in-place sky direction through frame changes', () => {
    const engine = cameraHarness();
    engine.updateCameraPosition();
    engine.setPresetViewpoint('galactic_center');
    engine.updateCameraPosition();
    const direction = engine.camera.getWorldDirection(new THREE.Vector3());
    engine.setPlaneAlignment('galactic');
    expect(engine.camera.getWorldDirection(new THREE.Vector3()).distanceTo(direction.applyQuaternion(frameRotation('ecliptic','galactic')))).toBeLessThan(1e-10);
  });

  it('resolves filtered-out stars by catalogue ID in the current mode and frame', () => {
    const engine = cameraHarness();
    engine.starRenderer = new StarRenderer();
    engine.starRenderer.updateStars('realistic','ecliptic','G');
    engine.viewMode = 'realistic';
    const old = engine.resolveSelection('star','sirius_a')!;
    expect(old.position.length()).toBeCloseTo(1200);
    engine.viewMode = 'logarithmic';
    engine.planeAlignment = 'galactic';
    const current = engine.resolveSelection('star','sirius_a')!;
    expect(current.position.length()).toBeCloseTo(40*Math.log(1+8.6/10));
    expect(engine.starRenderer.starsMap.has('sirius_a')).toBe(false);
    expect(engine.resolveSelection('star','missing')).toBeNull();
    engine.starRenderer.updateStars('linear','ecliptic','NONE');
  });

  it('retains the active spectral filter on mode, alignment and preset rebuilds', () => {
    const engine = cameraHarness();
    engine.starRenderer = new StarRenderer();
    engine.constellationRenderer = new ConstellationRenderer();
    engine.solSystemRenderer = new SolSystemRenderer();
    engine.deepSpaceRenderer = { updateDeepSpace: vi.fn() } as any;
    engine.gridRenderer.updateGrid = vi.fn();
    engine.rebuildAllData = SpaceEngine.prototype.rebuildAllData;
    engine.setSpectralFilter('G');
    engine.setViewMode('logarithmic');
    engine.setPlaneAlignment('galactic');
    engine.setPresetViewpoint('sol_center');
    expect([...engine.starRenderer.starsMap.values()].every(node => node.data.spectral.startsWith('G'))).toBe(true);
    expect(engine.starRenderer.starsMap.size).toBe(STARS_CATALOG.filter(star => star.spectral.startsWith('G')).length);
    engine.solSystemRenderer.dispose();
    engine.starRenderer.updateStars('linear','ecliptic','NONE');
  });
});
