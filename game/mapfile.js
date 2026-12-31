// r244: map records and map files (world records as build_world_pack.py writes them) as objects to
// edit, and back.  The rules -- where a record's parts are, how one is written, what is wrong
// with a map, which map a match may be played on, a box's corners -- are the Mosaic module
// chads-mapfile (windows/arena-native/chads-mapfile.hlir), the one the Windows game runs; its
// header describes the bytes.  This file only turns bytes into the editor's objects and back,
// and the module's numbers into words.
import { MosaicInstance } from "../engine/mosaic.js";
import { shipped } from "./shipped.js";
const files = await shipped("chads-mapfile");
const body = new MosaicInstance(files.module, files.meta);
export const LIMITS = { blocks: 4096, spawns: 4, nameBytes: 31, keyBytes: 15 };
export const FILE_MAGIC = "CHADSMAP";
const NONE = 0xffffffff, HEAD = 116, BLOCK = 56;
const REFUSED = { 1: "map record too short", 2: "a map has four spawns", 3: "map record length", 4: "the map has too much of something",
                  5: "the map lists a block it does not have", 6: "name too long", 7: "not a Chads map file", 8: "unknown base map",
                  9: "the map changes something the editor cannot", 10: "the map has problems", 11: "the map's name is not text", 13: "the map came in the wrong pieces" };

// One run: command words, then bytes at `at`; a view of the output, valid until the next run.
function ask(command, at = 8, ...parts) {
  let to = at;
  for (const p of parts) { if (to + p.length > body.inputCap) return null; body.bytes.set(p, to); to += p.length; body.bytes.fill(0, to, Math.min(body.inputCap, to + 7)); }
  command.forEach((x, i) => (typeof x === "bigint" ? body.data.setBigUint64(8 * i, x, true) : body.data.setFloat64(8 * i, x, true)));
  const r = body.runLength(to);
  if (r.halt) throw new Error(`map rules refused (${r.halt})`);
  return new DataView(body.bytes.buffer, body.outputBase, r.length);
}
const word = (v, k) => Number(v.getBigUint64(8 * k, true));
const refuse = (status) => { throw new Error(REFUSED[status] || `map refused (${status})`); };
const bytesOf = (x) => (x instanceof Uint8Array ? x : new Uint8Array(x));
const text = (u8, from, length) => {
  let end = from;
  while (end < from + length && u8[end]) ++end;
  return new TextDecoder().decode(u8.subarray(from, end));
};

export function parseRecord(record) {
  const u8 = bytesOf(record), v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const answer = ask([1n], 8, u8);
  if (!answer) refuse(4);
  if (word(answer, 0)) refuse(word(answer, 0));
  const [atBlocks, atSolids, atSpawns, atTerrain, atRibbons, atPines, atWater, atVehicles, atOverview] = Array.from({ length: 9 }, (_, i) => word(answer, 1 + i));
  const f = (at, n) => Array.from({ length: n }, (_, i) => v.getFloat64(at + 8 * i, true));
  const rows = (from, to, size, read) => Array.from({ length: (to - from) / size }, (_, i) => read(from + size * i));
  const blocks = rows(atBlocks, atSolids, BLOCK, (at) => {
    const [x0, z0, x1, z1, height, bottom] = f(at, 6);
    return { x0, z0, x1, z1, height, bottom, color: v.getUint32(at + 48, true), solid: u8[at + 52] !== 0, overview: false, listedSolid: false };
  });
  const listed = (from, to, flag) => rows(from, to, 4, (at) => { const b = blocks[v.getUint32(at, true)]; b[flag] = true; return b; });
  const [half, ceiling, minimumY, range] = f(48, 4), resolution = v.getUint32(80, true);
  return {
    key: text(u8, 0, 16), name: text(u8, 16, 32), half, ceiling, minimumY, range, resolution, blocks,
    solidOrder: listed(atSolids, atSpawns, "listedSolid"), spawns: rows(atSpawns, atTerrain, 24, (at) => f(at, 3)),
    terrain: resolution ? Float64Array.from(f(atTerrain, (atRibbons - atTerrain) / 8)) : null,
    ribbons: rows(atRibbons, atPines, 64, (at) => ({ start: f(at, 3), end: f(at + 24, 3), width: v.getFloat64(at + 48, true), color: v.getUint32(at + 56, true) })),
    pines: rows(atPines, atWater, 32, (at) => f(at, 4)), water: rows(atWater, atVehicles, 32, (at) => f(at, 4)),
    vehicles: rows(atVehicles, atOverview, 32, (at) => ({ kind: v.getUint32(at, true), at: f(at + 8, 3) })),
    overviewOrder: listed(atOverview, u8.length, "overview"),
  };
}

