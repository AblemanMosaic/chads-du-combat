// The determinism proof, off the page's thread: for each map, build the bots' sight tiles from the
// world record in the browser (world-match-tiles.wasm, stepped as the game does) and check the
// file against the native build's sha256, then run the seeded Bot Battle on the game's own engine
// and compare every tick's state hash and bots hash with the native Mosaic module's.
import { MosaicInstance } from "../engine/mosaic.js";
import { worldRecords, MAP_KEYS } from "../engine/world.js";
import { buildTiles, Stream } from "../engine/engine.js";
import { proveMap } from "./proof-core.js";

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
onmessage = async (e) => {
  const { match, matchMeta, tiles, tilesMeta, worlds, ref, maps } = e.data;
  try {
    const matchModule = await WebAssembly.compile(match), tilesModule = await WebAssembly.compile(tiles);
    const records = worldRecords(worlds);
    for (const key of maps) {
      const r = ref.maps[key];
      const t0 = performance.now();
      const stream = new Stream();
      const gen = buildTiles(new MosaicInstance(tilesModule, tilesMeta), records[r.map], stream);
      let x, last = 0;
      while (!(x = gen.next()).done) if (performance.now() - last > 100) { last = performance.now(); postMessage({ type: "tiles", key, fraction: x.value }); }
      const buildMs = performance.now() - t0;
      const { head, cells } = x.value;
      const file = new Uint8Array(8 + head.length + cells.length);
      new DataView(file.buffer).setUint32(0, head.length, true); new DataView(file.buffer).setUint32(4, cells.length, true);
      file.set(head, 8); file.set(cells, 8 + head.length);
      const sha = hex(await crypto.subtle.digest("SHA-256", file));
      const tilesResult = { build_ms: Math.round(buildMs), bytes: cells.length, sha256: sha, sha256_equal: sha === r.tiles_sha256,
                            stream: stream.hex(), stream_equal: stream.hex() === r.tiles_stream };
      const battle = proveMap(matchModule, matchMeta, records[r.map], { head, cells }, r, ref);
      while (!(x = battle.next()).done) postMessage({ type: "battle", key, ...x.value });
      postMessage({ type: "result", key, tiles: tilesResult, battle: x.value });
    }
    postMessage({ type: "done" });
  } catch (error) { postMessage({ type: "error", message: String(error && error.stack || error) }); }
};
