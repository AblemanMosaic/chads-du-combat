// The player's controls (arena-control-native.cpp). r214: the rules are the Mosaic module
// chads-control (chads-control.hlir): which keys are down, the look angles, the press counters
// and each frame's control record. This only reports the raw events to it and reads the answers.
// Keys: W/S/A/D, arrows, Space jump / jetpack, Shift sprint, 1-8 weapons, E use, R reload, F or
// the left button fire, right button aim / scope.  r238: G or the right button alt fire (the
// right button scopes the sniper rifle instead).
import { MosaicInstance, loadModule } from "../engine/mosaic.js";

// KeyboardEvent.code -> the Windows virtual key the native control reads.
export const VK = { KeyW: 87, KeyS: 83, KeyA: 65, KeyD: 68, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39,
  Space: 32, ShiftLeft: 16, ShiftRight: 16, Digit1: 49, Digit2: 50, Digit3: 51, Digit4: 52, Digit5: 53,
  KeyE: 69, KeyR: 82, KeyF: 70 };

// r237: every key a binding may take or the menu must name (KeyboardEvent.code -> Windows
// virtual key), for the key bindings (the Mosaic module chads-binds) and the KEYS page.
export const CODE_VK = { Backspace: 8, Tab: 9, Enter: 13, NumpadEnter: 13, ShiftLeft: 16, ShiftRight: 16, ControlLeft: 17,
  ControlRight: 17, AltLeft: 18, AltRight: 18, CapsLock: 20, Escape: 27, Space: 32, PageUp: 33, PageDown: 34, End: 35,
  Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Insert: 45, Delete: 46, Semicolon: 186,
  Equal: 187, Comma: 188, Minus: 189, Period: 190, Slash: 191, Backquote: 192, BracketLeft: 219, Backslash: 220,
  BracketRight: 221, Quote: 222 };
for (let k = 0; k < 26; ++k) CODE_VK["Key" + String.fromCharCode(65 + k)] = 65 + k;
for (let k = 0; k < 10; ++k) { CODE_VK["Digit" + k] = 48 + k; CODE_VK["Numpad" + k] = 96 + k; }
for (let k = 1; k <= 12; ++k) CODE_VK["F" + k] = 111 + k;

const shipped = await loadModule("chads-control");
const bindsShipped = await loadModule("chads-binds");
const BINDS_KEY = "chads.keys.v1";

// r237: the player's key bindings. The rules (the defaults, which keys may take an action,
// swapping, what a pressed key means) are the Mosaic module chads-binds; this keeps the ten
// keys (r238: alt fire the tenth) in localStorage and asks the module.  Nine saved keys (r237)
// gain alt fire's: G, or the first of Q Z X V T B no other action has.
class Binds {
  constructor() {
    this.body = new MosaicInstance(bindsShipped.module, bindsShipped.meta);
    this.refused = 0;
    this.keys = this.ask(1).keys;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(BINDS_KEY) || "null"); } catch { saved = null; }
    if (Array.isArray(saved) && saved.length === 9 && saved.every((k) => Number.isInteger(k) && k >= 0 && k < 256))
      saved = [...saved, [71, 81, 90, 88, 86, 84, 66].find((k) => !saved.includes(k)) ?? 71];
    if (Array.isArray(saved) && saved.length === 10 && saved.every((k) => Number.isInteger(k) && k >= 0 && k < 256)
        && this.ask(4, 0, 0, saved).answer === 1) this.keys = saved;
  }
  ask(op, a = 0, b = 0, keys = this.keys) {
    const v = this.body.data;
    v.setBigUint64(0, BigInt(op), true);
    for (let i = 0; i < 10; ++i) v.setBigUint64(8 + 8 * i, BigInt(keys ? keys[i] : 0), true);
    v.setBigUint64(88, BigInt(a), true); v.setBigUint64(96, BigInt(b), true);
    const r = this.body.runLength(104);
    if (r.halt) { ++this.refused; return { answer: 0, keys: this.keys }; }
    const o = new DataView(this.body.outputView(r.length).slice().buffer), out = [];
    for (let i = 0; i < 10; ++i) out.push(Number(o.getBigUint64(8 + 8 * i, true)));
    return { answer: Number(o.getBigUint64(0, true)), keys: out };
  }
  save() { try { localStorage.setItem(BINDS_KEY, JSON.stringify(this.keys)); return true; } catch { return false; } }
  // 1 set and saved, 2 set but not saved, 0 a key the game keeps
  set(action, vk) {
    const r = this.ask(2, action, vk);
    if (r.answer !== 1) return 0;
    this.keys = r.keys;
    return this.save() ? 1 : 2;
  }
  defaults() { this.keys = this.ask(1).keys; return this.save() ? 1 : 2; }
  // the key the controls get for a pressed one (0: nothing)
  translate(vk) { return vk >= 0 && vk < 256 ? this.ask(3, vk).answer : 0; }
}
export const binds = new Binds();

