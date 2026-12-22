// The HUD: what to draw and where is the native game's own Mosaic body, chads-hud-layout.hlir, on
// WASM (byte-identical r003 / JS-target module). This file is arena-hud-compose-native.cpp's
// platform binding in JS: it packs the snapshot, the map and the options into the body's input,
// turns the body's commands into fills (exactly as arena_hud_fill / _fill_alpha / _scope make
// them) and text. Text is rasterised by the browser (canvas 2D, Segoe UI 600 at 17 / 21 px on the
// HUD's shadow colour, scanned into one-pixel spans as arena_hud_text scans GDI's bitmap), so
// glyph pixels differ from GDI's ClearType; fills are the native spans exactly.
import { MosaicInstance } from "../engine/mosaic.js";
import { WIRE, PLAYERS, fixed } from "../engine/world.js";

const INPUT = 4744, PLAYERS_AT = 24, VEHICLES_AT = 984, INFANTRY_AT = 1512, RAIDERS_AT = 1768,
      SPAWNS_AT = 1864, ROADS_AT = 1928, BOXES_AT = 2184;
const SHADOW = 0x0A1116, CANVAS_W = 1200, CANVAS_H = 675, RASTER_W = 930, RASTER_H = 64;
const WEAPONS = ["AR-15", "Laser Rifle", "Mace Rocket Launcher", "Frag Grenade", "Sniper Rifle"];
const MAGAZINES = [30, 20, 1, 3, 8];
const VEHICLES = ["Tactical Buggy", "Apex Sports Car", "Tactical Heavy Truck"];
export const ALPHA_TAG = 0x4D4F5300;

export class Hud {
  constructor(module, meta) {
    this.body = new MosaicInstance(module, meta);
    this.input = new Uint8Array(INPUT);
    this.iv = new DataView(this.input.buffer);
    this.spans = [];                    // [y, x, length, rgb, alpha]
    this.raster = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(RASTER_W, RASTER_H) : null;
    this.ctx = this.raster ? this.raster.getContext("2d", { willReadFrequently: true }) : null;
    this.cache = new Map();
    this.watchMode = 0;
    this.ops = [];
    this.fuel = 0;
  }
  clear() { this.spans.length = 0; }
  span(y, x, length, rgb, alpha = 255) { this.spans.push([y, x, length, rgb, alpha]); }
  fill(x, y, right, low, rgb, alpha = 255) {
    if (right <= x || low <= y || low - y > CANVAS_H) return false;
    for (let row = y; row < low; ++row) this.span(row, x, right - x, rgb, alpha);
    return true;
  }
  scope() {
    for (let y = 0; y < CANVAS_H; ++y) {
      const dy = y - (CANVAS_H >> 1);
      if (dy <= -277 || dy >= 277) this.span(y, 0, CANVAS_W, 0x080d11);
      else {
        let width = 0;
        while ((width + 1) * (width + 1) <= 277 * 277 - dy * dy) ++width;
        const left = CANVAS_W / 2 - width, right = CANVAS_W / 2 + width;
        this.span(y, 0, left, 0x080d11);
        this.span(y, right, CANVAS_W - right, 0x080d11);
      }
    }
  }
  text(label, x, y, right, low, rgb, align, large) {
    const width = right - x, height = low - y;
    if (width <= 0 || height <= 0 || width > RASTER_W || height > RASTER_H) return false;
    const key = `${label}\u0001${width}\u0001${height}\u0001${rgb}\u0001${align}\u0001${large}`;
    let runs = this.cache.get(key);
    if (!runs) {
      runs = [];
      const c = this.ctx;
      if (c) {
        c.fillStyle = "#0a1116";
        c.fillRect(0, 0, width, height);
        c.font = `600 ${large ? 21 : 17}px "Segoe UI", system-ui, sans-serif`;
        c.fillStyle = "#" + rgb.toString(16).padStart(6, "0");
        c.textBaseline = "alphabetic";
        const m = c.measureText(label);
        const ascent = m.fontBoundingBoxAscent ?? (large ? 19 : 15), descent = m.fontBoundingBoxDescent ?? (large ? 5 : 4);
        const base = Math.round((height - (ascent + descent)) / 2 + ascent);
        const tx = align === 1 ? Math.round((width - m.width) / 2) : align === 2 ? Math.round(width - m.width) : 0;
        c.save(); c.beginPath(); c.rect(0, 0, width, height); c.clip();
        c.fillText(label, tx, base);
        c.restore();
        const px = c.getImageData(0, 0, width, height).data;
        for (let row = 0; row < height; ++row) {
          let col = 0;
          while (col < width) {
            const at = (row * width + col) * 4;
            const pixel = (px[at] << 16) | (px[at + 1] << 8) | px[at + 2];
            let end = col + 1;
            while (end < width) {
              const b = (row * width + end) * 4;
              if (((px[b] << 16) | (px[b + 1] << 8) | px[b + 2]) !== pixel) break;
              ++end;
            }
            if (pixel !== SHADOW) runs.push([row, col, end - col, pixel]);
            col = end;
          }
        }
      }
      if (this.cache.size > 1024) this.cache.clear();
      this.cache.set(key, runs);
    }
    for (const [row, col, length, pixel] of runs) this.span(y + row, x + col, length, pixel);
    return true;
  }

