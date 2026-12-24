// The game's sounds (arena-audio-native.cpp r204 in JS): every gunshot, rocket, grenade,
// explosion and the jetpack synthesised as the native game makes them (same MT19937 noise, same
// numbers, 16-bit PCM at 22,050 Hz, four takes, six distance bands with their gain, low-pass and
// 343 m/s delay), chosen by the same rules from each new snapshot (projectiles and explosions by
// identity, shots by their line, the sniper's barrel stretch, jetpack bursts every sixth draining
// snapshot, a cough when the tank runs dry, the click of an empty tank) and mixed by the native
// mixer's own Mosaic body (chads-mix.hlir on WASM) in 512-sample blocks in an AudioWorklet.
// r213: the choosing is no longer here. The Mosaic module chads-sound-cues decides and writes a
// command list; Sound.run carries it out.
import { Random } from "./fx.js";
import { MosaicInstance, Words } from "../engine/mosaic.js";
import { WIRE_BYTES } from "../engine/world.js";

const TAU = 6.28318530717958647692, RATE = 22050;
const ROCKET = 2, GRENADE = 3, WRECK = 4, SNIPER = 4, ENEMY = 5, JET = 6, SPUTTER = 7, DRY = 8;
const VARIANTS = 4, BANDS = 6, SPEED = 343;
const TAKE_PITCH = [1, 0.93, 1.07, 0.965], TAKE_CRACK = [1, 0.86, 1.12, 0.94];
const BAND_GAIN = [1, 0.80, 0.60, 0.42, 0.27, 0.14], BAND_FILTER = [1, 0.62, 0.42, 0.29, 0.20, 0.14];
const GUNS = [{ duration: .10, crack: .50, thump: .30, tail: .34, decay: 26, reach: 70 },
              { duration: .12, crack: .52, thump: .40, tail: .40, decay: 22, reach: 70 },
              { duration: .32, crack: .62, thump: .55, tail: .50, decay: 9, reach: 110 },
              { duration: .12, crack: .46, thump: .36, tail: .38, decay: 22, reach: 60 }];
const gunshot = (kind) => (kind === 0 ? GUNS[0] : kind === 1 ? GUNS[1] : kind === SNIPER ? GUNS[2] : kind === ENEMY ? GUNS[3] : null);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
function nearbyint(x) { const r = Math.round(x); return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r; }
const pcm = (level) => nearbyint(level * 32767) | 0;

function jetSample(kind, variant, gain) {
  const pitch = TAKE_PITCH[variant];
  const duration = (kind === JET ? .26 : kind === SPUTTER ? .42 : .08) / pitch;
  const count = nearbyint(RATE * duration) | 0;
  const out = new Int16Array(count);
  const rng = new Random((1000 + kind * 37 + variant * 7919) >>> 0);
  let body = 0, low = 0, phase = 0;
  for (let i = 0; i < count; ++i) {
    const t = i / RATE, tp = t * pitch;
    const noise = -1 + 2 * rng.next();
    body += .35 * pitch * (noise - body);
    low += .045 * (noise - low);
    let level;
    if (kind === JET) {
      phase += TAU * (62 * pitch) / RATE;
      const fade = Math.min(1, t / .035, (duration - t) / .035);
      // r208: thrust at .35 of its r204 level (about 9 dB down), as the native audio.
      level = .35 * (.30 * body + .55 * low + .05 * Math.sin(phase)) * fade;
    } else if (kind === SPUTTER) {
      let cough = 0;
      for (let k = 0; k < 3; ++k) { const at = tp - .02 - .11 * k; if (at >= 0) cough += (.55 - .12 * k) * Math.exp(-38 * at); }
      const sigh = .18 * Math.exp(-9 * Math.max(0, tp - .30));
      const fade = Math.min(1, (duration - t) / .02);
      level = (cough * (.6 * body + .4 * low) + sigh * body * (tp > .30 ? 1 : 0)) * fade;
    } else {
      level = .7 * noise * Math.exp(-260 * tp) + .10 * body * Math.exp(-45 * tp);
    }
    out[i] = pcm(clamp(level * gain, -.94, .94));
  }
  return out;
}

