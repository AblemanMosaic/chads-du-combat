// The HUD: what to draw and where is the native game's own Mosaic body, chads-hud-layout.hlir, on
// WASM (byte-identical r003 / JS-target module). This file is arena-hud-compose-native.cpp's
// platform binding in JS: it packs the snapshot, the map and the options into the body's input,
// turns the body's commands into fills (exactly as arena_hud_fill / _fill_alpha / _scope make
// them) and text. Text is rasterised by the browser (canvas 2D, Segoe UI 600 at 17 / 21 px on the
// HUD's shadow colour, scanned into one-pixel spans as arena_hud_text scans GDI's bitmap), so
// glyph pixels differ from GDI's ClearType; fills are the native spans exactly.
// r218: the words of each text line are no longer made here. The Mosaic PLATFORM module
// chads-hud-text (platform/chads-hud-text.hlir; Mosaic compiler r004: constant text as data, and
// declared platform bindings) writes them and calls this file's two platform functions through
// its generated binding layer (engine/chads-hud-text.bindings.js). The JavaScript it replaces
// is tools/reference/hud_line_r217.js.
import { MosaicInstance, loadModule } from "../engine/mosaic.js";
import { WIRE, PLAYERS, WIRE_BYTES, flagOf } from "../engine/world.js";
import { instantiate } from "../engine/chads-hud-text.bindings.js";

const shippedWords = await loadModule("chads-hud-text");
const NAME_AT = 48, LINK_AT = 208, WIRE_AT = 368, COMMANDS_AT = 10600, TEXT_CAP = 160, COMMAND_CAP = 2048;
const utf8 = new TextEncoder(), fromUtf8 = new TextDecoder();
// At most `cap` bytes of text, cut between characters.
function capped(text, cap) {
  let bytes = utf8.encode(text);
  if (bytes.length <= cap) return bytes;
  let end = cap;
  while (end > 0 && (bytes[end] & 0xC0) === 0x80) --end;
  return bytes.subarray(0, end);
}

// The module and its platform. One run a frame: every HUD command in order; the module calls
// target.drawText(index, label) for a text line and target.drawOther(index) for the rest.
export class HudWords {
  constructor() {
    this.target = null;
    this.line = new Uint8Array(512);
    const platform = instantiate(shippedWords.module, {
      hud_text: (index, bytes, cells) => {            // cells: tx_buf, one byte in each 8-byte record
        for (let k = 0; k < bytes; ++k) this.line[k] = cells[8 * k];
        this.target.drawText(index, fromUtf8.decode(this.line.subarray(0, bytes)));
      },
      hud_draw: (index) => this.target.drawOther(index),
    }, { reads: "view" });
    this.body = new MosaicInstance(shippedWords.module, shippedWords.meta, platform.exports);
    this.runs = 0; this.refused = 0;
  }
  // commands: the layout body's output (16 bytes each). Returns { halt, used }.
  run(commands, watchMode, mapName, link, wire, target) {
    ++this.runs;
    if (commands.length > 16 * COMMAND_CAP) { ++this.refused; return { halt: 20, used: 0 }; }
    const b = this.body.bytes, d = this.body.data;
    const name = mapName === null ? null : capped(mapName, TEXT_CAP), linked = capped(link, TEXT_CAP);
    const word = (at, v) => { d.setUint32(at, v, true); d.setUint32(at + 4, 0, true); };
    word(0, commands.length / 16); word(8, watchMode); word(16, name ? 1 : 0);
    word(24, name ? name.length : 0); word(32, linked.length); word(40, 0);
    if (name) b.set(name, NAME_AT);
    b.set(linked, LINK_AT);
    if (wire) b.set(new Uint8Array(wire, 0, WIRE_BYTES), WIRE_AT); else b.fill(0, WIRE_AT, WIRE_AT + WIRE_BYTES);
    b.set(commands, COMMANDS_AT);
    this.target = target;
    const r = this.body.runLength(COMMANDS_AT + commands.length);
    this.target = null;
    if (r.halt) ++this.refused;
    return { halt: r.halt, used: Number(r.used) };
  }
}

const INPUT = 4744, PLAYERS_AT = 24, VEHICLES_AT = 984, INFANTRY_AT = 1512, RAIDERS_AT = 1768,
      SPAWNS_AT = 1864, ROADS_AT = 1928, BOXES_AT = 2184;
const SHADOW = 0x0A1116, CANVAS_W = 1200, CANVAS_H = 675, RASTER_W = 930, RASTER_H = 64;
export const ALPHA_TAG = 0x4D4F5300;