  pack(wire, map, o) {
    const b = this.input, v = this.iv;
    b.fill(0);
    const w = wire ? new DataView(wire) : null;
    const slot = w ? w.getUint32(4, true) : 0;
    const local = !!(w && map && w.getUint32(WIRE.PLAYERS_AT + WIRE.PLAYER * slot, true));
    b[0] = (local ? 1 : 0) | (o.header ? 2 : 0) | (o.locked ? 4 : 0) | (o.aligned ? 8 : 0) | (o.scope ? 16 : 0);
    if (!local) return;
    b[1] = slot; b[2] = w.getInt32(16, true) < 0 ? 1 : 0;
    const nv = w.getUint32(24, true), ni = w.getUint32(28, true), nr = w.getUint32(32, true);
    b[3] = nv; b[4] = ni; b[5] = nr;
    b[6] = map.spawns.length; b[7] = map.roads.length; b[8] = map.boxes.length; b[9] = w.getUint32(52, true);
    v.setFloat64(16, map.half, true);
    const A = WIRE.PLAYERS_AT + WIRE.PLAYER * slot;
    const ax = w.getFloat64(A + 48, true), ay = w.getFloat64(A + 88, true), az = w.getFloat64(A + 56, true);
    for (let i = 0; i < PLAYERS; ++i) {
      const p = WIRE.PLAYERS_AT + WIRE.PLAYER * i, at = PLAYERS_AT + 48 * i;
      v.setUint32(at, w.getUint32(p, true), true); v.setInt32(at + 4, w.getInt32(p + 4, true), true);
      v.setInt32(at + 8, w.getInt32(p + 20, true), true); v.setUint32(at + 12, w.getUint32(p + 40, true), true);
      v.setInt32(at + 16, w.getInt32(p + 28, true), true); v.setInt32(at + 20, w.getInt32(p + 8, true), true);
      v.setFloat64(at + 24, w.getFloat64(p + 48, true), true); v.setFloat64(at + 32, w.getFloat64(p + 88, true), true);
      v.setFloat64(at + 40, w.getFloat64(p + 56, true), true);
    }
    for (let i = 0; i < nv; ++i) {
      const c = WIRE.VEHICLES_AT + WIRE.VEHICLE * i, at = VEHICLES_AT + 48 * i;
      const x = w.getFloat64(c + 16, true), y = w.getFloat64(c + 24, true), z = w.getFloat64(c + 32, true);
      v.setInt32(at, w.getInt32(c, true), true); v.setInt32(at + 4, w.getInt32(c + 4, true), true); v.setInt32(at + 8, w.getInt32(c + 8, true), true);
      v.setFloat64(at + 16, x, true); v.setFloat64(at + 24, z, true); v.setFloat64(at + 32, w.getFloat64(c + 48, true), true);
      v.setFloat64(at + 40, Math.hypot(ax - x, ay - y, az - z), true);
    }
    for (let i = 0; i < ni; ++i) {
      const c = WIRE.INFANTRY_AT + WIRE.INFANTRY * i, at = INFANTRY_AT + 32 * i;
      const x = w.getFloat64(c + 8, true), z = w.getFloat64(c + 24, true);
      v.setInt32(at, w.getInt32(c, true), true); v.setFloat64(at + 8, x, true); v.setFloat64(at + 16, z, true);
      v.setFloat64(at + 24, Math.hypot(ax - x, az - z), true);
    }
    for (let i = 0; i < nr; ++i) {
      const c = WIRE.RAIDERS_AT + WIRE.VEHICLE * i, at = RAIDERS_AT + 32 * i;
      const x = w.getFloat64(c + 16, true), z = w.getFloat64(c + 32, true);
      v.setInt32(at, w.getInt32(c + 4, true), true); v.setFloat64(at + 8, x, true); v.setFloat64(at + 16, z, true);
      v.setFloat64(at + 24, Math.hypot(ax - x, az - z), true);
    }
    map.spawns.forEach((s, i) => { v.setFloat64(SPAWNS_AT + 16 * i, s[0], true); v.setFloat64(SPAWNS_AT + 16 * i + 8, s[1], true); });
    map.roads.forEach((r, i) => r.forEach((x, k) => v.setFloat64(ROADS_AT + 32 * i + 8 * k, x, true)));
    map.boxes.forEach((r, i) => r.forEach((x, k) => v.setFloat64(BOXES_AT + 32 * i + 8 * k, x, true)));
  }

