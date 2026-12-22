// The game's music (chads-music-native.cpp, ChadsMusic) in the browser.
//
// Native: the launcher plays one of two pinned MP3s from assets/audio and switches between them:
// title() plays "the-good-fight-w-intro.mp3" on the title screen, gameplay() plays
// "chads-gameplay-loop.mp3" in every match (Bot Battle, Multiplayer, a joined game, a replay), and
// stop() is silence (quit). A switch is a hard cut: the old stream is reset (waveOutReset) and the
// new one starts from its beginning; asking for the track already playing changes nothing. A track
// loops for ever by seeking back to its start. The stream's 16-bit samples are scaled by
// master_volume * music_volume / 10000, read from the saved settings as each buffer is filled; the
// Windows mixer and other applications are left alone. Both files are pinned by sha256: a file that
// differs is not played.
//
// Here: the same files, bytes and hashes (site/music/), the same per-screen choice, the same hard
// cut, the same whole-file loop and the same gain (applied live). A browser plays no sound before
// the person has acted on the page, so the first title music waits for the music button (title
// screen, top right); after that, the tracks follow the screens on their own.
export const TRACKS = {
  title: { url: "music/the-good-fight-w-intro.mp3", sha256: "cfa0e623e03b010380baefaf6301ee8f766ff85aeb466298135653e07cf00a70" },
  gameplay: { url: "music/chads-gameplay-loop.mp3", sha256: "0fea397212f955c83549f61a91ad8268e011d95994f7772a657593e64474df83" },
};

const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");

export class Music {
  constructor() {
    this.ctx = null; this.gain = null; this.source = null;
    this.buffers = new Map();         // role -> AudioBuffer (decoded once)
    this.loading = new Map();         // role -> Promise<AudioBuffer>
    this.requested = null;            // "title" | "gameplay" | null (stop)
    this.current = null;              // the role whose source is playing
    this.volume = 0.28;               // master * music / 10000
    this.unlocked = false;            // the person has acted (a click, a key) and playback was allowed
    this.userStopped = false;         // the music button was pressed to stop
    this.listeners = new Set();
    this.log = [];                    // for checks: [{at, what, role, gesture}]
  }
  on(f) { this.listeners.add(f); }
  emit(what, extra = {}) {
    const entry = { at: Math.round(performance.now()), what, role: this.requested, ...extra };
    this.log.push(entry); if (this.log.length > 200) this.log.shift();
    for (const f of this.listeners) f(entry);
  }
  get playing() { return !!this.source && this.ctx && this.ctx.state === "running"; }
  setVolume(master, music) {
    this.volume = (master * music) / 10000;
    if (this.gain) this.gain.gain.value = this.volume;
  }
  async fetchTrack(role) {
    if (this.buffers.has(role)) return this.buffers.get(role);
    if (!this.loading.has(role)) {
      this.loading.set(role, (async () => {
        const t = TRACKS[role];
        const r = await fetch(t.url);
        if (!r.ok) throw new Error(`${t.url}: HTTP ${r.status}`);
        const bytes = await r.arrayBuffer();
        // pinned_file: the bytes must be the ones the native game pins.
        if (hex(await crypto.subtle.digest("SHA-256", bytes)) !== t.sha256) throw new Error(`${t.url}: not the pinned file`);
        const buffer = await this.ctx.decodeAudioData(bytes);
        this.buffers.set(role, buffer);
        return buffer;
      })());
      this.loading.get(role).catch(() => this.loading.delete(role));
    }
    return this.loading.get(role);
  }
  ensureContext() {
    if (this.ctx) return;
    this.ctx = new AudioContext({ latencyHint: "playback" });
    this.gain = this.ctx.createGain();
    this.gain.gain.value = this.volume;
    this.gain.connect(this.ctx.destination);
  }
  // Starts (or keeps) a role. gesture: called from a click or key handler. Resolves to true when the
  // music is running, false when the browser refused it (no gesture yet) or the person stopped it.
  async play(role, { gesture = false } = {}) {
    this.requested = role;
    if (!role) { this.cut(); this.emit("stop"); return false; }
    if (this.userStopped && !gesture) { this.emit("held", { reason: "stopped by the music button" }); return false; }
    if (gesture) this.userStopped = false;
    this.ensureContext();
    if (this.ctx.state !== "running") {
      try { await Promise.race([this.ctx.resume(), new Promise((r) => setTimeout(r, 400))]); } catch { /* refused */ }
    }
    if (this.ctx.state !== "running") { this.emit("refused", { gesture }); return false; }
    this.unlocked = true;
    if (this.current === role && this.source) { this.emit("kept", { gesture }); return true; }
    let buffer;
    try { buffer = await this.fetchTrack(role); } catch (e) { this.emit("error", { message: String(e.message || e) }); return false; }
    if (this.requested !== role) return false;          // switched while loading
    this.cut();
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;                                 // the whole file, from its start, for ever
    source.connect(this.gain);
    source.start();
    this.source = source; this.current = role;
    this.emit("started", { gesture });
    return true;
  }
  // The music button: start the title music, or stop what plays.
  async toggle(role) {
    if (this.source && this.ctx && this.ctx.state === "running") {
      this.userStopped = true; this.cut(); this.emit("stopped by button"); return false;
    }
    return this.play(role, { gesture: true });
  }
  cut() {                                               // waveOutReset: a hard cut
    if (this.source) { try { this.source.stop(); } catch { /* stopped */ } this.source.disconnect(); }
    this.source = null; this.current = null;
  }
}
