// r249: fingers on the screen, for phones and tablets. Where the controls are, which finger holds
// which, the stick, how far a slide turns the view, the sniper scope's switch and when a slow
// device gets a softer picture are the Mosaic module chads-touch (windows/arena-native/chads-touch.hlir);
// it answers with a gamepad's readings, which pad.js gives to chads-pad as if a pad were held.
// This file listens to the touch events, hands the fingers over and draws what the module says.
import { MosaicInstance } from "../engine/mosaic.js";
import { shipped } from "./shipped.js";
const files = await shipped("chads-touch");
export const FLAG = { sniper: 1, talk: 2, killcam: 4, noSeat: 8 };
const LEAST_MS = 50;      // a tap counts for at least this long: the match reads the controls 30 times a second
const clamp = (v, low, high) => Math.max(low, Math.min(high, Math.round(v) || 0));

export class Touch {
  // layer: the element over the whole screen, holding one canvas
  constructor(layer) {
    this.layer = layer; this.canvas = layer.querySelector("canvas"); this.ink = this.canvas.getContext("2d");
    this.body = new MosaicInstance(files.module, files.meta);
    this.used = false;      // the player's last act was a touch, not a mouse or a key
    this.runs = 0; this.refused = 0; this.serial = 0; this.drawn = "";
    this.fingers = new Map();      // the browser's identifier -> {num, x, y, since, gone}
    this.forget();
    const take = (e) => { e.preventDefault(); this.see(e.changedTouches, e.type); };
    for (const type of ["touchstart", "touchmove", "touchend", "touchcancel"]) layer.addEventListener(type, take, { passive: false });
    layer.addEventListener("contextmenu", (e) => e.preventDefault());
  }
  see(changed, type) {
    const now = performance.now();
    for (const t of changed) {
      if (type === "touchstart") { this.fingers.set(`${t.identifier}/${++this.serial}`, { id: t.identifier, num: this.serial, x: t.clientX, y: t.clientY, since: now, gone: false }); continue; }
      for (const f of this.fingers.values()) if (f.id === t.identifier && !f.gone) { f.x = t.clientX; f.y = t.clientY; if (type !== "touchmove") f.gone = true; }
    }
  }
  forget() { this.state = new Array(44).fill(0); this.fingers.clear(); }
  show(on) { if (this.layer.hidden === on) { this.layer.hidden = !on; if (!on) this.forget(); this.drawn = ""; } }
  // One run: where {mode, flags, picks}, room {w, h, left, right, top, bottom}, picture {x, y, w}.
  // Answers {reading, dx, dy, pick, line} (reading as pad.js wants it), or null when refused.
  poll({ mode, flags, picks }, room, picture) {
    const now = performance.now(), v = this.body.data, list = [...this.fingers.values()].slice(0, 10);
    const w = clamp(room.w, 200, 8000), h = clamp(room.h, 200, 8000), words = [1, w, h, ...[room.left, room.right, room.top, room.bottom].map((k) => clamp(k, 0, 100)),
      clamp(picture.x, 0, 8000), clamp(picture.y, 0, 8000), clamp(picture.w, 1, 8000), mode, flags, picks, list.length];
    for (let k = 0; k < 10; ++k) words.push(...(list[k] ? [list[k].num, clamp(list[k].x, 0, w), clamp(list[k].y, 0, h)] : [0, 0, 0]));
    words.push(...this.state);
    words.forEach((x, i) => v.setBigUint64(8 * i, BigInt(x), true));
    const done = this.body.runLength(704);
    ++this.runs;
    for (const [key, f] of this.fingers) if (f.gone && now - f.since >= LEAST_MS) this.fingers.delete(key);
    if (done.halt) { ++this.refused; this.forget(); return null; }
    const o = new DataView(this.body.outputView(done.length).slice().buffer), n = (k) => Number(o.getBigUint64(8 * k, true)), i = (k) => Number(o.getBigInt64(8 * k, true));
    this.state = Array.from({ length: 44 }, (_, k) => n(10 + k));
    this.controls = Array.from({ length: n(9) }, (_, k) => ({ kind: n(54 + 5 * k) & 15, held: n(54 + 5 * k) > 15, x: n(55 + 5 * k), y: n(56 + 5 * k), r: n(57 + 5 * k), at: 8 * (58 + 5 * k) }));
    for (const c of this.controls) { c.label = ""; for (let k = 0; k < 8; ++k) { const b = o.getUint8(c.at + k); if (b) c.label += String.fromCharCode(b); } }
    this.draw(w, h);
    return { reading: { buttons: n(0), lx: n(1), ly: n(2), rx: 32768, ry: 32768, lt: n(3), rt: n(4) }, dx: i(5) / 1000, dy: i(6) / 1000, pick: n(7), line: n(8) };
  }
  // How sharp the picture should be (thousandths of a CSS pixel per picture pixel).
  ease(scale, frameUs, scriptUs, sinceMs, rate) {
    const v = this.body.data;
    [2, scale, clamp(frameUs, 0, 1e7), clamp(scriptUs, 0, 1e7), Math.max(0, Math.round(sinceMs)), rate].forEach((x, k) => v.setBigUint64(8 * k, BigInt(x), true));
    const done = this.body.runLength(48);
    if (done.halt) { ++this.refused; return scale; }
    return Number(new DataView(this.body.outputView(8).slice().buffer).getBigUint64(0, true));
  }
  draw(w, h) {
    const ratio = Math.min(window.devicePixelRatio || 1, 2), key = JSON.stringify([w, h, ratio, this.controls]);
    if (key === this.drawn) return;
    this.drawn = key;
    const c = this.ink;
    if (this.canvas.width !== Math.round(w * ratio) || this.canvas.height !== Math.round(h * ratio)) { this.canvas.width = Math.round(w * ratio); this.canvas.height = Math.round(h * ratio); }
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.clearRect(0, 0, w, h);
    c.textAlign = "center"; c.textBaseline = "middle"; c.lineWidth = 2;
    for (const b of this.controls) {
      c.beginPath(); c.arc(b.x, b.y, b.r, 0, 2 * Math.PI);
      if (b.kind === 1) { c.fillStyle = "rgba(10,17,22,.18)"; c.strokeStyle = b.held ? "rgba(255,180,85,.85)" : "rgba(255,241,214,.45)"; }
      else if (b.kind === 2) { c.fillStyle = b.held ? "rgba(255,180,85,.6)" : "rgba(255,241,214,.28)"; c.strokeStyle = "rgba(10,17,22,.4)"; }
      else { c.fillStyle = b.held ? "rgba(255,180,85,.82)" : "rgba(10,17,22,.42)"; c.strokeStyle = b.held ? "#fff1d6" : "rgba(255,241,214,.6)"; }
      c.fill(); c.stroke();
      if (!b.label) continue;
      const size = Math.min(b.r * .62, 1.62 * b.r / (b.label.length * .62));      // as large as the circle lets the word be
      c.font = `700 ${size.toFixed(1)}px "Segoe UI", system-ui, sans-serif`;
      c.fillStyle = b.held ? "#101820" : "#fff1d6";
      c.fillText(b.label, b.x, b.y + 1);
    }
  }
}
