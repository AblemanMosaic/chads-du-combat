// The view (arena_view_compose) is Mosaic: world-view.wasm (G2 view piece, 68,266 frames
// byte-equal to the C++). Command 1 loads the map's world record, command 50 composes one
// ArenaViewFrame from a wire snapshot (10,232 bytes) and an ArenaViewInput (40 bytes).
import { MosaicInstance, Words } from "../engine/mosaic.js";
import { WIRE_BYTES } from "../engine/world.js";
import { parseFrame } from "./render.js";

export class ViewComposer {
  constructor(module, meta) {
    this.m = new MosaicInstance(module, meta);
    this.words = new Words(WIRE_BYTES + 64);
    this.map = -1;
    this.fuel = 0;
  }
  load(map, record) {
    const w = new Words(24 + record.length + 8);
    w.w(1).w(map).w(record.length).bytes(record);
    const out = this.m.run(w.view8()).output;
    if (out[0] !== 1) throw new Error("view refused the world record");
    this.map = map;
  }
  // look (r232): the own figure's look, 1..14, or 0 for the seat's own
  compose(wire, yaw, pitch, scopeFov, cameraIndex, width, height, look = 0) {
    const w = this.words.reset();
    w.w(50).bytes(new Uint8Array(wire));
    w.f(yaw).f(pitch).f(scopeFov);
    w.view.setUint32(w.at, cameraIndex, true); w.view.setUint32(w.at + 4, width, true);
    w.view.setUint32(w.at + 8, height, true); w.view.setUint32(w.at + 12, look >>> 0, true);
    w.at += 16;
    const input = w.view8();
    this.m.bytes.set(input, 0);
    const r = this.m.runLength(input.length);
    if (r.halt) throw new Error("view halted " + r.halt);
    this.fuel = Number(r.used);
    const out = this.m.outputView(r.length);
    const status = new DataView(out.buffer, out.byteOffset, 4).getInt32(0, true);
    if (status) return { status, frame: null };
    return { status, frame: parseFrame(out, 4) };
  }
}
