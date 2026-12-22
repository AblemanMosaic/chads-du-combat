// The game's sounds (arena-audio-native.cpp r204 in JS): every gunshot, rocket, grenade,
// explosion and the jetpack synthesised as the native game makes them (same MT19937 noise, same
// numbers, 16-bit PCM at 22,050 Hz, four takes, six distance bands with their gain, low-pass and
// 343 m/s delay), chosen by the same rules from each new snapshot (projectiles and explosions by
// identity, shots by their line, the sniper's barrel stretch, jetpack bursts every sixth draining
// snapshot, a cough when the tank runs dry, the click of an empty tank) and mixed by the native
// mixer's own Mosaic body (chads-mix.hlir on WASM) in 512-sample blocks in an AudioWorklet.
import { Random } from "./fx.js";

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

function bandOf(distance, reach) {
  if (!(distance >= 0) || distance >= reach) return -1;
  return Math.min(BANDS - 1, Math.trunc(BANDS * distance / reach));
}

const FNV = 1099511628211n, M64 = (1n << 64n) - 1n;
const llround = (x) => Math.sign(x) * Math.round(Math.abs(x));

// The cue rules (Audio::take and arena_audio_observe / _play) over wire snapshots.
export class SoundRules {
  constructor() {
    this.observed = new Set(); this.shots = new Set();
    this.lastTake = new Int32Array(18); this.pick = 0x9e3779b9;
    this.fuel = new Float64Array(20).fill(-1); this.draining = new Int32Array(20);
  }
  take(kind, exploding) {
    const i = kind * 2 + exploding;
    let p = this.pick >>> 0;
    p = (p ^ (p << 13)) >>> 0; p = (p ^ (p >>> 17)) >>> 0; p = (p ^ (p << 5)) >>> 0;
    this.pick = p;
    const next = (this.lastTake[i] + 1 + (p % (VARIANTS - 1))) % VARIANTS;
    this.lastTake[i] = next;
    return next;
  }
  play(kind) { return [{ kind, exploding: 0, variant: this.take(kind, 0), band: 0 }]; }
  observe(wire, ear) {
    const w = new DataView(wire);
    const cues = [], current = new Set();
    const consider = (identity, kind, exploding, age, p) => {
      current.add(identity);
      if (this.observed.has(identity) || age > .22) return;
      const band = bandOf(Math.hypot(ear[0] - p[0], ear[1] - p[1], ear[2] - p[2]), exploding ? 115 : 30);
      if (band < 0) return;
      cues.push({ kind, exploding: exploding ? 1 : 0, variant: this.take(kind, exploding ? 1 : 0), band });
    };
    const np = w.getUint32(44, true), ne = w.getUint32(48, true), nf = w.getUint32(40, true);
    for (let i = 0; i < np; ++i) {
      const o = 8688 + 64 * i, kind = w.getInt32(o + 4, true);
      consider(w.getInt32(o, true), kind, false, (kind === ROCKET ? 2.25 : 2.35) - w.getFloat64(o + 56, true),
               [w.getFloat64(o + 8, true), w.getFloat64(o + 16, true), w.getFloat64(o + 24, true)]);
    }
    for (let i = 0; i < ne; ++i) {
      const o = 9456 + 64 * i;
      consider(w.getInt32(o, true), w.getInt32(o + 4, true), true, w.getFloat64(o + 56, true),
               [w.getFloat64(o + 8, true), w.getFloat64(o + 16, true), w.getFloat64(o + 24, true)]);
    }
    const shots = new Set();
    for (let i = 0; i < nf; ++i) {
      const o = 7792 + 56 * i, kind = w.getInt32(o, true);
      const start = [w.getFloat64(o + 8, true), w.getFloat64(o + 16, true), w.getFloat64(o + 24, true)];
      const end = [w.getFloat64(o + 32, true), w.getFloat64(o + 40, true), w.getFloat64(o + 48, true)];
      let key = 1469598103934665603n;
      key = ((key ^ BigInt(kind >>> 0)) * FNV) & M64;
      for (let a = 0; a < 3; ++a) {
        key = ((key ^ BigInt.asUintN(64, BigInt(llround(start[a] * 1000)))) * FNV) & M64;
        key = ((key ^ BigInt.asUintN(64, BigInt(llround(end[a] * 1000)))) * FNV) & M64;
      }
      while (shots.has(key)) key = ((key ^ 0x9e3779b97f4a7c15n) * FNV) & M64;
      shots.add(key);
      if (this.shots.has(key)) continue;
      const gun = gunshot(kind);
      if (!gun) continue;
      if (kind === 4) {
        let barrel = false;
        for (let s = 0; s < 20 && !barrel; ++s) {
          const p = 64 + 128 * s;
          barrel = !!w.getUint32(p, true) && w.getInt32(p + 20, true) === 4
            && Math.hypot(start[0] - w.getFloat64(p + 48, true), start[2] - w.getFloat64(p + 56, true)) <= 3.2
            && Math.abs(start[1] - w.getFloat64(p + 88, true) - 1.86) <= 2.2;
        }
        if (!barrel) continue;
      }
      const band = bandOf(Math.hypot(ear[0] - start[0], ear[1] - start[1], ear[2] - start[2]), gun.reach);
      if (band < 0) continue;
      cues.push({ kind, exploding: 0, variant: this.take(kind, 0), band });
    }
    for (let s = 0; s < 20; ++s) {
      const p = 64 + 128 * s;
      const fuel = w.getFloat64(p + 104, true), was = this.fuel[s];
      const flying = !!w.getUint32(p, true) && w.getInt32(p + 4, true) > 0 && w.getInt32(p + 28, true) < 0 && Number.isFinite(fuel);
      this.fuel[s] = flying ? fuel : -1;
      const draining = flying && was >= 0 && fuel < was - 1e-9;
      const run = this.draining[s] = draining ? this.draining[s] + 1 : 0;
      if (!draining) continue;
      const band = bandOf(Math.hypot(ear[0] - w.getFloat64(p + 48, true), ear[1] - w.getFloat64(p + 88, true) - 1.2, ear[2] - w.getFloat64(p + 56, true)), 45);
      if (band < 0) continue;
      if (fuel <= 0) cues.push({ kind: SPUTTER, exploding: 0, variant: this.take(SPUTTER, 0), band });
      else if (run % 6 === 1) cues.push({ kind: JET, exploding: 0, variant: this.take(JET, 0), band });
    }
    this.shots = shots;
    this.observed = current;
    return cues;
  }
}

// The page's sound: an AudioContext at the mixer's 22,050 Hz and the worklet that mixes.
export class Sound {
  constructor() { this.ctx = null; this.node = null; this.cache = new Map(); this.volume = 1; this.rules = new SoundRules(); this.started = 0; }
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
  play(cues) {
    if (!this.node || !this.volume) return;
    for (const c of cues) {
      const key = ((c.kind * 2 + c.exploding) * VARIANTS + c.variant) * BANDS + c.band;
      let wave = this.cache.get(key);
      if (!wave) { wave = heard(c.kind, !!c.exploding, c.variant, c.band, .80 * this.volume); this.cache.set(key, wave); }
      this.node.port.postMessage({ type: "play", pcm: wave });
      ++this.started;
    }
  }
}
export { DRY };