export class Hud {
  constructor(module, meta) {
    this.body = new MosaicInstance(module, meta);
    this.words = new HudWords();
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
    b[0] = (local ? 1 : 0) | (o.header ? 2 : 0) | (o.locked ? 4 : 0) | (o.aligned ? 8 : 0) | (o.scope ? 16 : 0) | (o.touch ? 32 : 0);
    if (!local) return;
    b[1] = slot; b[2] = w.getInt32(16, true) < 0 ? 1 : 0;
    const nv = w.getUint32(24, true), ni = w.getUint32(28, true), nr = w.getUint32(32, true);
    b[3] = nv; b[4] = ni; b[5] = nr;
    b[6] = map.spawns.length; b[7] = map.roads.length; b[8] = map.boxes.length; b[9] = w.getUint32(52, true);
    v.setFloat64(16, map.half, true);
    // r232, capture the flag: the two flags for the minimap, each where it stands or where its
    // carrier is, as 128 + 120 * position / half
    if (w.getUint32(10228, true) & 2) {
      b[10] = 1;
      for (let t = 0; t < 2; ++t) {
        const g = flagOf(wire, t);
        let x = g.x, z = g.z;
        if (g.state === 1 && g.carrier < PLAYERS) { const c = WIRE.PLAYERS_AT + WIRE.PLAYER * g.carrier; x = w.getFloat64(c + 48, true); z = w.getFloat64(c + 56, true); }
        const q = (n) => { const k = Math.floor(128.5 + 120 * n / map.half); return k >= 0 && k <= 255 ? k : k > 255 ? 255 : 0; };   // not a number: 0
        b[11 + 2 * t] = q(x); b[12 + 2 * t] = q(z);
      }
    }
    const A = WIRE.PLAYERS_AT + WIRE.PLAYER * slot;
    const ax = w.getFloat64(A + 48, true), ay = w.getFloat64(A + 88, true), az = w.getFloat64(A + 56, true);
    for (let i = 0; i < PLAYERS; ++i) {
      const p = WIRE.PLAYERS_AT + WIRE.PLAYER * i, at = PLAYERS_AT + 48 * i;
      v.setUint32(at, w.getUint32(p, true), true); v.setInt32(at + 4, w.getInt32(p + 4, true), true);
      v.setInt32(at + 8, w.getInt32(p + 20, true), true); v.setUint32(at + 12, w.getInt32(p + 20, true) === 7 ? w.getUint32(p + 24, true) & 31 : w.getUint32(p + 40, true), true);      // r250: the katana's rush in place of a reload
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

  // arena_hud_compose: returns 0, -1 (refused), -2 (the body refused or a draw failed).
  // r218: the layout body's commands go to the platform module chads-hud-text, which writes each
  // text line and tells this file, command by command and in order, what to draw (drawText,
  // drawOther below are its two platform functions).
  compose(wire, map, o) {
    this.clear();
    this.ops.length = 0;
    if (o.menu) return 0;
    this.pack(wire, map, o);
    this.body.bytes.set(this.input, 0);
    const r = this.body.runLength(INPUT);
    if (r.halt) { this.clear(); return r.halt === 21 || r.halt === 22 || r.halt === 23 ? -1 : -2; }
    this.fuel = Number(r.used);
    if (r.length % 16) return -2;
    this.out = this.body.outputView(r.length);
    this.wire = wire;
    this.failed = false;
    const t = this.words.run(this.out, this.watchMode, map ? String(map.name) : null, String(o.link ?? ""), wire, this);
    this.textFuel = t.used;
    if (t.halt || this.failed) return this.fail();
    return 0;
  }
  command(index) {
    const c = this.out.subarray(16 * index, 16 * index + 16);
    const s16 = (i) => ((c[i] | (c[i + 1] << 8)) << 16) >> 16;
    const x = s16(8), y = s16(10), right = s16(12), low = s16(14);
    this.ops.push([c[0], c[1], x, y, right, low]);
    return { op: c[0], id: c[1], flags: c[2], rgb: c[5] | (c[6] << 8) | (c[7] << 16), x, y, right, low };
  }
  // hud_text(index, bytes): command `index` is a text line and says `label`.
  drawText(index, label) {
    if (this.failed) return;
    const { id, flags, rgb, x, y, right, low } = this.command(index);
    if ((flags & 127) > 2) { this.failed = true; return; }
    const dv = this.wire ? new DataView(this.wire) : null;
    let ok;
    if (id === 8 && dv) {
      const fuel = dv.getFloat64(WIRE.PLAYERS_AT + WIRE.PLAYER * dv.getUint32(4, true) + 104, true);
      const width = Math.max(0, Math.min(66, Math.trunc(66 * fuel / 30)));
      const mid = y + Math.trunc((low - y) / 2), left = right - 68;
      ok = this.text(label, x, y, right - 72, low, rgb, flags & 127, flags >> 7)
        && this.fill(left, mid - 4, left + 66, mid + 5, 0x22292E)
        && (!width || this.fill(left, mid - 4, left + width, mid + 5, width < 17 ? 0xE5484D : 0xFFB455));
    } else ok = this.text(label, x, y, right, low, rgb, flags & 127, flags >> 7);
    if (!ok) this.failed = true;
  }
  // hud_draw(index): command `index` is a fill or the scope.
  drawOther(index) {
    if (this.failed) return;
    const { op, rgb, x, y, right, low } = this.command(index);
    if (op === 1) { if (!this.fill(x, y, right, low, rgb)) this.failed = true; }
    else if (op === 3) this.scope();
    else this.failed = true;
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
