// The effects mixer (chads-effects-mixer.h Mixer::mix in an AudioWorklet): voices start in an
// inbox (at most 32, the oldest dropped), every 512-sample block mixes all live voices through the
// game's Mosaic mixing body (chads-mix.hlir on WASM: biased 16-bit sum with clipping), and voices
// that have played out are dropped. The context runs at the mixer's 22,050 Hz.
// r236: in stereo, as the Windows mixer (mix_stereo): every voice has a side (0..16, 8 the
// middle) and the body's stereo form (byte 0 = 128 + voices, a side byte per voice) gives left
// and right.
import { MosaicInstance } from "../engine/mosaic.js";

const BLOCK = 512, MOST = 32;

class ChadsMixer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.body = null; this.inbox = []; this.voices = [];
    this.out = new Float32Array(BLOCK); this.right = new Float32Array(BLOCK); this.at = BLOCK;
    this.input = new Uint8Array(3 + MOST + MOST * BLOCK * 2);
    this.blocks = 0; this.refused = 0; this.peak = 0; this.fuel = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === "init") this.body = new MosaicInstance(new WebAssembly.Module(m.module), m.meta);
      else if (m.type === "play") {
        const side = Number.isInteger(m.side) && m.side >= 0 && m.side <= 16 ? m.side : 8;
        this.inbox.push({ pcm: m.pcm, at: 0, side });
        if (this.inbox.length > MOST) this.inbox.shift();
      }
    };
  }
  mixBlock() {
    for (const v of this.inbox) this.voices.push(v);
    this.inbox.length = 0;
    if (this.voices.length > MOST) this.voices.splice(0, this.voices.length - MOST);
    this.peak = Math.max(this.peak, this.voices.length);
    const n = this.voices.length;
    if (!n || !this.body) { this.out.fill(0); this.right.fill(0); }
    else {
      const b = this.input;
      b[0] = 128 + n; b[1] = BLOCK & 255; b[2] = BLOCK >> 8;
      let k = 3;
      for (const v of this.voices) b[k++] = v.side;
      for (const v of this.voices) {
        for (let i = 0; i < BLOCK; ++i) {
          const at = v.at + i;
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
