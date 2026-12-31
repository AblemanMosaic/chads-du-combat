// The world pack (ARWORL01, read as check_world_geo.records does), the HUD map
// (arena_world_hud_map), and the wire snapshot (ArenaWireSnapshot, 10,232 bytes) a seat sees,
// built from the Mosaic match's ArenaMatchFrame exactly as arena_match_snapshot_json writes it
// and arena_snapshot_decode_json reads it back (fixed-point fields rounded as std::to_chars does).

export const MAP_KEYS = ["depot", "classic", "annex", "yard", "town", "annex2", "square", "highrise", "keeps", "crucible"];
export const MAP_TITLES = ["Depot", "Classic", "Market Annex", "Signal Yard", "Town", "Annex II", "Square", "High Rise", "Twin Keeps", "The Crucible"];
export const PLAYERS = 20;
export const FRAME_BYTES = 11016;
// r239: the engine keeps, after the frame, each seat's magazine of the weapon it holds (command
// 85, 20 int32): the Shard Cannon's and the Gel Launcher's are not in the gun record.
export const AMMO_BYTES = 80;
export const WIRE_BYTES = 10232;

export function worldRecords(buffer) {
  const u8 = new Uint8Array(buffer);
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const magic = String.fromCharCode(...u8.subarray(0, 8));
  if (magic !== "ARWORL01") throw new Error("not a world pack");
  const n = view.getUint32(8, true);
  let at = 12;
  const out = [];
  for (let k = 0; k < n; ++k) {
    const start = at;
    const c = [];
    for (let i = 0; i < 9; ++i) c.push(view.getUint32(at + 80 + 4 * i, true));
    const terrain = c[0] ? (c[0] + 1) ** 2 : 0;
    at += 116 + c[1] * 56 + c[2] * 4 + c[3] * 24 + terrain * 8 + c[4] * 64 + c[5] * 32 + c[6] * 32 + c[7] * 32 + c[8] * 4;
    out.push(u8.slice(start, at));
  }
  if (at !== u8.length) throw new Error("world pack length");
  return out;
}

// arena_world_hud_map: name, half size, spawns (x, z), the first 8 ribbons as roads, overview boxes.
export function hudMap(record) {
  const v = new DataView(record.buffer, record.byteOffset, record.byteLength);
  const c = [];
  for (let i = 0; i < 9; ++i) c.push(v.getUint32(80 + 4 * i, true));
  let nameEnd = 16;
  while (nameEnd < 48 && record[nameEnd]) ++nameEnd;
  const name = new TextDecoder().decode(record.subarray(16, nameEnd));
  const half = v.getFloat64(48, true);
  let at = 116;
  const blocksAt = at; at += c[1] * 56;
  at += c[2] * 4;
  const spawnsAt = at; at += c[3] * 24;
  at += (c[0] ? (c[0] + 1) ** 2 : 0) * 8;
  const ribbonsAt = at; at += c[4] * 64;
  at += c[5] * 32 + c[6] * 32 + c[7] * 32;
  const overviewAt = at;
  const spawns = [], roads = [], boxes = [];
  for (let i = 0; i < c[3]; ++i) spawns.push([v.getFloat64(spawnsAt + 24 * i, true), v.getFloat64(spawnsAt + 24 * i + 8, true)]);
  for (let i = 0; i < Math.min(c[4], 8); ++i) {
    const r = ribbonsAt + 64 * i;
    roads.push([v.getFloat64(r, true), v.getFloat64(r + 16, true), v.getFloat64(r + 24, true), v.getFloat64(r + 40, true)]);
  }
  for (let i = 0; i < c[8]; ++i) {
    const b = blocksAt + 56 * v.getUint32(overviewAt + 4 * i, true);
    boxes.push([v.getFloat64(b, true), v.getFloat64(b + 8, true), v.getFloat64(b + 16, true), v.getFloat64(b + 24, true)]);
  }
  return { name, half, spawns, roads, boxes };
}

