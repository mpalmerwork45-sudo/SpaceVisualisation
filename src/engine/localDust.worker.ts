import { DustLayer, prepareLocalDust, unpackPlane, unpackStructure } from './LocalDustGrid';

type Request = { packed: ArrayBuffer; layer: DustLayer; maxTextureSize: number };

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    const { layer, packed, maxTextureSize } = data;
    const grid = layer === 'structure' ? await unpackStructure(packed, maxTextureSize)
      : layer === 'plane' ? prepareLocalDust(await unpackPlane(packed), true)
      : prepareLocalDust(new Uint8Array(packed));
    self.postMessage(grid.buffer, { transfer: [grid.buffer] });
  } catch (error) {
    self.postMessage(String(error));
  }
};