  line(id, arg, extra, w, map, o) {
    const dv = w ? new DataView(w) : null;
    const slot = dv ? dv.getUint32(4, true) : 0;
    const P = (i) => WIRE.PLAYERS_AT + WIRE.PLAYER * i;
    const me = P(slot);
    const wm = this.watchMode;
    switch (id) {
      case 1: return map ? map.name : "Multiplayer";
      case 2: return o.link;
      case 3: return `Hostiles  ${arg | 0}`;
      case 4: return `Round ${dv.getUint32(8, true)}  ·  ${arg}/4 players`;
      case 5: return `Chad ${(arg | 0) + 1}` + (extra ? (wm ? "  (view)" : "  (you)") : "");
      case 6: return `${dv.getInt32(P(arg % PLAYERS) + 8, true)}/10`;
      case 7: return "Open";
      case 8: return `Base ${slot % 4 + 1}  HP ${dv.getInt32(me + 4, true)}  Jet`;
      case 9: {
        const weapon = arg % 5;
        const ammo = extra === 1 ? "Restocking…" : extra === 2 ? "Reloading…" : `${dv.getInt32(me + 24, true)} / ${MAGAZINES[weapon]}`;
        return `${WEAPONS[weapon]}   ·   ${ammo}`;
      }
      case 10: return "4 Frag Grenade   ·   F Throw   ·   R Restock";
      case 11: return "Right mouse Scope   ·   Wheel Magnify   ·   R Reload";
      case 12: return "1–5 Select weapon   ·   R Reload";
      case 13: {
        const c = WIRE.VEHICLES_AT + WIRE.VEHICLE * (arg % 11);
        const gear = extra ? String(extra | 0) : "R";
        return `${VEHICLES[dv.getInt32(c, true) % 3]}   ·   ${Math.abs(roundEven(dv.getFloat64(c + 48, true))).toFixed(0)} u/s   ·   Gear ${gear}   ·   Armor ${dv.getInt32(c + 4, true)}`;
      }
      case 14: return `E Enter ${VEHICLES[arg % 3]}`;
      case 15: return `Chad ${dv.getInt32(16, true) + 1} wins the round`;
      case 16: return `Respawning at Base ${slot % 4 + 1} in ${fixed(dv.getFloat64(me + 80, true), 1).toFixed(1)}s`;
      case 17: return String(arg + 1);
      default: break;
    }
    if (id >= 18 && id <= 22) {
      if (wm === 1) return id === 22 ? "Esc Menu" : "← → Change bot   ·   SPACE Take control";
      if (wm === 2) return id === 22 ? "Esc Menu   ·   H Highlights"
        : "← → Player   ·   SPACE Pause   ·   ↑ ↓ Speed   ·   , . Skip 10 s   ·   PgUp PgDn 1 min   ·   R Restart";
      if (wm === 3) return id === 22 ? "Esc Menu   ·   Tab Match stats" : "SPACE or Click  Skip the kill cam";
    }
    switch (id) {
      case 18: return "Mouse Aim   ·   Click / F Fire or Throw   ·   1–5 Weapons";
      case 19: return "W/S Move   ·   A/D Strafe   ·   Mouse Aim   ·   Click / F Fire or Throw";
      case 20: return "W/S Move   ·   A/D Turn   ·   Right mouse Aim / Strafe   ·   Left drag Orbit   ·   F Fire";
      case 21: return "W/S Drive   ·   A/D Steer   ·   Shift Boost   ·   E Exit   ·   Wheel Zoom   ·   Esc Menu";
      case 22: return "Space Jump / Hold for jetpack   ·   Shift Sprint   ·   Wheel Zoom   ·   M Mouse lock   ·   Esc Menu";
      case 23: return `Round ${dv.getUint32(8, true)}  ·  ${arg}/${PLAYERS} players`;
      case 24: return `${dv.getInt32(16, true) === 0 ? "Red" : "Blue"} team wins the round`;
      case 25: return arg ? "Blue team" : "Red team";
      case 26: return `${dv.getInt32(56 + 4 * (arg & 1), true)}/50`;
      case 27: return String(dv.getInt32(P(arg % PLAYERS) + 8, true));
      default: return "";
    }
  }

