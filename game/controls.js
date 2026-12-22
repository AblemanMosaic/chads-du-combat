// The player's controls: arena-control-native.cpp in JS around the Mosaic input body
// (arena-input.hlir on WASM: keys and strafe mode -> forward, strafe, turn), with the native
// look steps (chads_player::look_steps) and keys (W/S/A/D, arrows, Space jump / jetpack, Shift
// sprint, 1-5 weapons, E use, R reload, F or the left button fire, right button aim / scope).
import { MosaicInstance } from "../engine/mosaic.js";
import { remainder } from "./smooth.js";

const PI = Math.PI, TAU = 2 * PI, PITCH_LIMIT = PI / 3, SPAWN_PITCH = -PI / 18, TURN_RATE = 140 * PI / 180;
// KeyboardEvent.code -> the Windows virtual key the native control reads.
export const VK = { KeyW: 87, KeyS: 83, KeyA: 65, KeyD: 68, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39,
  Space: 32, ShiftLeft: 16, ShiftRight: 16, Digit1: 49, Digit2: 50, Digit3: 51, Digit4: 52, Digit5: 53,
  KeyE: 69, KeyR: 82, KeyF: 70 };

function nearbyint(x) {           // round half to even (std::nearbyint)
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

export class Control {
  constructor(inputModule, inputMeta, spawnYaw) {
    this.body = new MosaicInstance(inputModule, inputMeta);
    this.key = new Uint8Array(256);
    this.spawn(spawnYaw);
    this.jumpCount = 0; this.useCount = 0; this.reloadCount = 0; this.weapon = -1;
    this.fire = false; this.jumpPending = false;
  }
  spawn(yaw) { this.yaw = this.heading = yaw; this.pitch = this.aimPitch = SPAWN_PITCH; }
  face() { this.heading = this.yaw; this.aimPitch = this.pitch; }
  keyEvent(vk, down) {
    const first = down && !this.key[vk];
    this.key[vk] = down ? 1 : 0;
    if (first) {
      if (vk >= 49 && vk <= 53) this.weapon = vk - 49;
      else if (vk === 69) ++this.useCount;
      else if (vk === 82) ++this.reloadCount;
      else if (vk === 32) this.jumpPending = true;
    }
  }
  clear() { this.key.fill(0); this.fire = false; this.jumpPending = false; }
  // The Mosaic input body: 2 bytes in (keys, strafe mode), 3 out (forward+1, strafe+1, turn+1).
  directions(strafe) {
    const k = this.key;
    const bits = (k[87] ? 1 : 0) | (k[83] ? 2 : 0) | (k[65] ? 4 : 0) | (k[68] ? 8 : 0) | (k[38] ? 16 : 0)
      | (k[40] ? 32 : 0) | (k[37] ? 64 : 0) | (k[39] ? 128 : 0);
    const out = this.body.run(new Uint8Array([bits, strafe ? 1 : 0])).output;
    const steer = (k[39] || k[68] ? 1 : 0) - (k[37] || k[65] ? 1 : 0);
    return { forward: out[0] - 1, strafe: out[1] - 1, turn: out[2] - 1, steer };
  }
  look(dx, dy, sx, sy, invertX, invertY, trackBody, scopeFov) {
    const s = scopeFov ? scopeFov / 65 : 1;
    const h = nearbyint((invertX ? -dx : dx) * sx / 25) * s, v = nearbyint((invertY ? dy : -dy) * sy / 25) * s;
    this.yaw = remainder(this.yaw + h * PI / 1800, TAU);
    this.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, this.pitch + v * PI / 1800));
    if (trackBody) this.face();
  }
  frame(elapsed, active, rightAim, locked) {
    const strafe = rightAim || locked;
    const m = this.directions(strafe);
    if (active) {
      const turn = -m.turn * TURN_RATE * elapsed;
      this.yaw = remainder(this.yaw + turn, TAU);
      this.heading = remainder(this.heading + turn, TAU);
    }
    if (active && strafe) this.face();
    const next = {
      forward: active ? m.forward : 0, right: active ? m.strafe : 0, yaw: this.heading, pitch: this.aimPitch,
      fire: active && (this.fire || !!this.key[70]), sprint: active && !!this.key[16], jump: active && !!this.key[32],
      steer: active ? m.steer : 0, weapon: this.weapon, use: this.useCount, reload: this.reloadCount,
      jump_press: 0, travel_to: -1, travel_press: 0,
    };
    if (active && this.jumpPending) ++this.jumpCount;
    this.jumpPending = false;
    next.jump_press = this.jumpCount;
    return next;
  }
  camera() { return { yaw: this.yaw, pitch: this.pitch, heading: this.heading, aimPitch: this.aimPitch, weapon: this.weapon }; }
}