// std::to_chars(fixed, digits) then from_chars: the decimal correctly rounded, ties to even
// (a tie exists only when x * 2^(digits+1) is an odd integer).
export function fixed(x, digits) {
  const r = fixedValue(x, digits);
  // to_chars keeps the sign of a negative number that rounds to zero ("-0.0000"), and of -0.
  return r === 0 && (x < 0 || Object.is(x, -0)) ? -0 : r;
}
function fixedValue(x, digits) {
  if (!Number.isFinite(x)) return NaN;
  const scaled = x * 2 ** (digits + 1);
  if (Number.isInteger(scaled) && Math.abs(scaled) % 2 === 1 && Math.abs(x) < 1e15) {
    const p = 10 ** digits, k = Math.floor(x * p);   // exact: x * p is k + 1/2
    const n = k % 2 === 0 ? k : k + 1;
    const sign = n < 0 ? "-" : "";
    const s = String(Math.abs(n)).padStart(digits + 1, "0");
    return Number(sign + s.slice(0, s.length - digits) + "." + s.slice(s.length - digits));
  }
  return Number(x.toFixed(digits));
}

const LIFETIME = (kind) => (kind === 2 ? 1.60 : kind === 3 ? 1.40 : kind === 5 ? 0.90 : kind === 6 ? 2.00
  : kind === 7 ? 1.40 : kind === 8 ? 0.90 : kind === 9 ? 1.60 : 1.85);   // r238: 5, 6; r239: 7..9

