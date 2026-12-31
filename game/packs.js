// Readers for the arena's asset packs, ported from arena-visual-native.cpp.
// ARVIS001: the visual pack (world maps, cars, guns, hands, beams, flash).
// ARENACT1: the cast pack (characters: textures and 19 poses of draws).
// Every vertex is 12 little-endian f32 words: position 3, normal 3, uv 2, colour 4.

export const VISUAL_NAMES = [
  "world-depot", "world-classic", "car-0", "wreck-0", "car-1", "wreck-1",
  "car-2", "wreck-2", "raider", "projectile-2", "projectile-3", "gun-0",
  "gun-1", "gun-2", "gun-3", "gun-4", "beam-0", "beam-1", "beam-4", "beam-5",
  "hands-0", "hands-1", "hands-2", "hands-3", "hands-4", "flash", "world-annex",
  "world-yard", "world-town", "world-annex2", "world-square",
  "world-highrise", "world-keeps", "world-crucible",
  "flag-red", "flag-blue",          // r232: capture the flag
  "hill-open", "hill-red", "hill-blue", "hill-both", "hill-next",   // r234: King of the Hill
  "pickup-health", "pickup-double", "pickup-speed", "pickup-armour",   // r235: pickups
  "gun-5", "gun-6", "hands-5", "hands-6",   // r239: the Shard Cannon and the Gel Launcher
  "head-big", "gun-7", "hands-7",   // r250: the Energy Katana
                                         // r240: Big Heads (r241: named here too; the r240 page refused the pack)
];
export const CAST_POSES = 19;
export const COSTUMES = 17;

class Reader {
  constructor(buffer) {
    this.buffer = buffer;
    this.view = new DataView(buffer);
    this.position = 0;
  }
  need(count) {
    if (count > this.buffer.byteLength - this.position) throw new Error("pack truncated");
  }
  u32() {
    this.need(4);
    const value = this.view.getUint32(this.position, true);
    this.position += 4;
    return value;
  }
  magic() {
    this.need(8);
    const text = String.fromCharCode(...new Uint8Array(this.buffer, this.position, 8));
    this.position += 8;
    return text;
  }
  // Copies (the pack offsets are not always 4-aligned for typed views).
  f32s(count) {
    this.need(count * 4);
    const out = new Float32Array(count);
    new Uint8Array(out.buffer).set(new Uint8Array(this.buffer, this.position, count * 4));
    this.position += count * 4;
    return out;
  }
  u32s(count) {
    this.need(count * 4);
    const out = new Uint32Array(count);
    new Uint8Array(out.buffer).set(new Uint8Array(this.buffer, this.position, count * 4));
    this.position += count * 4;
    return out;
  }
  bytes(count) {
    this.need(count);
    const out = new Uint8Array(count);
    out.set(new Uint8Array(this.buffer, this.position, count));
    this.position += count;
    return out;
  }
}

function checkGeometry(vertices, indices, vertexCount) {
  for (let i = 0; i < vertices.length; ++i) if (!Number.isFinite(vertices[i])) throw new Error("vertex not finite");
  for (let i = 0; i < indices.length; ++i) if (indices[i] >= vertexCount) throw new Error("index out of range");
}

export function readVisualPack(buffer) {
  const r = new Reader(buffer);
  if (r.magic() !== "ARVIS001") throw new Error("visual pack magic differs");
  const count = r.u32();
  if (count !== VISUAL_NAMES.length) throw new Error("visual pack mesh count differs");
  const meshes = [];
  for (let item = 0; item < count; ++item) {
    const nameBytes = r.bytes(32);
    const end = nameBytes.indexOf(0);
    if (end < 0) throw new Error("mesh name unterminated");
    const name = String.fromCharCode(...nameBytes.subarray(0, end));
    const vertexCount = r.u32(), indexCount = r.u32();
    if (vertexCount < 3 || vertexCount > 100000 || indexCount < 3 || indexCount > 500000
        || indexCount % 3 || name !== VISUAL_NAMES[item]) throw new Error(`mesh ${item} header differs`);
    const vertices = r.f32s(vertexCount * 12);
    const indices = r.u32s(indexCount);
    checkGeometry(vertices, indices, vertexCount);
    meshes.push({ name, vertexCount, indexCount, vertices, indices });
  }
  if (r.position !== buffer.byteLength) throw new Error("visual pack has trailing bytes");
  return meshes;
}

