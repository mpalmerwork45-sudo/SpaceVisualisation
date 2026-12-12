import { prepareLocalDust, unpackPlane } from './LocalDustGrid';

self.onmessage = async ({ data }: MessageEvent<{ packed: ArrayBuffer; plane: boolean }>) => {
  try {
    const source = data.plane ? await unpackPlane(data.packed) : new Uint8Array(data.packed);
    const grid = prepareLocalDust(source, data.plane);
    self.postMessage(grid.buffer, { transfer: [grid.buffer] });
  } catch (error) {
    self.postMessage(String(error));
  }
};
