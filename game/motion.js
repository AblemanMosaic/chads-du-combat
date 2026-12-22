// Local movement prediction (interactive_loop, "Predict only the local on-foot presentation"):
// the newest tick's pose of the player's own seat is advanced by the part of a tick since it
// arrived, with this frame's controls, through arena_player_motion_preview_v2 (world-motion.wasm,
// command 42: the P5 module, merged source f06b5dd1..., 0 differences against the C++ over 7,810
// preview_v2 cases), then the shown position closes on it at most at running pace, as native.
// Only what is drawn moves: the match, its replay and the hashes never see it.
import { MosaicInstance, Words } from "../engine/mosaic.js";

const POSE = 4688;          // ArenaPlayerMotion (72 bytes) per seat in the match frame

export class Prediction {
  constructor(module, meta) {
    this.body = new MosaicInstance(module, meta);
    this.map = -1;
    this.words = new Words(256);
    this.reset();
    this.calls = 0; this.refused = 0;
  }
  reset() { this.have = false; this.ready = false; }
  load(map, record) {
    if (this.map === map) return;
    const w = new Words(16 + record.length + 8);
    w.w(1).w(record.length).bytes(record);
    const out = this.body.run(w.view8()).output;
    if (out[0] !== 1) throw new Error("world-motion refused the world record");
    this.map = map; this.reset();
  }
  // The tick just made (the match frame) and the jump press its controls carried.
  authority(frame, slot, jumpPress, at) {
    this.pose = frame.slice(POSE + 72 * slot, POSE + 72 * slot + 72);
    this.jumpPress = jumpPress >>> 0;
    this.at = at;
    this.have = true;
  }
  // arena_player_motion_preview_v2(pose, motion, last_jump_press, fraction) -> the pose, or null.
  preview(c, fuel, fraction) {
    const w = this.words.reset();
    w.w(42).bytes(this.pose);
    const m = new DataView(new ArrayBuffer(40));
    m.setFloat64(0, c.yaw, true); m.setFloat64(8, c.pitch, true);
    m.setInt32(16, c.forward | 0, true); m.setInt32(20, c.right | 0, true);
    m.setUint32(24, c.sprint ? 1 : 0, true);
    m.setUint32(28, c.jump && fuel > 0 ? 1 : 0, true);     // an empty tank gives no thrust
    m.setUint32(32, c.jump_press >>> 0, true);
    w.bytes(new Uint8Array(m.buffer)).w(this.jumpPress).f(fraction);
    ++this.calls;
    const out = this.body.run(w.view8()).output;
    const v = new DataView(out.buffer, out.byteOffset, out.length);
    if (v.getInt32(0, true) !== 0 || out.length < 76) { ++this.refused; return null; }
    return { x: v.getFloat64(4, true), y: v.getFloat64(12, true), z: v.getFloat64(20, true), vy: v.getFloat64(44, true) };
  }
  // The shown position of the own player for this frame (into `rendered`, a wire snapshot), as
  // the native loop. me: the newest snapshot's own player; active: predicting (an authority, not
  // watching, present, alive, on foot, not paused); watching: the view is a watched player's.
  apply(rendered, slot, me, controls, now, elapsed, frameCap, round, active, watching) {
    const o = 64 + 128 * slot, r = new DataView(rendered);
    const pe = Math.min(elapsed, 1.3 / frameCap);
    if (active && this.have) {
      const phase = Math.max(0, Math.min(1, (now - this.at) / 1000 * 30));
      const a = new DataView(this.pose.buffer, this.pose.byteOffset, 72);
      const ax = a.getFloat64(0, true), ay = a.getFloat64(8, true), az = a.getFloat64(16, true), avy = a.getFloat64(40, true);
      const target = this.preview(controls, me.fuel, phase);
      if (!target) return false;
      if (!this.ready || this.round !== round || this.deaths !== me.deaths || Math.hypot(this.x - ax, this.z - az) > 9.0) {
        this.x = ax; this.y = ay; this.z = az; this.ready = true; this.round = round; this.deaths = me.deaths;
      }
      const difference = Math.hypot(target.x - this.x, target.z - this.z);
      const limit = (controls.sprint ? 26.0 : 17.0) * pe * 1.05;
      const hf = difference > limit && difference > 0 ? limit / difference : 1;
      const vd = Math.abs(target.y - this.y);
      const vlimit = Math.max(9.0, Math.abs(avy) + 23.0 / 30.0) * pe * 1.05;
      const vf = vd > vlimit && vd > 0 ? vlimit / vd : 1;
      this.x += (target.x - this.x) * hf; this.y += (target.y - this.y) * vf; this.z += (target.z - this.z) * hf;
      r.setFloat64(o + 48, this.x, true); r.setFloat64(o + 88, this.y, true); r.setFloat64(o + 56, this.z, true);
      return true;
    }
    if (this.ready && me.present && me.health > 0 && me.vehicle < 0 && this.round === round && this.deaths === me.deaths && !watching) {
      // Ground prediction gave way (a jump or jetpack frame, paused): converge on the smoothed pose.
      const vx = r.getFloat64(o + 48, true), vz = r.getFloat64(o + 56, true);
      const difference = Math.hypot(vx - this.x, vz - this.z);
      const limit = 26.0 * pe * 1.05;
      const f = difference > limit && difference > 0 ? limit / difference : 1;
      this.x += (vx - this.x) * f; this.z += (vz - this.z) * f; this.y = r.getFloat64(o + 88, true);
      r.setFloat64(o + 48, this.x, true); r.setFloat64(o + 56, this.z, true);
      return false;
    }
    this.ready = false;
    return false;
  }
}