export function readCastPack(buffer) {
  const r = new Reader(buffer);
  if (r.magic() !== "ARENACT1") throw new Error("cast pack magic differs");
  const textureCount = r.u32();
  if (textureCount < 1 || textureCount > 64) throw new Error("cast texture count differs");
  const textures = [];
  for (let i = 0; i < textureCount; ++i) {
    const key = r.u32(), side = r.u32();
    if (!side || side > 4096) throw new Error("cast texture side differs");
    if (textures.some((t) => t.key === key)) throw new Error("duplicate cast texture");
    textures.push({ key, side, rgba: r.bytes(side * side * 4) });
  }
  const poseCount = r.u32();
  if (poseCount !== CAST_POSES) throw new Error("cast pose count differs");
  const poses = [];
  for (let pose = 0; pose < poseCount; ++pose) {
    const drawCount = r.u32();
    if (drawCount < 1 || drawCount > 128) throw new Error("cast draw count differs");
    const draws = [];
    for (let d = 0; d < drawCount; ++d) {
      const textureKey = r.u32(), vertexCount = r.u32(), indexCount = r.u32();
      if (vertexCount < 3 || vertexCount > 100000 || indexCount < 3 || indexCount > 500000
          || indexCount % 3) throw new Error("cast draw header differs");
      if (!textures.some((t) => t.key === textureKey)) throw new Error("cast draw texture missing");
      const vertices = r.f32s(vertexCount * 12);
      const indices = r.u32s(indexCount);
      checkGeometry(vertices, indices, vertexCount);
      draws.push({ textureKey, vertexCount, indexCount, vertices, indices });
    }
    poses.push(draws);
  }
  if (r.position !== buffer.byteLength) throw new Error("cast pack has trailing bytes");
  return { textures, poses };
}

// Bandana, shirt, skin per costume (arena_cast_tint in arena-visual-native.cpp).
export const COSTUME_TINTS = [
  [0xef5023, 0x243e42, 0xbf885e], [0x25d7e2, 0x314976, 0xd3a077],
  [0xffd256, 0x65293c, 0xa97755], [0xa455d4, 0x434d3a, 0x8e593d],
  [0xc22220, 0x3d2929, 0xa27a64],
  [0x3a7bd5, 0x8a6a3a, 0xc8956a], [0x7d8b4a, 0x3f4a2c, 0x9c6b4a], [0xe0e0e0, 0x2d3f5c, 0xe0b08a],
  [0xb83a6e, 0x6b4a6e, 0x8a5a3c], [0x2fb5a8, 0x2b2b30, 0xd9a77e], [0xd98c2b, 0x5a4632, 0xb07850],
  [0x8a7f3a, 0x3c3f4a, 0xc89a72], [0xc0392b, 0x5b3a29, 0xe2b48c], [0x4fa3d1, 0x30363c, 0x9a6a48],
  [0x6abf4b, 0x6b3f5a, 0xd09a70],
  [0xd8282a, 0x9c1f22, 0xbf885e], [0x2f6fe0, 0x1f3f9c, 0xc8956a],
  // r241: the red and blue teams' colour-blind clothing (vermillion and blue), drawn for 15 and 16
  [0xd55e00, 0x8f3f00, 0xbf885e], [0x0072b2, 0x004c77, 0xc8956a],
];

// Integer tint, byte-exact with the native reader: channel * strength / 255, truncated.
export function tintTexture(texture, costume) {
  const accent = texture.key % 4 ? COSTUME_TINTS[costume][texture.key % 4 - 1] : 0xffffff;
  const s = [(accent >> 16) & 255, (accent >> 8) & 255, accent & 255];
  const src = texture.rgba, out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i += 4) {
    out[i] = ((src[i] * s[0]) / 255) | 0;
    out[i + 1] = ((src[i + 1] * s[1]) / 255) | 0;
    out[i + 2] = ((src[i + 2] * s[2]) / 255) | 0;
    out[i + 3] = src[i + 3];
  }
  return out;
}
