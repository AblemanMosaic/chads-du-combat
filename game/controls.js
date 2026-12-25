// The player's controls (arena-control-native.cpp). r214: the rules are the Mosaic module
// chads-control (chads-control.hlir): which keys are down, the look angles, the press counters
// and each frame's control record. This only reports the raw events to it and reads the answers.
// Keys: W/S/A/D, arrows, Space jump / jetpack, Shift sprint, 1-5 weapons, E use, R reload, F or
// the left button fire, right button aim / scope.
import { MosaicInstance, loadModule } from "../engine/mosaic.js";

// KeyboardEvent.code -> the Windows virtual key the native control reads.
export const VK = { KeyW: 87, KeyS: 83, KeyA: 65, KeyD: 68, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39,
  Space: 32, ShiftLeft: 16, ShiftRight: 16, Digit1: 49, Digit2: 50, Digit3: 51, Digit4: 52, Digit5: 53,
  KeyE: 69, KeyR: 82, KeyF: 70 };

const shipped = await loadModule("chads-control");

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
  spawn(yaw) { this.send(1, yaw); }
  face() { this.send(4); }
  keyEvent(vk, down) { if (Number.isInteger(vk) && vk >= 0 && vk < 256) this.send(2, BigInt(vk), down ? 1n : 0n); }
  clear() { this.send(3); }
  look(dx, dy, sx, sy, invertX, invertY, trackBody, scopeFov) {
    this.send(6, dx, dy, sx, sy, BigInt((invertX ? 1 : 0) | (invertY ? 2 : 0) | (trackBody ? 4 : 0)), scopeFov || 0);
  }
  frame(elapsed, active, rightAim, locked) {
    const o = this.send(7, elapsed, BigInt((active ? 1 : 0) | (rightAim ? 2 : 0) | (locked ? 4 : 0)));
    if (!o) return { forward: 0, right: 0, yaw: this.heading, pitch: this.aimPitch, fire: false, sprint: false, jump: false,
                     steer: 0, weapon: this.weaponNow, use: 0, reload: 0, jump_press: 0, travel_to: -1, travel_press: 0 };
    return {
      forward: o.getInt32(48, true), right: o.getInt32(52, true), yaw: o.getFloat64(56, true), pitch: o.getFloat64(64, true),
      fire: o.getUint32(72, true) === 1, sprint: o.getUint32(76, true) === 1, jump: o.getUint32(80, true) === 1,
      steer: o.getInt32(84, true), weapon: o.getInt32(88, true), use: o.getUint32(92, true), reload: o.getUint32(96, true),
      jump_press: o.getUint32(100, true), travel_to: o.getInt32(104, true), travel_press: o.getUint32(108, true),
    };
  }
  camera() { return { yaw: this.yaw, pitch: this.pitch, heading: this.heading, aimPitch: this.aimPitch, weapon: this.weaponNow }; }
}
