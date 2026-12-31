// r251: the light of one frame. The Mosaic module chads-light (chads-light.hlir) works out the
// sun's shadow map, the sky's directions, the map's colours of light and where every command
// stands; this hands it the frame's clip rows and gives its numbers to the shaders as 32-bit ones.
import { MosaicInstance, loadModule } from "../engine/mosaic.js";

const shipped = await loadModule("chads-light");
const body = new MosaicInstance(shipped.module, shipped.meta);
export const lightStats = { runs: 0, refused: 0, fuel: 0 };
const ROWS = [0, 1, 2, 3, 4, 5, 6, 7, 12, 13, 14, 15];          // clip rows X, Y and W (Z is not needed)
const scene = new Float32Array(48), models = new Float32Array(192 * 13);

// { scene: sun 3 rows, sky 3 rows, look 6 rows; models: 3 rows a command and whether it casts a shadow in the map }, or null when refused.
export function lightFrame(frame, side) {
  const d = body.data, n = frame.commands.length;
  d.setBigUint64(0, BigInt(n), true); d.setBigUint64(8, BigInt(side), true); d.setBigUint64(16, BigInt(frame.mapId), true);
  for (let k = 0, at = 24; k < n; ++k) for (const i of ROWS) { d.setFloat64(at, frame.commands[k].matrix[i], true); at += 8; }
  const r = body.runLength(24 + 96 * n);
  ++lightStats.runs;
  if (r.halt || r.length !== 384 + 104 * n) { ++lightStats.refused; return null; }
  lightStats.fuel = Number(r.used);
  for (let k = 0; k < 48; ++k) scene[k] = d.getFloat64(body.outputBase + 8 * k, true);
  for (let k = 0; k < 13 * n; ++k) models[k] = d.getFloat64(body.outputBase + 384 + 8 * k, true);
  return { scene, models };
}
