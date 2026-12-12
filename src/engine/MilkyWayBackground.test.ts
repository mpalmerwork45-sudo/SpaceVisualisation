import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { MilkyWayBackground } from './MilkyWayBackground';
import { LocalDustVolume } from './LocalDustVolume';
import { LY_PER_KPC } from './GalacticSkyModel';
import { galacticFrameQuaternion } from '../utils/coordinates';

function harness(volume?: LocalDustVolume) {
  const sky = new MilkyWayBackground(volume);
  const camera = new THREE.PerspectiveCamera(55, 1.6, 1e-11, 1e8);
  const size = new THREE.Vector2(1280, 800);
  const target = new THREE.WebGLRenderTarget(4, 4);
  const renderer = {
    autoClear: false,
    getDrawingBufferSize: (out: THREE.Vector2) => out.copy(size),
    getRenderTarget: () => target,
    setRenderTarget: vi.fn(),
    render: vi.fn()
  };
  const draw = (mode: 'linear' | 'realistic' | 'logarithmic' = 'linear', elapsed = 0) =>
    sky.update(renderer as unknown as THREE.WebGLRenderer, camera, mode, elapsed);
  return { sky, camera, renderer, size, target, draw };
}

describe('procedural radiance pass', () => {
  it('reintegrates a stationary sky as soon as the shared dust atlas arrives', () => {
    const dust = new LocalDustVolume();
    const { sky, renderer, target, draw } = harness(dust);
    draw(); draw();
    expect(renderer.render).toHaveBeenCalledTimes(1);
    dust.uniforms.uSurveyReady.value = true;
    draw(); draw();
    expect(renderer.render).toHaveBeenCalledTimes(2);
    dust.uniforms.uPlaneReady.value = true;
    draw(); draw();
    expect(renderer.render).toHaveBeenCalledTimes(3);
    dust.uniforms.uStructureReady.value = true;
    draw(); draw();
    expect(renderer.render).toHaveBeenCalledTimes(4);
    sky.dispose(); target.dispose(); dust.dispose();
  });
  it('refines only a settled view, shows complete frames and abandons stale strips on motion', () => {
    const { sky, camera, renderer, size, target, draw } = harness();
    size.set(1279, 805);
    const frame = () => draw('linear', 0.08);
    const shown = () => (sky.mesh.material as THREE.ShaderMaterial).uniforms.uRadiance.value;
    frame();
    const preview = renderer.setRenderTarget.mock.calls[0][0] as THREE.WebGLRenderTarget;
    expect(shown()).toBe(preview.texture);
    frame(); frame();
    expect(renderer.render).toHaveBeenCalledTimes(1);
    frame();
    const fine = renderer.setRenderTarget.mock.calls[2][0] as THREE.WebGLRenderTarget;
    expect(fine.scissorTest).toBe(true);
    expect(fine.scissor.toArray()).toEqual([0, 0, 1279, 101]);
    expect(shown()).toBe(preview.texture);
    camera.lookAt(1, 0, 0);
    frame(); frame(); frame();
    for (let i = 0; i < 8; i++) {
      expect(shown()).toBe(preview.texture);
      frame();
      expect(fine.scissor.y).toBe(i * 101);
    }
    expect(fine.scissor.y + fine.scissor.w).toBe(805);
    expect(shown()).toBe(fine.texture);
    frame(); frame();
    expect(renderer.render).toHaveBeenCalledTimes(11);
    sky.invalidate();
    frame();
    expect(shown()).toBe(preview.texture);
    size.set(3840, 2160);
    frame();
    expect([fine.width, fine.height]).toEqual([1920, 1080]);
    expect([preview.width, preview.height]).toEqual([960, 540]);
    const disposed = vi.fn();
    fine.addEventListener('dispose', disposed);
    sky.dispose(); target.dispose();
    expect(disposed).toHaveBeenCalledOnce();
  });

  it('finishes refinement while tracking a planet but updates on physical interstellar travel', () => {
    const { sky, camera, renderer, target, draw } = harness();
    for (let i = 0; i < 16; ++i) {
      camera.position.set(Math.cos(i) * 0.0005, 0, Math.sin(i) * 0.0005);
      draw('linear', 0.08);
    }
    expect(renderer.render).toHaveBeenCalledTimes(9); // preview + 8 strips
    camera.position.set(0.02, 0, 0);
    draw();
    draw('logarithmic');
    camera.position.set(40, 0, 0);
    draw('logarithmic');
    expect(renderer.render).toHaveBeenCalledTimes(11);
    sky.dispose(); target.dispose();
  });

  it('reintegrates an unchanged view after WebGL context restoration', () => {
    const { sky, renderer, target, draw } = harness();
    draw(); draw();
    expect(renderer.render).toHaveBeenCalledTimes(1);
    sky.invalidate(); draw(); draw();
    expect(renderer.render).toHaveBeenCalledTimes(2);
    sky.dispose(); target.dispose();
  });
  it('reuses a static view, including exposure changes, but invalidates pose / FOV / size / frame', () => {
    const { sky, camera, renderer, size, target, draw } = harness();
    draw(); draw();
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(target);
    expect(renderer.autoClear).toBe(false);
    sky.setObservationMode('enhancedOptical'); draw();
    expect(renderer.render).toHaveBeenCalledTimes(1);
    camera.lookAt(1, 0, 0); draw();
    camera.position.x = 12; draw();
    camera.fov = 12; camera.updateProjectionMatrix(); draw();
    size.set(800, 600); draw();
    sky.setPlaneAlignment('galactic'); draw();
    expect(renderer.render).toHaveBeenCalledTimes(6);
    const firstBuffer = renderer.setRenderTarget.mock.calls[0][0];
    expect(firstBuffer.width).toBe(400);
    expect(firstBuffer.height).toBe(300);
    sky.dispose(); target.dispose();
  });

  it('uses observer kpc in the Galactic frame only for physical navigation', () => {
    const { sky, camera, renderer, target, draw } = harness();
    camera.position.set(LY_PER_KPC, 2 * LY_PER_KPC, 0)
      .applyQuaternion(galacticFrameQuaternion('ecliptic'));
    draw();
    const scene = renderer.render.mock.calls[0][0] as THREE.Scene;
    const material = (scene.children[0] as THREE.Mesh).material as THREE.ShaderMaterial;
    expect(material.uniforms.uObserver.value.distanceTo(new THREE.Vector3(1, 2, 0))).toBeLessThan(1e-12);
    draw('realistic');
    expect(material.uniforms.uObserver.value.length()).toBe(0);
    draw('logarithmic');
    expect(material.uniforms.uObserver.value.length()).toBe(0);
    sky.dispose(); target.dispose();
  });

  it('restores render state even if integration throws, and frees the HDR buffer', () => {
    const { sky, renderer, target, draw } = harness();
    renderer.render.mockImplementationOnce(() => { throw new Error('context lost'); });
    expect(draw).toThrow('context lost');
    expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(target);
    expect(renderer.autoClear).toBe(false);
    draw();
    const buffer = renderer.setRenderTarget.mock.calls[0][0];
    const disposed = vi.fn();
    buffer.addEventListener('dispose', disposed);
    sky.dispose(); sky.update(renderer as unknown as THREE.WebGLRenderer, new THREE.PerspectiveCamera(), 'linear');
    expect(disposed).toHaveBeenCalledOnce();
    expect(renderer.render).toHaveBeenCalledTimes(2);
    target.dispose();
  });
});