// frame: Uint8Array(11016) (command 66); smoke: Uint8Array of 20-byte records (command 67);
// bots: the bots mask (command 70). Returns the ArenaWireSnapshot bytes, or null where the JSON
// would be invalid (arena_match_snapshot_json's -2).
// r232: rules (the engine's, command 84; null for a match without options) puts the options in
// word 10228 and the red and blue flags in the spare words of rows 0 and 1, as
// arena-snapshot-native.cpp packs them: state | carrier << 2 | x << 7 | z << 19 (quarter metres
// from -512) and the height (twentieths of a metre from -100).
const grid = (value, from, scale, most) => { const cell = Math.floor((value - from) * scale + 0.5); return !(cell >= 0) ? 0 : cell > most ? most : cell; };
export function packFlag(state, carrier, x, z) {
  return ((state & 3) | (carrier & 31) << 2 | grid(x, -512, 4, 4095) << 7 | grid(z, -512, 4, 4095) << 19) >>> 0;
}
export function flagOf(wire, team) {
  const w = wire instanceof DataView ? wire : new DataView(wire), p = w.getUint32(64 + 128 * team + 44, true);
  return { state: p & 3, carrier: (p >>> 2) & 31, x: ((p >>> 7) & 4095) / 4 - 512, z: ((p >>> 19) & 4095) / 4 - 512,
           y: w.getUint32(64 + 128 * team + 124, true) / 20 - 100 };
}
// r246: a snapshot's match series: three bits of rounds won per seat (free for all) or for red and
// blue, from bit 60 the length (1 best of three, 2 of five), bit 62 it is won.  0n: no series.
const SERIES_AT = 64 + 128 * 19 + 44;
export const seriesOf = (w) => (w.getUint32(10228, true) & 32 ? BigInt(w.getUint32(SERIES_AT, true)) | BigInt(w.getUint32(SERIES_AT + 80, true)) << 32n : 0n);
export function wireSnapshot(frame, smoke, smokeCount, bots, slot, out = new ArrayBuffer(WIRE_BYTES), rules = null) {
  // r239: with the engine's ammo words after the frame when it has them
  const f = new DataView(frame.buffer, frame.byteOffset, frame.length >= FRAME_BYTES + AMMO_BYTES ? FRAME_BYTES + AMMO_BYTES : FRAME_BYTES);
  const s = new DataView(smoke.buffer, smoke.byteOffset, smokeCount * 20);
  const w = new DataView(out);
  new Uint8Array(out).fill(0);
  const now = f.getFloat64(48, true);
  const mapId = f.getUint32(28, true);
  if (mapId > 9) return null;
  w.setUint32(0, mapId, true);
  w.setUint32(4, slot, true);
  w.setUint32(8, f.getUint32(4, true), true);                 // round
  w.setUint32(12, f.getUint32(10064 + 8 * slot, true), true);  // travel press
  w.setInt32(16, f.getInt32(44, true) < 0 ? -1 : f.getInt32(44, true), true);
  w.setInt32(20, f.getInt32(10064 + 8 * slot + 4, true), true);
  const vehicles = f.getUint32(32, true), infantry = f.getUint32(36, true), raiders = f.getUint32(40, true);
  w.setUint32(24, vehicles, true); w.setUint32(28, infantry, true); w.setUint32(32, raiders, true);
  w.setUint32(52, f.getUint32(4432, true), true);              // mode
  w.setInt32(56, f.getInt32(4440, true), true); w.setInt32(60, f.getInt32(4444, true), true);
  for (let i = 0; i < PLAYERS; ++i) {
    const a = 64 + 104 * i, p = 4688 + 72 * i, g = 6128 + 64 * i, o = 64 + 128 * i;
    if (!f.getUint32(a, true)) continue;
    const weapon = f.getInt32(g, true);
    if (weapon < 0 || weapon > 7) return null;   // r239: 5, 6; r250: 7
    const health = f.getInt32(a + 4, true);
    const respawn = health ? 0 : Math.max(0, f.getFloat64(a + 88, true) - now);
    const values = [f.getFloat64(p, true), f.getFloat64(p + 16, true), f.getFloat64(p + 24, true), f.getFloat64(p + 32, true),
                    respawn, f.getFloat64(p + 8, true), f.getFloat64(p + 48, true), f.getFloat64(g + 56, true)];
    for (const x of values) if (!Number.isFinite(x)) return null;
    const since = now - f.getFloat64(g + 40, true);
    w.setUint32(o, 1, true);
    w.setInt32(o + 4, health, true);
    w.setInt32(o + 8, f.getInt32(a + 24, true), true);
    w.setInt32(o + 12, f.getInt32(a + 28, true), true);
    w.setInt32(o + 16, f.getUint32(p + 68, true), true);
    w.setInt32(o + 20, weapon, true);
    w.setInt32(o + 24, weapon <= 4 ? f.getInt32(g + 4 + 4 * weapon, true)
      : f.byteLength >= FRAME_BYTES + AMMO_BYTES ? f.getInt32(FRAME_BYTES + 4 * i, true) : 0, true);
    w.setInt32(o + 28, f.getInt32(a + 12, true), true);
    w.setUint32(o + 32, 0 <= since && since < 0.115 ? 1 : 0, true);
    w.setUint32(o + 36, health > 0 && now < f.getFloat64(a + 80, true) ? 1 : 0, true);
    w.setUint32(o + 40, f.getFloat64(g + 32, true) !== 0 ? 1 : 0, true);
    for (let k = 0; k < 8; ++k) w.setFloat64(o + 48 + 8 * k, values[k], true);
    w.setInt32(o + 112, f.getInt32(4448 + 4 * i, true), true);
    w.setInt32(o + 116, f.getInt32(4528 + 4 * i, true), true);
    w.setInt32(o + 120, f.getInt32(4608 + 4 * i, true), true);
  }
  const vehicle = (a, o) => {
    w.setInt32(o, f.getInt32(a + 20, true), true);
    w.setInt32(o + 4, f.getInt32(a + 8, true), true);
    w.setInt32(o + 8, f.getInt32(a + 16, true), true);
    w.setFloat64(o + 16, fixed(f.getFloat64(a + 40, true), 3), true);
    w.setFloat64(o + 24, fixed(f.getFloat64(a + 48, true), 3), true);
    w.setFloat64(o + 32, fixed(f.getFloat64(a + 56, true), 3), true);
    w.setFloat64(o + 40, f.getFloat64(a + 64, true), true);
    w.setFloat64(o + 48, fixed(f.getFloat64(a + 72, true), 2), true);
  };
  for (let i = 0; i < vehicles; ++i) vehicle(2144 + 104 * i, 2624 + 56 * i);
  for (let i = 0; i < raiders; ++i) vehicle(4120 + 104 * i, 3240 + 56 * i);
  for (let i = 0; i < infantry; ++i) {
    const a = 3288 + 104 * i, o = 3408 + 48 * i;
    w.setInt32(o, f.getInt32(a + 4, true), true);
    w.setInt32(o + 4, f.getInt32(a + 32, true), true);
    w.setFloat64(o + 8, fixed(f.getFloat64(a + 40, true), 3), true);
    w.setFloat64(o + 16, fixed(f.getFloat64(a + 48, true), 3), true);
    w.setFloat64(o + 24, fixed(f.getFloat64(a + 56, true), 3), true);
    w.setFloat64(o + 32, f.getFloat64(a + 64, true), true);
    let phase = fixed(f.getFloat64(10224 + 72 * i, true), 5);
    if (phase === 1) phase = 0;
    w.setFloat64(o + 40, phase, true);
  }
  const frameNo = f.getUint32(0, true);
  w.setUint32(36, smokeCount, true);
  for (let i = 0; i < smokeCount; ++i) {
    const r = 20 * i, o = 3792 + 20 * i;
    const born = s.getUint32(r, true);
    w.setUint32(o, (born * 4 + s.getUint32(r + 4, true)) >>> 0, true);
    w.setInt32(o + 4, s.getInt32(r + 8, true), true);
    w.setInt32(o + 8, s.getInt32(r + 12, true), true);
    w.setInt32(o + 12, s.getInt32(r + 16, true), true);
    w.setInt32(o + 16, frameNo - born, true);
  }
  let n = 0;
  const effects = f.getUint32(12, true);
  for (let i = 0; i < effects && n < 16; ++i) {
    const e = 7408 + 64 * i;
    if (f.getFloat64(e + 8, true) <= now) continue;
    const o = 7792 + 56 * n++;
    w.setInt32(o, f.getUint32(e, true), true);
    for (let k = 0; k < 6; ++k) w.setFloat64(o + 8 + 8 * k, f.getFloat64(e + 16 + 8 * k, true), true);
  }
  w.setUint32(40, n, true);
  const projectiles = f.getUint32(16, true);
  for (let i = 0; i < projectiles; ++i) {
    const e = 8432 + 72 * i, o = 8688 + 64 * i;
    const kind = f.getUint32(e + 8, true);
    w.setInt32(o, f.getInt32(e, true), true);
    w.setInt32(o + 4, kind, true);
    for (let k = 0; k < 6; ++k) w.setFloat64(o + 8 + 8 * k, fixed(f.getFloat64(e + 16 + 8 * k, true), 3), true);
    const fuse = kind === 2 ? 2.25 : kind === 5 ? 3.0 : 2.35;   // r238: 5, the energy orb
    w.setFloat64(o + 56, fixed(Math.min(fuse, Math.max(0, f.getFloat64(e + 64, true) - now)), 3), true);
  }
  w.setUint32(44, projectiles, true);
  n = 0;
  const explosions = f.getUint32(20, true);
  for (let i = 0; i < explosions; ++i) {
    const e = 9296 + 64 * i;
    const kind = f.getInt32(e + 4, true), started = f.getFloat64(e + 56, true);
    if (now - started >= LIFETIME(kind)) continue;
    const o = 9456 + 64 * n++;
    w.setInt32(o, f.getInt32(e, true), true);
    w.setInt32(o + 4, kind, true);
    for (let k = 0; k < 6; ++k) w.setFloat64(o + 8 + 8 * k, fixed(f.getFloat64(e + 8 + 8 * k, true), 4), true);
    w.setFloat64(o + 56, fixed(now - started, 3), true);
  }
  w.setUint32(48, n, true);
  w.setUint32(10224, bots >>> 0, true);
  if (rules && rules[0]) {
    // r234: the options a snapshot carries (bits 0..2, 6..13: King of the Hill, the score, time and
    // weapon choices, overtime), and a timed round's seconds left plus one in row 2's flag word
    w.setUint32(10228, rules[0] & 65535, true);   // r235: and 14 Domination, 15 pickups; r237: 3 Elimination; r240: 4 a mutator; r246: 5 a series
    w.setUint32(64 + 128 * 2 + 44, Math.floor(rules[0] / 65536) & 65535, true);
    for (let flag = 0; flag < 2; ++flag) {
      const r = 1 + 5 * flag;
      w.setUint32(64 + 128 * flag + 44, packFlag(rules[r], rules[r + 1], rules[r + 2], rules[r + 4]), true);
      w.setUint32(64 + 128 * flag + 124, grid(rules[r + 3], -100, 20, 65535), true);
    }
    // r235: Domination's point C in row 13, the five pickups in rows 14..18, and each seat's
    // armour | power-up << 7 | seconds << 9 in row 3 + seat / 2 (flag word for even seats, height
    // word for odd)
    if (rules[0] & 49152) {
      for (let item = 0; item < 6; ++item) {
        const r = 11 + 5 * item, o = 64 + 128 * (13 + item);
        w.setUint32(o + 44, packFlag(rules[r], rules[r + 1], rules[r + 2], rules[r + 4]), true);
        w.setUint32(o + 124, grid(rules[r + 3], -100, 20, 65535), true);
      }
      for (let seat = 0; seat < 20; ++seat)
        w.setUint32(64 + 128 * (3 + (seat >> 1)) + (seat & 1 ? 124 : 44), rules[41 + seat] & 16383, true);
    }
    // r246: a match series: its tally (command 84's last word) in row 19's two spare words
    if (rules[0] & 32) { w.setUint32(SERIES_AT, rules[61], true); w.setUint32(SERIES_AT + 80, rules[62], true); }
  }
  return out;
}

