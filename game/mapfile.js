// r242: a map record (one world of arena-worlds.pack, as build_world_pack.py writes it and
// world-geo.hlir's geo_load reads it) as an object to edit, and back to the same bytes.
//   header  16 key, 32 name, half, ceiling, minimum y, shot range (f64), then nine u32 counts:
//           terrain resolution, blocks, solids, spawns (4), ribbons, pines, water, vehicles, overview
//   blocks  x0 z0 x1 z1 height bottom (f64), colour u32, solid u8, 3 pad       56 bytes each
//           (height is the top's y: a block stands from bottom to height; a few shipped
//           decorations, never solid, have them the other way round)
//   solids  block index u32;  spawns x z yaw f64;  terrain (res + 1)^2 heights f64
//   ribbons start, end (x y z), width f64 + colour u32 + 4 pad;  pines x z bottom radius;
//   water x z surface radius;  vehicles kind u32 + 4 pad, x z yaw
//   overview block index u32 (the HUD map's boxes)
// A file of the editor is "CHADSMAP", the base map's number (u32) and the record.
export const LIMITS = { blocks: 4096, spawns: 4, nameBytes: 31, keyBytes: 15 };
export const FILE_MAGIC = "CHADSMAP";

const text = (u8, from, length) => {
  let end = from;
  while (end < from + length && u8[end]) ++end;
  return new TextDecoder().decode(u8.subarray(from, end));
};

export function parseRecord(record) {
  const u8 = record instanceof Uint8Array ? record : new Uint8Array(record);
  const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (u8.length < 116) throw new Error("map record too short");
  const c = [];
  for (let i = 0; i < 9; ++i) c.push(v.getUint32(80 + 4 * i, true));
  const [res, nBlocks, nSolids, nSpawns, nRibbons, nPines, nWater, nVehicles, nOverview] = c;
  if (nSpawns !== 4) throw new Error("a map has four spawns");
  const map = {
    key: text(u8, 0, 16), name: text(u8, 16, 32),
    half: v.getFloat64(48, true), ceiling: v.getFloat64(56, true), minimumY: v.getFloat64(64, true), range: v.getFloat64(72, true),
    resolution: res, blocks: [], spawns: [], terrain: null, ribbons: [], pines: [], water: [], vehicles: [],
  };
  let at = 116;
  const f = () => { const x = v.getFloat64(at, true); at += 8; return x; };
  const u = () => { const x = v.getUint32(at, true); at += 4; return x; };
  for (let i = 0; i < nBlocks; ++i) {
    const b = { x0: f(), z0: f(), x1: f(), z1: f(), height: f(), bottom: f(), color: u(), solid: false, overview: false };
    b.solid = u8[at] !== 0; at += 4;
    map.blocks.push(b);
  }
  // solids: what the game collides with (Depot lists one block not flagged solid); kept in order
  map.blocks.forEach((b) => { b.listedSolid = false; });
  map.solidOrder = [];
  for (let i = 0; i < nSolids; ++i) { const k = u(); map.solidOrder.push(map.blocks[k]); if (map.blocks[k]) map.blocks[k].listedSolid = true; }
  for (let i = 0; i < nSpawns; ++i) map.spawns.push([f(), f(), f()]);
  if (res) { map.terrain = new Float64Array((res + 1) ** 2); for (let i = 0; i < map.terrain.length; ++i) map.terrain[i] = f(); }
  for (let i = 0; i < nRibbons; ++i) { const r = [f(), f(), f(), f(), f(), f(), f()]; const color = u(); at += 4; map.ribbons.push({ start: r.slice(0, 3), end: r.slice(3, 6), width: r[6], color }); }
  for (let i = 0; i < nPines; ++i) map.pines.push([f(), f(), f(), f()]);
  for (let i = 0; i < nWater; ++i) map.water.push([f(), f(), f(), f()]);
  for (let i = 0; i < nVehicles; ++i) { const kind = u(); at += 4; map.vehicles.push({ kind, at: [f(), f(), f()] }); }
  map.overviewOrder = [];
  for (let i = 0; i < nOverview; ++i) { const k = u(); map.overviewOrder.push(map.blocks[k]); if (map.blocks[k]) map.blocks[k].overview = true; }
  if (at !== u8.length) throw new Error("map record length");
  return map;
}