// The editor's object as the module's draft: a record whose blocks carry their flags and whose
// lists are the order to keep; and the name's length in bytes.
function draft(map) {
  const blocks = map.blocks, index = new Map(blocks.map((b, i) => [b, i]));
  const order = (list) => (list || []).map((b) => index.get(b) ?? NONE);
  const solids = order(map.solidOrder), overview = order(map.overviewOrder), res = map.terrain ? map.resolution : 0;
  const u8 = new Uint8Array(HEAD + blocks.length * BLOCK + solids.length * 4 + map.spawns.length * 24 + (res ? map.terrain.length * 8 : 0)
    + map.ribbons.length * 64 + map.pines.length * 32 + map.water.length * 32 + map.vehicles.length * 32 + overview.length * 4), v = new DataView(u8.buffer);
  const name = new TextEncoder().encode(map.name);
  u8.set(new TextEncoder().encode(map.key).subarray(0, 15), 0); u8.set(name.subarray(0, 32), 16);
  let at = 48;
  const f = (x) => { v.setFloat64(at, x, true); at += 8; }, w = (x) => { v.setUint32(at, x >>> 0, true); at += 4; };
  [map.half, map.ceiling, map.minimumY, map.range].forEach(f);
  [res, blocks.length, solids.length, map.spawns.length, map.ribbons.length, map.pines.length, map.water.length, map.vehicles.length, overview.length].forEach(w);
  for (const b of blocks) {
    f(b.x0); f(b.z0); f(b.x1); f(b.z1); f(b.height); f(b.bottom); w(b.color);
    u8[at] = b.solid ? 1 : 0; u8[at + 1] = b.listedSolid ? 1 : 0; u8[at + 2] = b.overview ? 1 : 0; at += 4;
  }
  solids.forEach(w);
  for (const s of map.spawns) s.forEach(f);
  if (res) map.terrain.forEach(f);
  for (const r of map.ribbons) { r.start.forEach(f); r.end.forEach(f); f(r.width); w(r.color); at += 4; }
  for (const p of map.pines) p.forEach(f);
  for (const p of map.water) p.forEach(f);
  for (const x of map.vehicles) { w(x.kind); at += 4; x.at.forEach(f); }
  overview.forEach(w);
  return [BigInt(name.length), u8];
}

// The record's bytes: the solid and overview lists keep their order, new blocks follow.
export function encodeRecord(map) {
  const [name, bytes] = draft(map), answer = ask([2n, name], 16, bytes);
  if (!answer) refuse(4);
  if (word(answer, 0)) refuse(word(answer, 0));
  return new Uint8Array(answer.buffer, answer.byteOffset + 8, answer.byteLength - 8).slice();
}

// The ground's height at (x, z): the terrain grid (bilinear) or 0.
export function groundAt(map, x, z) {
  if (!map.terrain) return 0;
  const t = map.terrain;
  return ask([4n, BigInt(map.resolution), map.half, x, z], 40, new Uint8Array(t.buffer, t.byteOffset, t.byteLength)).getFloat64(8, true);
}

const problemWords = (answer, blocks) => Array.from({ length: word(answer, 1) }, (_, i) => {
  const kind = word(answer, 2 + 3 * i), n = word(answer, 3 + 3 * i), other = word(answer, 4 + 3 * i);
  return kind === 1 ? `At most ${LIMITS.blocks} blocks (this map has ${n}).` : kind === 2 ? "The map needs a name." : kind === 3 ? "The name is too long."
    : kind === 4 ? `Block ${n} has a value that is not a number.` : kind === 5 ? `Block ${n} has no area.` : kind === 6 ? `Block ${n}: its top is not above its bottom.`
    : kind === 7 ? `Spawn ${n} is outside the map.` : kind === 8 ? `Spawn ${n} stands inside block ${other}.` : kind === 9 ? `Spawn ${n} has a value that is not a number.`
    : `The map is too big: ${n} bytes, at most 200000 (fewer blocks).`;
});
// What would stop the game taking the map, in words ([] when none).
export function problems(map) {
  const [name, bytes] = draft(map), answer = ask([3n, name], 16, bytes);
  if (!answer || word(answer, 0) === 4) return [`At most ${LIMITS.blocks} blocks (this map has ${map.blocks.length}).`];
  if (word(answer, 0)) refuse(word(answer, 0));
  return problemWords(answer);
}
// Whether a match can be played on this record, made from that base map's: [] or what is wrong.
export function refusals(baseRecord, record) {
  const base = bytesOf(baseRecord), edited = bytesOf(record);
  const answer = ask([6n, BigInt(base.length)], 16, base, new Uint8Array(-base.length & 7), edited);
  if (!answer) return [REFUSED[4]];
  const status = word(answer, 0);
  return status === 0 ? [] : status === 10 ? problemWords(answer) : [REFUSED[status]];
}