// Reading a wire snapshot as plain numbers (for the host's logic, the HUD, sound, smoothing).
export function readPlayers(wire) {
  const w = new DataView(wire);
  const out = [];
  for (let i = 0; i < PLAYERS; ++i) {
    const o = 64 + 128 * i;
    out.push({
      present: w.getUint32(o, true), health: w.getInt32(o + 4, true), kills: w.getInt32(o + 8, true),
      deaths: w.getInt32(o + 12, true), motion: w.getInt32(o + 16, true), weapon: w.getInt32(o + 20, true),
      ammo: w.getInt32(o + 24, true), vehicle: w.getInt32(o + 28, true), shot: w.getUint32(o + 32, true),
      protected: w.getUint32(o + 36, true), reloading: w.getUint32(o + 40, true),
      x: w.getFloat64(o + 48, true), z: w.getFloat64(o + 56, true), yaw: w.getFloat64(o + 64, true),
      pitch: w.getFloat64(o + 72, true), respawn: w.getFloat64(o + 80, true), y: w.getFloat64(o + 88, true),
      phase: w.getFloat64(o + 96, true), fuel: w.getFloat64(o + 104, true),
      shots: w.getInt32(o + 112, true), hits: w.getInt32(o + 116, true), dealt: w.getInt32(o + 120, true),
    });
  }
  return out;
}

export function wireHeader(wire) {
  const w = new DataView(wire);
  return {
    map: w.getUint32(0, true), slot: w.getUint32(4, true), round: w.getUint32(8, true),
    winner: w.getInt32(16, true), vehicles: w.getUint32(24, true), infantry: w.getUint32(28, true),
    raiders: w.getUint32(32, true), smoke: w.getUint32(36, true), effects: w.getUint32(40, true),
    projectiles: w.getUint32(44, true), explosions: w.getUint32(48, true), mode: w.getUint32(52, true),
    teamKills: [w.getInt32(56, true), w.getInt32(60, true)], bots: w.getUint32(10224, true),
  };
}

export const WIRE = { PLAYERS_AT: 64, PLAYER: 128, VEHICLES_AT: 2624, RAIDERS_AT: 3240, VEHICLE: 56,
                      INFANTRY_AT: 3408, INFANTRY: 48, SMOKE_AT: 3792, EFFECTS_AT: 7792, EFFECT: 56,
                      PROJECTILES_AT: 8688, PROJECTILE: 64, EXPLOSIONS_AT: 9456, EXPLOSION: 64, BOTS_AT: 10224 };
