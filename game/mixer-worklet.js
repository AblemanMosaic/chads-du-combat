// The effects mixer (chads-effects-mixer.h Mixer::mix in an AudioWorklet): voices start in an
// inbox (at most 32, the oldest dropped), every 512-sample block mixes all live voices through the
// game's Mosaic mixing body (chads-mix.hlir on WASM: biased 16-bit sum with clipping), and voices
// that have played out are dropped. The context runs at the mixer's 22,050 Hz.
// r236: in stereo, as the Windows mixer (mix_stereo): every voice has a side (0..16, 8 the
// middle) and the body's stereo form (byte 0 = 128 + voices, a side byte per voice) gives left
// and right.
// r252: every voice has a level (1..64; the body's form 192 + voices), and a jetpack is a loop that
// goes on while it is asked for: unasked for HOLD blocks it fades out over four, and it fades in the
// same way, keeping its place, so nothing clicks and nothing restarts.
import { MosaicInstance } from "../engine/mosaic.js";

const BLOCK = 512, MOST = 32, HOLD = 7, STEP = 16;

class ChadsMixer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.body = null; this.inbox = []; this.voices = []; this.loops = new Map();
    this.out = new Float32Array(BLOCK); this.right = new Float32Array(BLOCK); this.at = BLOCK;
    this.input = new Uint8Array(3 + 2 * MOST + MOST * BLOCK * 2);
    this.blocks = 0; this.refused = 0; this.peak = 0; this.fuel = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === "init") this.body = new MosaicInstance(new WebAssembly.Module(m.module), m.meta);
      else if (m.type === "play") {
        const side = Number.isInteger(m.side) && m.side >= 0 && m.side <= 16 ? m.side : 8;
        this.inbox.push({ pcm: m.pcm, at: 0, side, level: m.level >= 1 && m.level <= 64 ? m.level : 64 });
        if (this.inbox.length > MOST) this.inbox.shift();
      } else if (m.type === "loop") {
        let v = this.loops.get(m.loop);
        if (!v) { if (!m.pcm) return; v = { pcm: m.pcm, at: (m.loop * 2347) % m.pcm.length, side: m.side, level: 0, want: 0, left: 0 }; this.loops.set(m.loop, v); }
        if (m.pcm) { v.pcm = m.pcm; v.at %= Math.max(1, m.pcm.length); }
        v.side = m.side; v.want = m.level; v.left = HOLD;
      }
    };
  }
  mixBlock() {
    for (const v of this.inbox) this.voices.push(v);
    this.inbox.length = 0;
    const loops = [];
    for (const v of this.loops.values()) {
      const want = v.left > 0 ? v.want : 0; if (v.left > 0) --v.left;
      v.level += Math.max(-STEP, Math.min(STEP, want - v.level));
      if (v.level > 0 && v.pcm.length && loops.length < 8) loops.push(v);
    }
    const room = MOST - loops.length;
    if (this.voices.length > room) this.voices.splice(0, this.voices.length - room);
    const all = this.voices.concat(loops), n = all.length;
    this.peak = Math.max(this.peak, n);
    if (!n || !this.body) { this.out.fill(0); this.right.fill(0); }
    else {
      const b = this.input;
      b[0] = 192 + n; b[1] = BLOCK & 255; b[2] = BLOCK >> 8;
      let k = 3;
      for (const v of all) b[k++] = v.side;
      for (const v of all) b[k++] = v.level;
      for (const v of all) {
        const turn = v.want === undefined ? 0 : v.pcm.length;
        for (let i = 0; i < BLOCK; ++i) {
          const at = turn ? (v.at + i) % turn : v.at + i;
          const word = at < v.pcm.length ? v.pcm[at] & 0xffff : 0;
          b[k++] = word & 255; b[k++] = word >> 8;
        }
      }
      this.body.bytes.set(b.subarray(0, k), 0);
      const r = this.body.runLength(k);
      if (r.halt || r.length !== BLOCK * 4) { this.out.fill(0); this.right.fill(0); ++this.refused; }
      else {
        const o = this.body.outputView(r.length);
        for (let i = 0; i < BLOCK; ++i) {
          this.out[i] = ((o[4 * i] | (o[4 * i + 1] << 8)) << 16 >> 16) / 32768;
          this.right[i] = ((o[4 * i + 2] | (o[4 * i + 3] << 8)) << 16 >> 16) / 32768;
        }
        this.fuel = Number(r.used);
      }
    }
    for (const v of this.voices) v.at += BLOCK;
    for (const v of loops) v.at = (v.at + BLOCK) % v.pcm.length;
    this.voices = this.voices.filter((v) => v.at < v.pcm.length);
    this.at = 0;
    if (++this.blocks % 43 === 0) this.port.postMessage({ blocks: this.blocks, refused: this.refused, peak: this.peak, voices: this.voices.length, fuel: this.fuel });
  }
  process(inputs, outputs) {
    const left = outputs[0][0], right = outputs[0][1] || null;
    for (let i = 0; i < left.length; ++i) {
      if (this.at >= BLOCK) this.mixBlock();
      left[i] = this.out[this.at];
      if (right) right[i] = this.right[this.at];
      ++this.at;
    }
    return true;
  }
}
registerProcessor("chads-mixer", ChadsMixer);