export function fileBytes(base, record) {
  const answer = ask([7n, BigInt(base)], 16, bytesOf(record));
  if (!answer) refuse(4);
  if (word(answer, 0)) refuse(word(answer, 0));
  return new Uint8Array(answer.buffer, answer.byteOffset + 8, answer.byteLength - 8).slice();
}
export function readFile(bytes) {
  const u8 = bytesOf(bytes), answer = ask([5n], 8, u8);
  if (!answer) refuse(7);
  if (word(answer, 0)) refuse(word(answer, 0));
  return { base: word(answer, 1), record: u8.slice(12) };
}
// A LAN host's map on its way to a player: the file in pieces, each the payload of a frame of kind
// 4 (engine/wire.js FRAME_MAP), and the file put together again. take(): the whole file when the
// last piece is in, else null; throws when a piece cannot be taken.
export function pieces(file) {
  const u8 = bytesOf(file), out = [];
  for (let k = 0; ; ++k) {
    const answer = ask([9n, BigInt(u8.length), BigInt(k)], 24);
    if (word(answer, 0)) return out;
    const at = word(answer, 1), length = word(answer, 2), p = new Uint8Array(8 + length), v = new DataView(p.buffer);
    v.setUint32(0, u8.length, true); v.setUint32(4, at, true); p.set(u8.subarray(at, at + length), 8);
    out.push(p);
  }
}
export class Arrival {
  constructor() { this.held = 0; this.total = 0; this.file = null; }
  get part() { return this.total > 0 && this.held < this.total; }      // begun, not whole
  take(payload, late) {
    if (payload.length < 8) refuse(13);
    const v = new DataView(payload.buffer, payload.byteOffset, payload.length), total = v.getUint32(0, true), at = v.getUint32(4, true);
    const answer = ask([10, this.held, this.total, late ? 1 : 0, payload.length - 8, at, total].map(BigInt), 56);
    if (word(answer, 0)) refuse(word(answer, 0));
    if (!this.file) { this.file = new Uint8Array(total); this.total = total; }
    this.file.set(payload.subarray(8), at); this.held = word(answer, 1);
    return word(answer, 2) ? this.file : null;
  }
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

// The world mesh of an edited map: its drawn blocks as boxes, in block order, then the base map's
// mesh after its own boxes (its landscape and dressing, unchanged). Hidden blocks (colour
// 0x5a5a5a: a prop's solid part, drawn by the dressing) are not drawn.
export const HIDDEN = 0x5a5a5a;
export function boxMesh(blocks) {
  const vertices = new Float32Array(blocks.length * 24 * 12), indices = new Uint32Array(blocks.length * 36), some = new Uint8Array(256 * BLOCK), v = new DataView(some.buffer);
  for (let from = 0; from < blocks.length; from += 256) {
    const n = Math.min(256, blocks.length - from);
    for (let i = 0; i < n; ++i) {
      const b = blocks[from + i], at = BLOCK * i;
      [b.x0, b.z0, b.x1, b.z1, b.height, b.bottom].forEach((x, k) => v.setFloat64(at + 8 * k, x, true));
      v.setUint32(at + 48, b.color >>> 0, true);
    }
    const answer = ask([8n, BigInt(n), BigInt(from * 24)], 24, some.subarray(0, n * BLOCK));
    new Uint8Array(vertices.buffer, from * 1152).set(new Uint8Array(answer.buffer, answer.byteOffset + 8, n * 1152));
    new Uint8Array(indices.buffer, from * 144).set(new Uint8Array(answer.buffer, answer.byteOffset + 8 + n * 1152, n * 144));
  }
  return { vertices, indices };
}
const drawn = (blocks) => blocks.filter((b) => b.color !== HIDDEN);
export function worldMesh(baseMesh, baseMap, map) {
  const kept = drawn(baseMap.blocks).length, boxes = boxMesh(drawn(map.blocks));
  const tailVertices = baseMesh.vertices.subarray(kept * 288), tailIndices = baseMesh.indices.subarray(kept * 36);
  const shift = boxes.vertices.length / 12 - kept * 24;
  const vertices = new Float32Array(boxes.vertices.length + tailVertices.length);
  vertices.set(boxes.vertices); vertices.set(tailVertices, boxes.vertices.length);
  const indices = new Uint32Array(boxes.indices.length + tailIndices.length);
  indices.set(boxes.indices);
  for (let i = 0; i < tailIndices.length; ++i) indices[boxes.indices.length + i] = tailIndices[i] + shift;
  return { name: baseMesh.name, vertexCount: vertices.length / 12, indexCount: indices.length, vertices, indices };
}