// The record's bytes. Solids: the blocks listed solid (their order kept); overview: the blocks
// on the HUD map, in the base map's order then the new ones in block order.
export function encodeRecord(map) {
  const blocks = map.blocks;
  const index = new Map(blocks.map((b, i) => [b, i]));
  const solids = (map.solidOrder || []).filter((b) => index.has(b) && b.listedSolid).map((b) => index.get(b));
  const solidSeen = new Set(solids);
  blocks.forEach((b, i) => { if (b.listedSolid && !solidSeen.has(i)) solids.push(i); });
  const overview = (map.overviewOrder || []).filter((b) => index.has(b) && b.overview).map((b) => index.get(b));
  const seen = new Set(overview);
  blocks.forEach((b, i) => { if (b.overview && !seen.has(i)) overview.push(i); });
  const res = map.terrain ? map.resolution : 0;
  const size = 116 + blocks.length * 56 + solids.length * 4 + map.spawns.length * 24 + (res ? (res + 1) ** 2 * 8 : 0)
    + map.ribbons.length * 64 + map.pines.length * 32 + map.water.length * 32 + map.vehicles.length * 32 + overview.length * 4;
  const u8 = new Uint8Array(size), v = new DataView(u8.buffer);
  const put = (s, from, length) => { const b = new TextEncoder().encode(s); if (b.length >= length) throw new Error("name too long"); u8.set(b, from); };
  put(map.key, 0, 16); put(map.name, 16, 32);
  v.setFloat64(48, map.half, true); v.setFloat64(56, map.ceiling, true); v.setFloat64(64, map.minimumY, true); v.setFloat64(72, map.range, true);
  [res, blocks.length, solids.length, map.spawns.length, map.ribbons.length, map.pines.length, map.water.length, map.vehicles.length, overview.length]
    .forEach((n, i) => v.setUint32(80 + 4 * i, n, true));
  let at = 116;
  const f = (x) => { v.setFloat64(at, x, true); at += 8; };
  const w = (x) => { v.setUint32(at, x >>> 0, true); at += 4; };
  for (const b of blocks) { f(b.x0); f(b.z0); f(b.x1); f(b.z1); f(b.height); f(b.bottom); w(b.color); u8[at] = b.solid ? 1 : 0; at += 4; }
  for (const i of solids) w(i);
  for (const s of map.spawns) { f(s[0]); f(s[1]); f(s[2]); }
  if (res) for (const h of map.terrain) f(h);
  for (const r of map.ribbons) { r.start.forEach(f); r.end.forEach(f); f(r.width); w(r.color); at += 4; }
  for (const p of map.pines) p.forEach(f);
  for (const p of map.water) p.forEach(f);
  for (const x of map.vehicles) { w(x.kind); at += 4; x.at.forEach(f); }
  for (const i of overview) w(i);
  return u8;
}

// The ground's height at (x, z): the terrain grid (bilinear) or 0.
export function groundAt(map, x, z) {
  if (!map.terrain) return 0;
  const n = map.resolution, step = (2 * map.half) / n;
  const gx = Math.min(n - 1e-9, Math.max(0, (x + map.half) / step)), gz = Math.min(n - 1e-9, Math.max(0, (z + map.half) / step));
  const i = Math.floor(gx), j = Math.floor(gz), fx = gx - i, fz = gz - j, at = (a, b) => map.terrain[b * (n + 1) + a];
  return (at(i, j) * (1 - fx) + at(i + 1, j) * fx) * (1 - fz) + (at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx) * fz;
}

// What would stop the game taking the map, in words ([] when none).
export function problems(map) {
  const out = [];
  if (map.blocks.length > LIMITS.blocks) out.push(`At most ${LIMITS.blocks} blocks (this map has ${map.blocks.length}).`);
  if (!map.name.trim()) out.push("The map needs a name.");
  if (new TextEncoder().encode(map.name).length > LIMITS.nameBytes) out.push("The name is too long.");
  map.blocks.forEach((b, i) => {
    if (![b.x0, b.z0, b.x1, b.z1, b.height, b.bottom].every(Number.isFinite)) out.push(`Block ${i + 1} has a value that is not a number.`);
    else if (!(b.x1 > b.x0 && b.z1 > b.z0)) out.push(`Block ${i + 1} has no area.`);
    else if (b.listedSolid && !(b.height > b.bottom)) out.push(`Block ${i + 1}: its top is not above its bottom.`);
  });
  map.spawns.forEach((s, i) => {      // x, z, yaw
    if (Math.abs(s[0]) > map.half - 1 || Math.abs(s[1]) > map.half - 1) out.push(`Spawn ${i + 1} is outside the map.`);
    const ground = groundAt(map, s[0], s[1]);
    const inside = map.blocks.find((b) => b.listedSolid && s[0] > b.x0 && s[0] < b.x1 && s[1] > b.z0 && s[1] < b.z1 && b.bottom <= ground + 0.5 && b.height > ground + 1.0);
    if (inside) out.push(`Spawn ${i + 1} stands inside block ${map.blocks.indexOf(inside) + 1}.`);
  });
  return out;
}

