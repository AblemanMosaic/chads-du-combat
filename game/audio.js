// The game's sounds (arena-audio-native.cpp r204 in JS): every gunshot, rocket, grenade,
// explosion and the jetpack synthesised as the native game makes them (same MT19937 noise, same
// numbers, 16-bit PCM at 22,050 Hz, four takes, six distance bands with their gain, low-pass and
// 343 m/s delay), chosen by the same rules from each new snapshot (projectiles and explosions by
// identity, shots by their line, the sniper's barrel stretch, jetpack bursts every sixth draining
// snapshot, a cough when the tank runs dry, the click of an empty tank) and mixed by the native
// mixer's own Mosaic body (chads-mix.hlir on WASM) in 512-sample blocks in an AudioWorklet.
// r213: the choosing is no longer here. The Mosaic module chads-sound-cues decides and writes a
// command list; Sound.run carries it out.
// r217: the synthesis is no longer here either. The Mosaic module chads-synth
// (windows/arena-native/chads-synth.hlir), the one the Windows audio DLL runs, makes each wave;
// heard() asks it. The JavaScript it replaces is in _retired/r217-synth.
// r236: stereo. observe asks the cue module for each placed sound's side (byte 5 of a command),
// and the worklet mixes left and right through the mixing body's stereo form.
// r237: muffling. observe also asks (bit 1) for a close blast's ringing (kind 13) and for byte 6
// of each command (1: play it muffled), which heard() passes to the synthesis as its word 5.
// r252: gunfire in layers, a voice for every gun, levels and jetpack loops (chads-sound-cues' bit 4
// says how its commands are then written); this only carries them to the synthesis and the mixer.
import { MosaicInstance, Words, loadModule } from "../engine/mosaic.js";
import { WIRE_BYTES } from "../engine/world.js";

const RATE = 22050, DRY = 8, VARIANTS = 4, BANDS = 6;
const FLAG_CAPTURED = 12;   // r233: kinds 9..12 are capture the flag's calls (band byte: the flag's team)
const RINGING = 13;        // r237: the ringing after a blast close by (band byte 0 or 1)
const LOOP = 5, ORB = 6;    // r252: the jetpack loop; r254: the energy orb (kind 5, take + 4 * leaving, popping, bursting), the last layer
const LAST_KIND = 18;      // r240: 14 a hit, 15 a kill confirmed (the hit feedback); r250: 16 a katana's swing, 17 its rush, 18 a shot its shield stopped
const shipped = await loadModule("chads-synth");
const synth = new MosaicInstance(shipped.module, shipped.meta);
export const synthStats = { waves: 0, refused: 0, fuel: 0 };

// A take as heard from band b (arena_audio_sample_heard without the WAVE header): 16-bit PCM at
// 22,050 Hz. An unknown kind, take or band gives no samples.
// r237: muffled asks for the take muffled (an input of 48 bytes, word 5 = 1).
export function heard(kind, exploding, variant, band, gain, muffled = false, layer = 0) {
  const d = synth.data;
  d.setBigUint64(0, BigInt(kind >>> 0), true); d.setBigUint64(8, exploding ? 1n : 0n, true);
  d.setBigUint64(16, BigInt(variant >>> 0), true); d.setBigUint64(24, BigInt(band >>> 0), true);
  d.setFloat64(32, gain, true);
  d.setBigUint64(40, muffled ? 1n : 0n, true);
  if (layer) d.setBigUint64(48, BigInt(layer >>> 0), true);          // r252
  const r = synth.runLength(layer ? 56 : muffled ? 48 : 40);
  ++synthStats.waves;
  const o = synth.data, at = synth.outputBase;
  if (r.halt || r.length < 16 || o.getBigUint64(at, true) !== 0n) { ++synthStats.refused; return new Int16Array(0); }
  const n = Number(o.getBigUint64(at + 8, true));
  if (r.length !== 16 + 2 * n) { ++synthStats.refused; return new Int16Array(0); }
  synthStats.fuel = Math.max(synthStats.fuel, Number(r.used || 0));
  const out = new Int16Array(n);
  for (let i = 0; i < n; ++i) out[i] = o.getInt16(at + 16 + 2 * i, true);
  return out;
}

