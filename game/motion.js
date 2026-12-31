// Local movement prediction (interactive_loop, "Predict only the local on-foot presentation"):
// the newest tick's pose of the player's own seat is advanced by the part of a tick since it
// arrived, with this frame's controls, through arena_player_motion_preview_v2 (world-motion.wasm,
// command 42: the P5 module, merged source f06b5dd1..., 0 differences against the C++ over 7,810
// preview_v2 cases), then the shown position closes on it at most at running pace, as native.
// Only what is drawn moves: the match, its replay and the hashes never see it.
// r214: how the shown position closes on the predicted one is the Mosaic module chads-predict
// (chads-predict.hlir); apply() only hands it the numbers and writes its answer into the snapshot.
import { MosaicInstance, Words, loadModule } from "../engine/mosaic.js";

const POSE = 4688;          // ArenaPlayerMotion (72 bytes) per seat in the match frame

const shipped = await loadModule("chads-predict");

export class Prediction {
  constructor(module, meta) {
    this.body = new MosaicInstance(module, meta);
    this.map = -1;
    this.words = new Words(256);
    this.rule = new MosaicInstance(shipped.module, shipped.meta);
    this.reset();
    this.calls = 0; this.refused = 0;
  }
  reset() { this.have = false; this.ready = false; }
  low = false;        // r232: the match plays in low gravity (the page sets it from the match's options)
  // ready: a position is being shown. Clearing it (the page does when a watched view takes over) tells the rule.
  get ready() { return this.shown; }
  set ready(on) { this.shown = !!on; if (!on) this.ask(1); }
  load(map, record) {
    if (this.map === map) return;
    const w = new Words(16 + record.length + 8);
    w.w(1).w(record.length).bytes(record);
    const out = this.body.run(w.view8()).output;
    if (out[0] !== 1) throw new Error("world-motion refused the world record");
    this.map = map; this.reset();
  }
  // r247: how far a ray goes before it meets the world (arena_world_ray_distance), or -1 within `limit`.
  ray(from, way, limit) {
    const w = this.words.reset();
    w.w(12);
    for (const x of [from[0], from[1], from[2], way[0], way[1], way[2], limit]) w.f(x);
    const out = this.body.run(w.view8()).output, v = new DataView(out.buffer, out.byteOffset, out.length);
    return out.length >= 12 && v.getInt32(0, true) === 0 ? v.getFloat64(4, true) : -1;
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
    m.setUint32(24, c.rush ? 3 : c.sprint ? 1 : 0, true);      // r250: 3 the katana's shield rush
    m.setUint32(28, c.jump && fuel > 0 ? 1 : 0, true);     // an empty tank gives no thrust
    m.setUint32(32, c.jump_press >>> 0, true);
    if (this.low) m.setUint32(36, 1279721473, true);       // r232: the step falls as a low gravity match's
    w.bytes(new Uint8Array(m.buffer)).w(this.jumpPress).f(fraction);
    ++this.calls;
    const out = this.body.run(w.view8()).output;
    const v = new DataView(out.buffer, out.byteOffset, out.length);
    if (v.getInt32(0, true) !== 0 || out.length < 76) { ++this.refused; return null; }
    return { x: v.getFloat64(4, true), y: v.getFloat64(12, true), z: v.getFloat64(20, true), vy: v.getFloat64(44, true) };
  }
  // One command to the rule: 64-bit words in; { status, x, y, z } out.
  ask(op, ...words) {
    const v = this.rule.data;
    v.setBigUint64(0, BigInt(op), true);
    words.forEach((x, i) => { if (typeof x === "bigint") v.setBigUint64(8 + 8 * i, x, true); else v.setFloat64(8 + 8 * i, x, true); });
    const r = this.rule.runLength(8 + 8 * words.length);
    if (r.halt || r.length !== 32) { ++this.refused; return { status: 0 }; }
    const o = new DataView(this.rule.bytes.buffer, this.rule.outputBase, 32);
    return { status: Number(o.getBigUint64(0, true)), x: o.getFloat64(8, true), y: o.getFloat64(16, true), z: o.getFloat64(24, true) };
  }
  // The shown position of the own player for this frame (into `rendered`, a wire snapshot), as
  // the native loop. me: the newest snapshot's own player; active: predicting (an authority, not
  // watching, present, alive, on foot, not paused); watching: the view is a watched player's.
  apply(rendered, slot, me, controls, now, elapsed, frameCap, round, active, watching) {
    if (me.weapon === 7 && (me.ammo & 31) > 25) controls = { ...controls, rush: true };
    const o = 64 + 128 * slot, r = new DataView(rendered);
    const pe = Math.min(elapsed, 1.3 / frameCap);
    const count = (n) => BigInt(n >>> 0);
    if (active && this.have) {
      const phase = Math.max(0, Math.min(1, (now - this.at) / 1000 * 30));
      const a = new DataView(this.pose.buffer, this.pose.byteOffset, 72);
      const target = this.preview(controls, me.fuel, phase);
      if (!target) return false;
      const s = this.ask(2, count(round), count(me.deaths), controls.rush ? 3n : controls.sprint ? 1n : 0n, pe,
                         a.getFloat64(0, true), a.getFloat64(8, true), a.getFloat64(16, true), a.getFloat64(40, true),
                         target.x, target.y, target.z);
      if (s.status !== 1) return false;
      this.shown = true;
      r.setFloat64(o + 48, s.x, true); r.setFloat64(o + 88, s.y, true); r.setFloat64(o + 56, s.z, true);
      return true;
    }
    // Ground prediction gave way (a jump or jetpack frame, paused): converge on the smoothed pose.
    const follow = me.present && me.health > 0 && me.vehicle < 0 && !watching;
    const s = this.ask(3, count(round), count(me.deaths), follow ? 1n : 0n, pe,
                       r.getFloat64(o + 48, true), r.getFloat64(o + 88, true), r.getFloat64(o + 56, true));
    this.shown = s.status === 2;
    if (this.shown) { r.setFloat64(o + 48, s.x, true); r.setFloat64(o + 56, s.z, true); }
    return false;
  }
}