export function fileBytes(base, record) {
  const out = new Uint8Array(12 + record.length), v = new DataView(out.buffer);
  out.set(new TextEncoder().encode(FILE_MAGIC), 0); v.setUint32(8, base, true); out.set(record, 12);
  return out;
}
export function readFile(bytes) {
  const u8 = new Uint8Array(bytes);
  if (u8.length < 12 + 116 || new TextDecoder().decode(u8.subarray(0, 8)) !== FILE_MAGIC) throw new Error("not a Chads map file");
  const base = new DataView(u8.buffer, u8.byteOffset).getUint32(8, true);
  if (base > 9) throw new Error("unknown base map");
  const record = u8.slice(12);
  parseRecord(record);
  return { base, record };
}
// A world pack with one record in place of the base map's (what the match worker reads).
export function packWith(records, base, record) {
  const all = records.map((r, i) => (i === base ? record : r));
  const size = 12 + all.reduce((n, r) => n + r.length, 0), out = new Uint8Array(size), v = new DataView(out.buffer);
  out.set(new TextEncoder().encode("ARWORL01"), 0); v.setUint32(8, all.length, true);
  let at = 12;
  for (const r of all) { out.set(r, at); at += r.length; }
  return out;
}

// The world mesh of an edited map (arena_view.world_mesh: its drawn blocks as boxes, in block
// order, then the landscape and the dressing). Hidden blocks (colour 0x5a5a5a: a prop's solid
// part, drawn by the dressing) are not drawn. The edited blocks' boxes, then the base map's mesh
// after its own boxes (its landscape and dressing, unchanged).
export const HIDDEN = 0x5a5a5a;
const FACES = [[[0, 4, 6, 2], [-1, 0, 0]], [[1, 3, 7, 5], [1, 0, 0]], [[0, 1, 5, 4], [0, -1, 0]],
               [[2, 6, 7, 3], [0, 1, 0]], [[0, 2, 3, 1], [0, 0, -1]], [[4, 5, 7, 6], [0, 0, 1]]];
const UV = [[0, 0], [0, 1], [1, 1], [1, 0]];
export function boxMesh(blocks) {       // arena_view.box_mesh
  const vertices = new Float32Array(blocks.length * 24 * 12), indices = new Uint32Array(blocks.length * 36);
  let v = 0, n = 0;
  for (const b of blocks) {
    const color = [((b.color >> 16) & 255) / 255, ((b.color >> 8) & 255) / 255, (b.color & 255) / 255];
    for (const [face, normal] of FACES) {
      const start = v / 12;
      face.forEach((i, k) => {
        vertices.set([i & 1 ? b.x1 : b.x0, i & 2 ? b.height : b.bottom, i & 4 ? b.z1 : b.z0, ...normal, ...UV[k], ...color, 0], v);
        v += 12;
      });
      for (const i of [0, 1, 2, 0, 2, 3]) indices[n++] = start + i;
    }
  }
  return { vertices, indices };
}
// How many of the base mesh's first boxes are its record's drawn blocks (in order).
function boxesOf(mesh, blocks) {
  const v = mesh.vertices, f = Math.fround;
  let chunk = 0;
  for (const b of blocks) {
    const at = chunk * 288;
    if (at + 288 > v.length) break;
    if (v[at] === f(b.x0) && v[at + 1] === f(b.bottom) && v[at + 2] === f(b.z0) && v[at + 3] === -1
        && v[at + 24] === f(b.x0) && v[at + 25] === f(b.height) && v[at + 26] === f(b.z1)) ++chunk;
  }
  return chunk;
}
export function worldMesh(baseMesh, baseMap, map) {
  const kept = boxesOf(baseMesh, baseMap.blocks);
  const boxes = boxMesh(map.blocks.filter((b) => b.color !== HIDDEN));
  const tailVertices = baseMesh.vertices.subarray(kept * 288), tailIndices = baseMesh.indices.subarray(kept * 36);
  const shift = boxes.vertices.length / 12 - kept * 24;
  const vertices = new Float32Array(boxes.vertices.length + tailVertices.length);
  vertices.set(boxes.vertices); vertices.set(tailVertices, boxes.vertices.length);
  const indices = new Uint32Array(boxes.indices.length + tailIndices.length);
  indices.set(boxes.indices);
  for (let i = 0; i < tailIndices.length; ++i) indices[boxes.indices.length + i] = tailIndices[i] + shift;
  return { name: baseMesh.name, vertexCount: vertices.length / 12, indexCount: indices.length, vertices, indices };
}