// The cue rules (which sounds start, which take, how far away) are the Mosaic module
// chads-sound-cues (chads-sound-cues.hlir). This only packs its input (a command word, the ear,
// the wire snapshot) and hands back its output: a command list, 8 bytes a command.
export class SoundCues {
  constructor(module, meta) { this.body = new MosaicInstance(module, meta); this.words = new Words(meta.inputCap); this.refused = 0; }
  list(words) {
    try { return this.body.run(words.view8()).output; } catch (e) { ++this.refused; return new Uint8Array(0); }
  }
  // r236: the last word (1) asks for the sides; r237: 3 asks for the muffling too; r240: 7 the hit feedback too;
  // r241: 15 the sound indicator's directions too (byte 7); r252: 16 the gunfire's rules
  observe(wire, ear, ask = 7) { return this.list(this.words.reset().w(1).f(ear[0]).f(ear[1]).f(ear[2]).bytes(new Uint8Array(wire, 0, WIRE_BYTES)).w(ask)); }
  play(kind) { return this.list(this.words.reset().w(2).w(kind)); }
  reset() { this.list(this.words.reset().w(3)); }
}

// The page's sound: an AudioContext at the mixer's 22,050 Hz and the worklet that mixes.
export class Sound {
  constructor() { this.ctx = null; this.node = null; this.cache = new Map(); this.volume = 1; this.cues = null; this.started = 0; this.loops = new Map(); }
  async start(mixModule, mixMeta) {
    if (this.ctx) { if (this.ctx.state !== "running") await this.ctx.resume(); return; }
    this.ctx = new AudioContext({ sampleRate: RATE, latencyHint: "interactive" });
    await this.ctx.audioWorklet.addModule(new URL("./mixer-worklet.js", import.meta.url));
    this.node = new AudioWorkletNode(this.ctx, "chads-mixer", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    this.node.port.postMessage({ type: "init", module: mixModule, meta: mixMeta });
    this.node.port.onmessage = (e) => { this.stats = e.data; };
    this.node.connect(this.ctx.destination);
    this.warm();
  }
  // r252: the sounds of gunfire made ahead while the page has nothing to do, nearest first, so a
  // match's first shots do not wait for their waves.  What is not ready is made when it is heard.
  warm() {
    if (this.warming || !globalThis.requestIdleCallback) return;
    this.warming = true;
    const rows = [];
    for (let b = 0; b < 2; ++b) for (const k of [0, 1, 4]) for (let v = 0; v < 32; ++v) rows.push([k, 1, v, b]);
    for (let v = 0; v < VARIANTS; ++v) { for (const k of [0, 4]) { for (let b = 0; b < 3; ++b) rows.unshift([k, 2, v, b], [k, 3, v, b]); for (let b = 3; b < BANDS; ++b) rows.push([k, 4, v, b]); } rows.unshift([6, LOOP, v, 0]); }
    const step = (idle) => {
      while (rows.length && idle.timeRemaining() > 9) this.wave(...rows.shift());
      if (rows.length) requestIdleCallback(step); else this.warming = false;
    };
    requestIdleCallback(step);
  }
  wave(kind, layer, variant, band, exploding = 0, muffled = 0) {
    const key = ((((layer * 32 + kind) * 2 + exploding) * 32 + variant) * BANDS + band) * 2 + muffled;
    let wave = this.cache.get(key);
    if (!wave) { wave = heard(kind, !!exploding, variant, band, .80 * this.volume, muffled === 1, layer); this.cache.set(key, wave); }
    return wave;
  }
  setVolume(percent) { if (percent !== this.volume * 100) { this.volume = percent / 100; this.cache.clear(); } }
  // Carries out a command list: op 1 = start a sound (kind, exploding, take, distance band,
  // r236 side: 0 the middle, else 1 + 0..16).
  run(list) {
    if (!this.node || !this.volume) return;
    for (let at = 0; at + 8 <= list.length; at += 8) {
      const op = list[at]; if (op !== 1 && op !== 3) continue;
      // r252: byte 2 the blast flag + 2 * the layer (op 3: the seat whose jetpack loop goes on), byte 6 the muffle flag + 2 * the level
      const kind = list[at + 1], exploding = op === 3 ? 0 : list[at + 2] & 1, layer = op === 3 ? LOOP : list[at + 2] >> 1, variant = list[at + 3], band = list[at + 4], muffled = list[at + 6] & 1;
      const level = Math.min(list[at + 6] >> 1, 64) || 64;
      if (kind > LAST_KIND || layer > ORB || variant >= (layer === 1 ? VARIANTS * 8 : layer === ORB ? VARIANTS * 3 : VARIANTS) || band >= BANDS) continue;
      const wave = this.wave(kind, layer, variant, band, exploding, muffled);
      const side = list[at + 5] >= 1 && list[at + 5] <= 17 ? list[at + 5] - 1 : 8;
      if (op === 3) {                                                  // the wave goes along only when it changed
        const loop = list[at + 2], same = this.loops.get(loop) === wave; this.loops.set(loop, wave);
        this.node.port.postMessage({ type: "loop", loop, pcm: same ? null : wave, side, level }); continue;
      }
      this.node.port.postMessage({ type: "play", pcm: wave, side, level });
      ++this.started;
    }
  }
}
export { DRY };
