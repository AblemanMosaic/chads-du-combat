// r243: a gamepad as the keys and the mouse. The rules (which button is which key where, the
// sticks' dead middle and curve, a menu direction's repeat, letting go when the player is moved
// somewhere else) are the Mosaic module chads-pad (windows/arena-native/chads-pad.hlir), the one
// the Windows game runs; this file reads the pad (the Gamepad API's standard layout) and hands
// the numbers over. main.js carries the answered events out.
import { MosaicInstance } from "../engine/mosaic.js";
import { shipped } from "./shipped.js";
const files = await shipped("chads-pad");

export const MODE = { playing: 0, menu: 1, title: 2, watching: 3, replay: 4, flying: 5 };
export const KIND = { typed: 0, control: 1, use: 2, left: 3, right: 4 };
export const REST = { buttons: 0, lx: 32768, ly: 32768, rx: 32768, ry: 32768, lt: 0, rt: 0 };

// A Gamepad object as the module's numbers.
export function reading(pad) {
  const axis = (k) => Math.max(0, Math.min(65535, Math.round(32768 + 32767.5 * (pad.axes[k] || 0))));
  const value = (k) => { const b = pad.buttons[k]; return b ? Math.max(0, Math.min(255, Math.round(255 * (b.value || (b.pressed ? 1 : 0))))) : 0; };
  let buttons = 0;
  for (const k of [0, 1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 13, 14, 15]) if (pad.buttons[k] && pad.buttons[k].pressed) buttons |= 1 << k;
  return { buttons, lx: axis(0), ly: axis(1), rx: axis(2), ry: axis(3), lt: value(6), rt: value(7) };
}

export class Pad {
  constructor() {
    this.body = new MosaicInstance(files.module, files.meta);
    this.refused = 0; this.polls = 0; this.test = null; this.last = performance.now();
    this.forget();
  }
  // The page lost the keyboard (the controls were cleared): nothing held counts until pressed again.
  forget() { this.state = [0, 0, 0, 0, 0, 0, 0, 0]; }
  // One poll through the module: {events: [{key, kind, down}], dx, dy}, or null when it refused.
  ask(r, mode, microseconds, weapon) {
    const v = this.body.data;
    [1, r.buttons, r.lx, r.ly, r.rx, r.ry, r.lt, r.rt, mode, microseconds, weapon, ...this.state]
      .forEach((x, i) => v.setBigUint64(8 * i, BigInt(x), true));
    const done = this.body.runLength(152);
    if (done.halt) { ++this.refused; return null; }
    const o = new DataView(this.body.outputView(done.length).slice().buffer), count = Number(o.getBigUint64(0, true)), events = [];
    for (let i = 0; i < 8; ++i) this.state[i] = Number(o.getBigUint64(24 + 8 * i, true));
    for (let i = 0; i < count; ++i) {
      const e = Number(o.getBigUint64(88 + 8 * i, true));
      events.push({ key: e & 255, kind: (e >> 8) & 15, down: ((e >> 16) & 1) === 1 });
    }
    return { events, dx: Number(o.getBigInt64(8, true)), dy: Number(o.getBigInt64(16, true)) };
  }
  // What the first connected pad did since the last poll, or null with none (what it held is let
  // go first). A page without the keyboard hears no pad. r249: `fingers`, the touch controls'
  // reading (touch.js), counts when no pad is there.
  poll(mode, weapon, fingers = null) {
    const now = performance.now(), us = Math.max(0, Math.min(100000, Math.round((now - this.last) * 1000)));
    this.last = now;
    let r = this.test;
    if (!r && document.hasFocus() && navigator.getGamepads)
      for (const pad of navigator.getGamepads()) if (pad && pad.connected && pad.mapping === "standard") { r = reading(pad); break; }
    if (!r) r = fingers;
    if (!r && !this.state[0] && !this.state[6] && !this.state[7]) return null;
    ++this.polls;
    return this.ask(r || REST, mode, us, Math.max(0, Math.min(6, weapon | 0)));
  }
}