export class Control {
  // The first two arguments (the input body the r213 control ran) are no longer used.
  constructor(inputModule, inputMeta, spawnYaw) {
    this.body = new MosaicInstance(shipped.module, shipped.meta);
    this.refused = 0;
    this.spawn(spawnYaw);
  }
  // One command: 64-bit words in, the state (and after a frame the control record) out.
  send(op, a, b, c, d, e, f) {
    const v = this.body.data;
    v.setBigUint64(0, BigInt(op), true);
    let n = 8;
    for (const x of [a, b, c, d, e, f]) {
      if (x === undefined) break;
      if (typeof x === "bigint") v.setBigUint64(n, x, true); else v.setFloat64(n, x, true);
      n += 8;
    }
    const r = this.body.runLength(n);
    if (r.halt) { ++this.refused; return null; }
    const o = new DataView(this.body.outputView(r.length).slice().buffer);
    this.yaw = o.getFloat64(0, true); this.pitch = o.getFloat64(8, true);
    this.heading = o.getFloat64(16, true); this.aimPitch = o.getFloat64(24, true);
    this.weaponNow = o.getInt32(32, true); this.fireNow = o.getUint32(40, true) === 1;
    return o;
  }
  get weapon() { return this.weaponNow; }
  get fire() { return this.fireNow; }
  set fire(down) { this.send(5, down ? 1n : 0n); }
  set alt(down) { this.send(10, down ? 1n : 0n); }   // r238: the right button's alt fire
  spawn(yaw) { this.send(1, yaw); }
  face() { this.send(4); }
  keyEvent(vk, down) { if (Number.isInteger(vk) && vk >= 0 && vk < 256) this.send(2, BigInt(vk), down ? 1n : 0n); }
  clear() { this.send(3); }
  look(dx, dy, sx, sy, invertX, invertY, trackBody, scopeFov) {
    this.send(6, dx, dy, sx, sy, BigInt((invertX ? 1 : 0) | (invertY ? 2 : 0) | (trackBody ? 4 : 0)), scopeFov || 0);
  }
  frame(elapsed, active, rightAim, locked) {
    const o = this.send(7, elapsed, BigInt((active ? 1 : 0) | (rightAim ? 2 : 0) | (locked ? 4 : 0)));
    if (!o) return { forward: 0, right: 0, yaw: this.heading, pitch: this.aimPitch, fire: false, alt: false, sprint: false, jump: false,
                     steer: 0, weapon: this.weaponNow, use: 0, reload: 0, jump_press: 0, travel_to: -1, travel_press: 0 };
    return {
      forward: o.getInt32(48, true), right: o.getInt32(52, true), yaw: o.getFloat64(56, true), pitch: o.getFloat64(64, true),
      fire: (o.getUint32(72, true) & 1) === 1, alt: (o.getUint32(72, true) & 2) === 2,
      sprint: o.getUint32(76, true) === 1, jump: o.getUint32(80, true) === 1,
      steer: o.getInt32(84, true), weapon: o.getInt32(88, true), use: o.getUint32(92, true), reload: o.getUint32(96, true),
      jump_press: o.getUint32(100, true), travel_to: o.getInt32(104, true), travel_press: o.getUint32(108, true),
    };
  }
  camera() { return { yaw: this.yaw, pitch: this.pitch, heading: this.heading, aimPitch: this.aimPitch, weapon: this.weaponNow }; }
}