  // arena_hud_compose: returns 0, -1 (refused), -2 (the body refused or a draw failed).
  compose(wire, map, o) {
    this.clear();
    this.ops.length = 0;
    if (o.menu) return 0;
    this.pack(wire, map, o);
    this.body.bytes.set(this.input, 0);
    const r = this.body.runLength(INPUT);
    if (r.halt) { this.clear(); return r.halt === 21 || r.halt === 22 || r.halt === 23 ? -1 : -2; }
    this.fuel = Number(r.used);
    const out = this.body.outputView(r.length);
    if (r.length % 16) return -2;
    const dv = wire ? new DataView(wire) : null;
    for (let at = 0; at < r.length; at += 16) {
      const c = out.subarray(at, at + 16);
      const op = c[0], id = c[1], flags = c[2];
      const rgb = c[5] | (c[6] << 8) | (c[7] << 16);
      const s16 = (i) => ((c[i] | (c[i + 1] << 8)) << 16) >> 16;
      const x = s16(8), y = s16(10), right = s16(12), low = s16(14);
      this.ops.push([op, id, x, y, right, low]);
      let ok = true;
      if (op === 1) ok = this.fill(x, y, right, low, rgb);
      else if (op === 2) {
        if ((flags & 127) > 2) return this.fail();
        const label = this.line(id, c[3], c[4], wire, map, o);
        if (id === 8 && dv) {
          const fuel = dv.getFloat64(WIRE.PLAYERS_AT + WIRE.PLAYER * dv.getUint32(4, true) + 104, true);
          const width = Math.max(0, Math.min(66, Math.trunc(66 * fuel / 30)));
          const mid = y + Math.trunc((low - y) / 2), left = right - 68;
          ok = this.text(label, x, y, right - 72, low, rgb, flags & 127, flags >> 7)
            && this.fill(left, mid - 4, left + 66, mid + 5, 0x22292E)
            && (!width || this.fill(left, mid - 4, left + width, mid + 5, width < 17 ? 0xE5484D : 0xFFB455));
        } else ok = this.text(label, x, y, right, low, rgb, flags & 127, flags >> 7);
      } else if (op === 3) this.scope();
      else ok = false;
      if (!ok) return this.fail();
    }
    return 0;
  }
  fail() { this.clear(); return -2; }

  // The spans as the renderer's instances (clip-space corners, RGBA8), 20 bytes each.
  instances(buffer) {
    const n = this.spans.length;
    if (!buffer || buffer.byteLength < n * 20) buffer = new ArrayBuffer(Math.max(n, 1024) * 20);
    const f = new Float32Array(buffer), b = new Uint8Array(buffer);
    const sx = 2 / CANVAS_W, sy = 2 / CANVAS_H;
    for (let i = 0; i < n; ++i) {
      const [y, x, length, rgb, alpha] = this.spans[i];
      f[i * 5] = sx * x - 1; f[i * 5 + 1] = 1 - sy * y; f[i * 5 + 2] = sx * (x + length) - 1; f[i * 5 + 3] = 1 - sy * (y + 1);
      b[i * 20 + 16] = (rgb >> 16) & 255; b[i * 20 + 17] = (rgb >> 8) & 255; b[i * 20 + 18] = rgb & 255; b[i * 20 + 19] = alpha;
    }
    return { buffer, data: f, count: n };
  }
}

function roundEven(x) {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}
