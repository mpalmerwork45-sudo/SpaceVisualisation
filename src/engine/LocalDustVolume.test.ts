import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { DUST_GRID, DUST_PLANE, DUST_STRUCTURE, coveredRadialDistance, prepareLocalDust, structureSize, unpackPlane, unpackStructure } from './LocalDustGrid';
import { LocalDustVolume } from './LocalDustVolume';

describe('measured Galactic extinction', () => {
  it.each([true, false])('preserves independently measured cells and integrates only to the source (plane=%s)', plane => {
    const { longitude: width, latitude: height } = plane ? DUST_PLANE : DUST_GRID;
    const { radius, nearKpc, farKpc } = DUST_GRID;
    const area = width * height;
    const source = new Uint8Array(area * radius);
    const cells = [63 * width, 64 * width - 1]; // opposite sides of the longitude seam
    const shells = [8, 34];
    shells.forEach((shell, i) => { source[shell * area + cells[i]] = 153; });
    const atlas = prepareLocalDust(source, plane);
    const sample = (i: number, shell: number, channel: number) =>
      THREE.DataUtils.fromHalfFloat(atlas[2*(shell * area + cells[i]) + channel]);
    const edge = (i: number) => nearKpc*(farKpc/nearKpc)**(i/radius);
    for (const [i,shell] of shells.entries()) {
      const delta = coveredRadialDistance(edge(shell+1)) - coveredRadialDistance(edge(shell));
      expect(sample(i,shell,0)).toBeCloseTo(0.125*(2**(12*153/255)-1), 1);
      expect(sample(i,shell-1,1)).toBe(0);
      expect(sample(i,shell,1)).toBeCloseTo(sample(i,shell,0)*delta,3);
      expect(sample(i,radius-1,1)).toBe(sample(i,shell,1));
      expect(sample(i,shell+1,0)).toBe(0);
    }
    expect(coveredRadialDistance(0.04)).toBe(0);
    expect(coveredRadialDistance(3)).toBeCloseTo(coveredRadialDistance(farKpc),10);
    expect(coveredRadialDistance(0.3)-coveredRadialDistance(0.2)).toBeCloseTo(0.1,10);
  });

  it('reconstructs byte differences across latitude and resets at each radial shell', async () => {
    const { longitude: width, latitude: height } = DUST_PLANE;
    const area = width * height;
    const rows = new Uint8Array(area * DUST_GRID.radius);
    rows[3] = 216;
    rows[width + 3] = 50; // wraps to 10
    rows[area + 3] = 8;
    const gzip = new Blob([rows]).stream().pipeThrough(new CompressionStream('gzip'));
    const decoded = await unpackPlane(await new Response(gzip).arrayBuffer());
    expect(decoded[3]).toBe(216);
    expect(decoded[area - width + 3]).toBe(10);
    expect(decoded[area + 3]).toBe(8);
    expect(decoded[area + 4]).toBe(0);
    const truncated = new Blob(['wrong length']).stream().pipeThrough(new CompressionStream('gzip'));
    await expect(unpackPlane(await new Response(truncated).arrayBuffer())).rejects.toThrow(/length/);
  });

  it('reconstructs fine angular structure at the largest supported width without shifting longitude', async () => {
    const width = DUST_STRUCTURE.longitude;
    const rows = new Uint8Array(width * DUST_STRUCTURE.latitude);
    rows.fill(128, 0, width);
    rows[0] = 144;
    rows[width - 1] = 112;
    rows[width] = 240; // wrap to 128
    rows[2 * width - 1] = 16;
    const packed = await new Response(new Blob([rows]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
    for (const [limit, scale] of [[16384, 1], [8192, 1], [4096, 2], [2048, 4]]) {
      const size = structureSize(limit);
      expect(size.width).toBe(width / scale);
      expect(size.height).toBe(DUST_STRUCTURE.latitude / scale);
      const data = await unpackStructure(packed, limit);
      expect(data.length).toBe(size.width * size.height);
      expect(data[0]).toBe(128 + 16 / scale ** 2);
      expect(data[size.width - 1]).toBe(128 - 16 / scale ** 2);
      expect(data[size.width]).toBe(128);
      expect(data.at(-1)).toBe(128);
    }
  });

  it('rejects mismatched survey sizes before expanding them', () => {
    const empty = new Uint8Array();
    expect(() => prepareLocalDust(empty)).toThrow(/length/);
    expect(() => prepareLocalDust(empty, true)).toThrow(/length/);
  });

  it.each(['plane', 'structure'])('retains loaded surveys if %s fails and only retries the missing layer', async failed => {
    class MockWorker {
      onmessage?: (event: { data: ArrayBuffer }) => void;
      postMessage({ layer }: { layer: string }) {
        this.onmessage?.({ data: new Uint8Array(4).fill(layer === 'structure' ? 128 : 0).buffer });
      }
      terminate() {}
    }
    vi.stubGlobal('Worker', MockWorker);
    const dust = new LocalDustVolume(failed === 'structure' ? 2048 : 4096);
    let fail = true;
    const fetch = vi.spyOn(globalThis,'fetch').mockImplementation(async url => {
      const name = String(url);
      if (fail && name.includes(failed)) return new Response(null, {status:503});
      return new Response(new Uint8Array(4));
    });
    const warn = vi.spyOn(console,'warn').mockImplementation(() => {});
    try {
      expect(await dust.load()).toBe(true);
      const map = dust.uniforms.uLocalDust.value!;
      expect(dust.uniforms.uPlaneReady.value).toBe(failed !== 'plane');
      expect(dust.uniforms.uStructureReady.value).toBe(failed !== 'structure');
      fail = false;
      expect(await dust.load()).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(4);
      expect(fetch.mock.calls.at(-1)?.[0]).toContain(failed);
      expect(dust.uniforms.uLocalDust.value).toBe(map);
      expect(dust.uniforms.uPlaneReady.value).toBe(true);
      expect(dust.uniforms.uStructureReady.value).toBe(true);
      const detailTexture = dust.uniforms.uDustStructure.value!;
      expect(detailTexture.wrapS).toBe(THREE.RepeatWrapping);
      expect(detailTexture.image.width).toBe(failed === 'structure' ? 2048 : 4096);
      expect(detailTexture.image.data![0]).toBe(128);
      const plane = dust.uniforms.uLocalDustPlane.value!;
      expect(plane.wrapS).toBe(THREE.RepeatWrapping);
      dust.detailEnabled = false;
      expect(dust.uniforms.uStructureReady.value).toBe(false);
      expect(await dust.load()).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(4);
      dust.detailEnabled = true;
      expect(dust.uniforms.uStructureReady.value).toBe(true);
      const disposed = vi.fn();
      plane.addEventListener('dispose', disposed);
      detailTexture.addEventListener('dispose', disposed);
      dust.dispose();
      expect(disposed).toHaveBeenCalledTimes(2);
      expect(dust.uniforms.uPlaneReady.value).toBe(false);
      expect(dust.uniforms.uStructureReady.value).toBe(false);
      expect(dust.uniforms.uDustStructure.value).toBeNull();
    } finally { fetch.mockRestore(); warn.mockRestore(); vi.unstubAllGlobals(); dust.dispose(); }
  });

  it('retains analytic rendering after a failed request and allows a later load', async () => {
    const dust = new LocalDustVolume();
    const request = vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response(null,{status:503}));
    const warn = vi.spyOn(console,'warn').mockImplementation(() => {});
    try {
      const a = dust.load(), b = dust.load();
      expect(a).toBe(b);
      expect(await a).toBe(false);
      expect(dust.uniforms.uSurveyReady.value).toBe(false);
      expect(await dust.load()).toBe(false);
      expect(request).toHaveBeenCalledTimes(2);
      dust.dispose();
      expect(await dust.load()).toBe(false);
      expect(request).toHaveBeenCalledTimes(2);
    } finally { request.mockRestore(); warn.mockRestore(); dust.dispose(); }
  });
});