function sample(kind, exploding, gain, variant = 0) {
  const pitch = TAKE_PITCH[variant];
  const gun = exploding ? null : gunshot(kind);
  const duration = (gun ? gun.duration : exploding ? (kind === ROCKET || kind === WRECK ? .60 : .40) : (kind === ROCKET ? .24 : .09)) / pitch;
  const count = nearbyint(RATE * duration) | 0;
  const out = new Int16Array(count);
  const rng = new Random((kind * 3 + (exploding ? 1 : 0) + 7919 * variant) >>> 0);
  const crackTake = TAKE_CRACK[variant];
  let body = 0, phase = 0;
  for (let i = 0; i < count; ++i) {
    const t = i / RATE * pitch;
    const noise = -1 + 2 * rng.next();
    body += (exploding ? .071 : .19) * pitch * (noise - body);
    const frequency = (gun ? 85 + 300 * Math.exp(-45 * t) : exploding ? (36 + 71 * Math.exp(-15 * t)) : (130 + 210 * Math.exp(-25 * t))) * pitch;
    phase += TAU * frequency / RATE;
    const attack = Math.min(1, t * 800);
    const finish = Math.min(1, Math.max(0, (duration * pitch - t) * 27));
    let pop, punch, tail;
    if (gun) {
      pop = gun.crack * crackTake * noise * Math.exp(-70 * t);
      punch = gun.thump * Math.sin(phase) * Math.exp(-30 * t);
      tail = gun.tail * body * Math.exp(-gun.decay * t);
    } else if (exploding) {
      pop = (kind === GRENADE ? .63 : .45) * crackTake * noise * Math.exp(-86 * t);
      punch = .43 * Math.sin(phase) * Math.exp(-t * (kind === GRENADE ? 12 : 8));
      tail = .59 * body * Math.exp(-4.8 * t);
    } else {
      pop = .12 * noise * Math.exp(-33 * t);
      punch = (kind === ROCKET ? .23 : .066) * Math.sin(phase) * Math.exp(-13 * t);
      tail = .38 * body * Math.exp(-8.1 * t);
    }
    out[i] = pcm(clamp((pop + punch + tail) * attack * finish * gain, -.94, .94));
  }
  return out;
}

function reachOf(kind, exploding) {
  if (exploding) return 115;
  if (kind === JET || kind === SPUTTER) return 45;
  if (kind === DRY) return 1;
  const gun = gunshot(kind);
  return gun ? gun.reach : 30;
}

// A take as heard from band b (arena_audio_sample_heard without the WAVE header).
export function heard(kind, exploding, variant, band, gain) {
  const level = gain * BAND_GAIN[band];
  const wave = kind >= JET ? jetSample(kind, variant, level) : sample(kind, exploding, level, variant);
  if (band === 0) return wave;
  const delay = nearbyint((band + .5) / BANDS * reachOf(kind, exploding) / SPEED * RATE) | 0;
  const out = new Int16Array(delay + wave.length + 64);
  let y = 0;
  const a = BAND_FILTER[band];
  for (let i = 0; i < wave.length + 64; ++i) {
    const x = i < wave.length ? wave[i] : 0;
    y += a * (x - y);
    out[delay + i] = nearbyint(clamp(y, -32767, 32767)) | 0;
  }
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
  observe(wire, ear) { return this.list(this.words.reset().w(1).f(ear[0]).f(ear[1]).f(ear[2]).bytes(new Uint8Array(wire, 0, WIRE_BYTES))); }
  play(kind) { return this.list(this.words.reset().w(2).w(kind)); }
  reset() { this.list(this.words.reset().w(3)); }
}

// The page's sound: an AudioContext at the mixer's 22,050 Hz and the worklet that mixes.
export class Sound {
  constructor() { this.ctx = null; this.node = null; this.cache = new Map(); this.volume = 1; this.cues = null; this.started = 0; }
  async start(mixModule, mixMeta) {
    if (this.ctx) { if (this.ctx.state !== "running") await this.ctx.resume(); return; }
    this.ctx = new AudioContext({ sampleRate: RATE, latencyHint: "interactive" });
    await this.ctx.audioWorklet.addModule(new URL("./mixer-worklet.js", import.meta.url));
    this.node = new AudioWorkletNode(this.ctx, "chads-mixer", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
    this.node.port.postMessage({ type: "init", module: mixModule, meta: mixMeta });
    this.node.port.onmessage = (e) => { this.stats = e.data; };
    this.node.connect(this.ctx.destination);
  }
  setVolume(percent) { if (percent !== this.volume * 100) { this.volume = percent / 100; this.cache.clear(); } }
  // Carries out a command list: op 1 = start a sound (kind, exploding, take, distance band).
  run(list) {
    if (!this.node || !this.volume) return;
    for (let at = 0; at + 8 <= list.length; at += 8) {
      if (list[at] !== 1) continue;
      const kind = list[at + 1], exploding = list[at + 2], variant = list[at + 3], band = list[at + 4];
      if (kind > DRY || exploding > 1 || variant >= VARIANTS || band >= BANDS) continue;
      const key = ((kind * 2 + exploding) * VARIANTS + variant) * BANDS + band;
      let wave = this.cache.get(key);
      if (!wave) { wave = heard(kind, !!exploding, variant, band, .80 * this.volume); this.cache.set(key, wave); }
      this.node.port.postMessage({ type: "play", pcm: wave });
      ++this.started;
    }
  }
}
export { DRY };
