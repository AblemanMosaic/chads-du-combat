// The page: the native title (title.js) and the frame loop of arena-native-smoke.cpp in the
// browser. The match runs in a worker (worker.js: world-match.wasm, 30 Hz, a snapshot per tick);
// this thread draws as the native game does: the last two snapshots smoothed by the time since
// the newer one arrived (smooth.js), the player's own position predicted ahead of the last tick
// (motion.js, world-motion.wasm), the view composed by world-view.wasm, the effect sprites
// (fx.js), the HUD from the chads-hud-layout.wasm body (hud.js) with the native loop's own
// additions (the match menu, the kill cam and match stats banners and panel, the replay timeline,
// the talk lines, the FPS label), drawn by the WebGL2 renderer; sound from audio.js.
import { readVisualPack, readCastPack } from "./packs.js";
import { ArenaRenderer } from "./render.js";
import { ViewComposer } from "./view.js";
import { smoothSnapshot, remainder } from "./smooth.js";
import { fxSprites } from "./fx.js";
import { Hud } from "./hud.js";
import { Control, VK } from "./controls.js";
import { Sound, SoundCues, DRY } from "./audio.js";
import { saveReplay, listReplays, loadReplay, pruneReplays } from "./replays.js";
import { controlBytes } from "../engine/engine.js";
import { worldRecords, hudMap, wireSnapshot, MAP_KEYS, MAP_TITLES, WIRE_BYTES, PLAYERS } from "../engine/world.js";
import { ReplayScan, snapOf, seatName, SHORT_WEAPONS, MODE_TEAMS, lround } from "./stats.js";
import { KillCam, statsRows } from "./killcam.js";
import { MatchMenu } from "./menu.js";
import { Prediction } from "./motion.js";
import { Title, Reel } from "./title.js";
import * as video from "./settings.js";
import * as contacts from "./contacts.js";
import { Music } from "./music.js";
import { Invite, Joiner, WindowsLink, windowsAddress, forwardAnswer, codeFromText, testConnection, connectionText } from "./lan.js";
import { LanScreens } from "./lanui.js";
import { canonical, delta, undelta, frame as wireFrame, frames as wireFrames, snapshotOf, controlPacket, pack,
         FRAME_SNAPSHOT, FRAME_NOTICE, MAX_MESSAGE } from "../engine/wire.js";

const $ = (id) => document.getElementById(id);
const canvas = $("view"), titleCanvas = $("title"), statusLine = $("status");
const params = new URLSearchParams(location.search);
const TAU = 2 * Math.PI, W = 1200, H = 675;
const SPEEDS = [0.5, 1, 2, 4];                       // replay speed steps -1..2, as native
const TIMELINE = { left: 330, right: 870, top: 94, low: 102 };

const S = {
  phase: "title", mode: "battle", cfg: null, map: -1, replayId: null, replayTicks: 0,
  prior: null, current: null, changedAt: 0, hasPrior: false,
  watchSeat: -1, watchStep: 0, takePending: false, seatRequest: -1, seatRequestAt: 0, ownSlot: 0,
  watchCam: { ready: false, seat: -1, deaths: -1, yaw: 0, pitch: 0 },
  mouseMode: 0, locked: false, rightAim: false, leftDown: false, dragDistance: 0, firePending: false,
  paused: false, cameraIndex: 3, scopeFov: 24,
  travelPending: false, travelTo: -1, travelPress: 0,
  talkNear: -1, talkOpen: -1, talkLine: null,
  events: [], tick: 0, hash: "", stream: "", hashes: [], speedStep: 0, speed: 1, replayPaused: false, replayEnd: false,
  highlightPlaying: -1, highlightNoticeUntil: -1, replayScan: null,
  frameMs: [], tickMs: [], composeMs: [], lastFrame: 0, lastDrawn: 0, fps: 0, fpsFrames: 0, fpsStarted: 0,
  dryPress: 0xffffffff, label: "", tilesInfo: {}, metrics: { frames: 0 }, verified: null,
  settings: video.load(),
};
window.__game = S;   // for checks in the browser pane

async function fetchBytes(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.arrayBuffer();
}
const fetchJson = async (url) => JSON.parse(new TextDecoder().decode(await fetchBytes(url)));

let worker, renderer, view, hud, control, sound, records, modules, tilesManifest, viewModule, prediction, inputModuleCompiled;
let scan = new ReplayScan(), killcam = new KillCam(), menu, title;
const rows = new Float32Array(768 * 16);
let hudBuffer = null;
const rendered = new ArrayBuffer(WIRE_BYTES);

// --- the title: shown at once, the reel and the game load behind it ---------------------------
const reel = new Reel();
title = new Title(titleCanvas, reel, {
  play: (o) => play(o),
  replays: async (n) => (await booted, (await listReplays()).slice(0, n)),
  settings: (s, changed) => { S.settings = s; applySettings(changed); },
  quit: () => {
    statusLine.textContent = "Closed. Press a key or click to return to the title.";
    S.musicBeforeQuit = music.playing; music.play(null);          // native: music.stop() as the title closes
  },
  join: () => openJoin(),
  testConnection: async () => connectionText(await testConnection()),
});
S.title = title;
reel.load("assets/title-reel-web.pack").catch((e) => { statusLine.textContent = "The title reel could not load: " + e.message; });

// --- music (music.js): the title's music button; the tracks follow the screens after that ------
const music = new Music();
S.music = music;
music.setVolume(S.settings.master_volume, S.settings.music_volume);
const musicButton = $("music"), ui = $("ui");
S.inputLog = [];                              // the person's last presses (for the music evidence)
for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, (e) => {
  S.inputLog.push({ type, at: Math.round(performance.now()), target: e.target && e.target.id || e.target.tagName });
  if (S.inputLog.length > 40) S.inputLog.shift();
}, true);
function showMusicState() {
  const on = music.playing;
  musicButton.setAttribute("aria-pressed", on ? "true" : "false");
  const name = on ? "Stop music" : "Play music";
  musicButton.setAttribute("aria-label", name); musicButton.title = name;
  musicButton.hidden = S.phase !== "title";
}
music.on(showMusicState);
showMusicState();
musicButton.addEventListener("click", async (e) => {
  e.stopPropagation();
  await music.toggle(S.phase === "title" ? "title" : "gameplay");
  showMusicState();
});
// After a match: back on the title the music starts by itself (the person has acted by then);
// if the browser still refuses, the button stays ready to start it.
async function titleMusic() {
  const ok = await music.play("title");
  showMusicState();
  return ok;
}
const lanScreens = new LanScreens(ui);
S.lanScreens = lanScreens;

async function boot() {
  const t0 = performance.now();
  statusLine.textContent = "Loading the Mosaic modules and the arena packs...";
  const names = ["world-match-web", "world-match-tiles", "world-view", "chads-hud-layout", "chads-mix", "arena-input", "world-motion", "chads-sound-cues"];
  const [bins, metas, worlds, visual, cast, manifest] = await Promise.all([
    Promise.all(names.map((n) => fetchBytes(`modules/${n}.wasm`))),
    Promise.all(names.map((n) => fetchJson(`modules/${n}.json`))),
    fetchBytes("data/arena-worlds.pack"), fetchBytes("assets/arena-visuals.pack"), fetchBytes("assets/arena-cast.pack"),
    fetchJson("data/tiles/tiles.json")]);
  tilesManifest = manifest;
  modules = Object.fromEntries(names.map((n, i) => [n, { bytes: bins[i], meta: metas[i] }]));
  records = worldRecords(worlds);
  renderer = new ArenaRenderer(canvas, readVisualPack(visual), readCastPack(cast));
  viewModule = await WebAssembly.compile(modules["world-view"].bytes);
  view = new ViewComposer(viewModule, modules["world-view"].meta);
  hud = new Hud(await WebAssembly.compile(modules["chads-hud-layout"].bytes), modules["chads-hud-layout"].meta);
  inputModuleCompiled = await WebAssembly.compile(modules["arena-input"].bytes);
  control = new Control(inputModuleCompiled, modules["arena-input"].meta, 0);
  prediction = new Prediction(await WebAssembly.compile(modules["world-motion"].bytes), modules["world-motion"].meta);
  sound = new Sound();
  sound.cues = new SoundCues(await WebAssembly.compile(modules["chads-sound-cues"].bytes), modules["chads-sound-cues"].meta);
  S.sound = sound;
  menu = new MatchMenu({
    get settings() { return S.settings; },
    apply: (changed) => applySettings(changed),
    resume: () => closeMenu(),
    quit: () => quitMatch(),
    travel: (to) => {
      if (S.travelPending || S.travelPress >= 0x7fffffff) return false;
      S.travelTo = to; ++S.travelPress; S.travelPending = true;
      return true;
    },
    mapId: () => (S.current ? new DataView(S.current).getUint32(0, true) : S.map),
    replay: () => S.mode === "replay",
    camera: () => S.cameraIndex,
    scopeFov: () => S.scopeFov,
    lanHost: () => !!(S.lan && S.mode !== "replay" && S.mode !== "client"),
    invite: () => openInvite(),
  });
  S.menu = menu;
  worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  worker.onmessage = onWorker;
  worker.postMessage({ type: "init", match: modules["world-match-web"].bytes.slice(0), matchMeta: modules["world-match-web"].meta,
                       tiles: modules["world-match-tiles"].bytes.slice(0), tilesMeta: modules["world-match-tiles"].meta,
                       worlds: worlds.slice(0) });
  await waitFor("ready");
  S.metrics.bootMs = Math.round(performance.now() - t0);
  applySettings("all");
  statusLine.textContent = `Ready (${S.metrics.bootMs} ms).`;
}

const waiters = new Map();
function waitFor(type) { return new Promise((resolve, reject) => waiters.set(type, { resolve, reject })); }

function onWorker(e) {
  const m = e.data;
  const w = waiters.get(m.type);
  if (w) { waiters.delete(m.type); w.resolve(m); }
  if (m.type === "error") {
    statusLine.textContent = "Engine stopped: " + m.message.split("\n")[0];
    console.error(m.message);
    for (const x of waiters.values()) x.reject(new Error(m.message));
    waiters.clear();
  } else if (m.type === "progress") {
    statusLine.textContent = m.stage === "tiles" ? `Building the bots' sight tiles in Mosaic... ${(100 * m.fraction).toFixed(0)}%`
      : m.stage === "scan" ? `Reading the replay's highlights... ${(100 * m.fraction).toFixed(0)}%`
      : `Seeking... ${(100 * m.fraction).toFixed(0)}%`;
  } else if (m.type === "snapshot") onSnapshot(m);
  else if (m.type === "events") {
    for (const ev of m.events) S.events.push(ev);
  } else if (m.type === "scan") S.replayScan = m.scan;
  else if (m.type === "replay-end") { S.replayEnd = true; checkReplayEnd(); }
  else if (m.type === "tiles-digest") S.tilesInfo.builtSha256 = m.sha256;
  else if (m.type === "peer-seat") hostPeerSeat(m.id, m.seat);
  else if (m.type === "peer-full") hostPeerRefuse(m.id, "The match is full.");
  else if (m.type === "peer-timeout" || m.type === "peer-bad") hostPeerEnd(m.id, m.type === "peer-bad" ? "sent a bad control line" : "timed out");
}

// --- settings (chads_video::Settings in localStorage), applied at once ------------------------
function applySettings(changed) {
  const s = S.settings;
  music.setVolume(s.master_volume, s.music_volume);                                   // native: master x music
  if (sound) sound.setVolume(Math.floor(s.master_volume * s.effects_volume / 100));   // native: master x effects
  if (changed === "all" || changed === "camera") S.cameraIndex = s.camera;
  if (changed === "all" || changed === "scope") S.scopeFov = s.scope_fov;
  if (changed === "fullscreen") setFullscreen(s.fullscreen);
}
function setFullscreen(on) {
  try {
    if (on && !document.fullscreenElement) $("stage").requestFullscreen().catch(() => {});
    else if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  } catch { /* not allowed here */ }
}

// --- a snapshot: what the native loop does when the host's snapshot changes --------------------
// A snapshot is a match frame from this page's worker (host, practice, a replay of inputs), or a
// decoded wire snapshot (m.wire: a joined match's, or a joined replay's frames).
function onSnapshot(m) {
  const frameBytes = m.wire ? null : new Uint8Array(m.frame), smoke = m.wire ? null : new Uint8Array(m.smoke);
  const wire = m.wire || wireSnapshot(frameBytes, smoke, m.smokeCount, m.bots, m.local);
  if (!wire) return;
  if (m.peers && S.lan && frameBytes) hostSend(m, frameBytes, smoke);
  if (m.tickMs !== undefined) { S.tickMs.push(m.tickMs); if (S.tickMs.length > 300) S.tickMs.shift(); }
  const live = S.mode !== "replay";
  const now = performance.now();
  S.prior = S.current;
  S.current = wire;
  S.hasPrior = !!S.prior && !m.started && !m.seeked;
  S.changedAt = now;
  S.tick = m.tick; S.hash = m.hash; S.stream = m.stream;
  if (m.tick % 300 === 0 && live) S.hashes.push([m.tick, m.hash]);
  if (!live) { S.verifiedChecks = m.replayChecked; if (m.replayDiverged) S.verified = false; }
  const w = new DataView(wire);
  const own = m.local;
  const ownBot = ((m.bots >>> own) & 1) === 1;
  if (live) {
    // r201: the stream's numbers and its last 5 s (the kill cam and the match stats).
    const t = m.tick / 30, snap = snapOf(wire);
    const added = scan.add(t, snap);
    killcam.observe(wire.slice(0), snap, t, added, scan.tracker);
    // The tick just made: the own seat's pose for the prediction (a host's own player only; a
    // native joining client draws its snapshots smoothed, without prediction).
    if (!ownBot && frameBytes) prediction.authority(frameBytes, own, m.jumpPress || 0, now);
  }
  if (S.firePending) { S.firePending = false; control.fire = false; }
  // Travel: the answer to the press, when the snapshot has seen it.
  if (S.travelPending && w.getUint32(12, true) >= S.travelPress) {
    S.travelPending = false; S.travelTo = -1;
    if (w.getInt32(20, true) === 1) closeMenu();
    else menu.notice = w.getInt32(20, true) === 2 ? "Be alive, on foot, and grounded." : "The arrival area is occupied.";
  }
  // Taking a seat: in the bot's body now, the controls start from where it faces.
  if (S.seatRequest >= 0 && own === S.seatRequest && !ownBot) {
    S.seatRequest = -1;
    control = new Control(inputModuleCompiled, modules["arena-input"].meta, w.getFloat64(64 + 128 * own + 64, true));
    prediction.reset();
  }
  const watching = ownBot || !live;
  S.watching = watching; S.ownSlot = own; S.botsMask = m.bots;
  if (watching) {
    selectWatch(wire);
    if (S.takePending && S.seatRequest < 0 && live) {
      S.seatRequest = S.watchSeat; S.seatRequestAt = now;
      if (S.mode === "client") ++S.client.travelPress;      // native: ++input.travel_press, sent as 16 + seat
      else worker.postMessage({ type: "input", request: S.seatRequest });
    }
    S.takePending = false;
  } else S.watchSeat = -1;
  if (S.seatRequest >= 0 && now - S.seatRequestAt > 4000) S.seatRequest = -1;
  const slot = watching ? S.watchSeat : own;
  setSlot(wire, slot);
  if (S.prior) setSlot(S.prior, slot);
  // Sound: everything new the listener can hear, from the watched player's head.
  if (sound.ctx && !m.seeked && !m.started) {
    const p = 64 + 128 * slot;
    const ear = [w.getFloat64(p + 48, true), w.getFloat64(p + 88, true) + 1.86, w.getFloat64(p + 56, true)];
    sound.run(sound.cues.observe(wire, ear));
  }
  if (m.started) { S.watchCam.ready = false; S.metrics.setupMs = Math.round(m.setupMs); }
  if (m.seeked) { S.replayEnd = false; S.metrics.lastSeekMs = Math.round(m.seekMs); statusLine.textContent = S.helpText; }
}
function setSlot(wire, slot) { new DataView(wire).setUint32(4, slot, true); }
// In a replay every player can be watched; in a Bot Battle, the bots (← → step through them).
function selectWatch(wire) {
  const w = new DataView(wire);
  const watchable = (seat) => seat >= 0 && seat < PLAYERS && w.getUint32(64 + 128 * seat, true)
    && (S.mode === "replay" || ((S.botsMask >>> seat) & 1));
  if (!watchable(S.watchSeat)) S.watchSeat = S.ownSlot;
  for (let step = 1; S.watchStep && step < PLAYERS; ++step) {
    const seat = (S.watchSeat + S.watchStep * step + PLAYERS) % PLAYERS;
    if (watchable(seat)) { S.watchSeat = seat; break; }
  }
  S.watchStep = 0;
}
const player = (wire, seat) => {
  const w = new DataView(wire), o = 64 + 128 * seat;
  return { present: w.getUint32(o, true), health: w.getInt32(o + 4, true), deaths: w.getInt32(o + 12, true),
           vehicle: w.getInt32(o + 28, true), x: w.getFloat64(o + 48, true), z: w.getFloat64(o + 56, true),
           yaw: w.getFloat64(o + 64, true), pitch: w.getFloat64(o + 72, true), fuel: w.getFloat64(o + 104, true) };
};

// --- the frame loop -------------------------------------------------------------------------
let previous = performance.now();
// ?drive=timer draws from a 16 ms timer instead of animation frames (a page that is not shown
// gets no animation frames; the browser-pane checks use it).
const schedule = params.get("drive") === "timer" ? () => setTimeout(() => frame(performance.now()), 16) : () => requestAnimationFrame(frame);
function frame(now) {
  schedule();
  // The frame cap (Video settings): no frame before its period is up.
  if (S.lastDrawn && now - S.lastDrawn < 1000 / S.settings.fps - 1.5) return;
  S.lastDrawn = now;
  drawFrame(now);
}
let killcamChangedAt = 0;
function drawFrame(now) {
  const elapsed = Math.min(0.1, Math.max(0, (now - previous) / 1000));
  if (S.lastFrame) { S.frameMs.push(now - S.lastFrame); if (S.frameMs.length > 600) S.frameMs.shift(); }
  S.lastFrame = now;
  previous = now;
  ++S.fpsFrames;
  if (!S.fpsStarted) S.fpsStarted = now;
  if (now - S.fpsStarted >= 500) { S.fps = Math.round(S.fpsFrames * 1000 / (now - S.fpsStarted)); S.fpsFrames = 0; S.fpsStarted = now; }
  if (S.phase === "title") { title.draw(now); return; }
  if (S.phase !== "playing" || !S.current) return;
  const t0 = performance.now();
  const live = S.mode !== "replay";
  // The player's controls, sent to the engine (applied at its next tick).
  let c = null;
  if (live && !S.watching) {
    c = control.frame(elapsed, !S.paused, S.rightAim, S.mouseMode === 0);
    if (S.firePending) { control.fire = true; c = control.frame(0, true, S.rightAim, S.mouseMode === 0); }
    // r204: jump pressed on an empty tank clicks.
    if (c.jump_press !== S.dryPress) {
      const first = S.dryPress === 0xffffffff;
      S.dryPress = c.jump_press;
      const me = player(S.current, S.ownSlot);
      if (!first && sound.ctx && !killcam.active && me.present && me.health > 0 && me.vehicle < 0 && me.fuel <= 0)
        sound.run(sound.cues.play(DRY));
    }
    if (S.travelPending) { c.travel_to = S.travelTo; c.travel_press = S.travelPress; }
    if (S.mode === "client") clientSend(c, now);
    else worker.postMessage({ type: "input", controls: controlBytes(c).buffer });
  } else if (S.mode === "client") clientSend(null, now);
  if (live) killcam.tick(S.tick / 30);
  // r201: the kill cam shows its clip in place of the stream, from the killer's seat.
  let wire = S.current, prior = S.hasPrior ? S.prior : null, changedAt = S.changedAt;
  if (killcam.active) {
    const self = player(S.current, killcam.self);
    const r = killcam.advance(elapsed, S.paused, new DataView(S.current).getUint32(8, true), self.health);
    if (r.over) {
      S.prior = S.current; S.hasPrior = true; S.changedAt = now; S.watchCam.ready = false; prediction.reset();
      prior = S.prior; changedAt = now;
    } else {
      if (r.changed) killcamChangedAt = now;
      wire = killcam.clip[r.index].wire.slice(0);
      prior = killcam.clip[r.index ? r.index - 1 : 0].wire.slice(0);
      setSlot(wire, killcam.killer); setSlot(prior, killcam.killer);
      changedAt = killcamChangedAt;
    }
  }
  const watchView = S.watching || killcam.active;
  const w = new DataView(wire);
  const slot = w.getUint32(4, true);
  const cam = control.camera();
  let yaw = cam.yaw, pitch = cam.pitch, heading = cam.heading;
  const speed = live ? 1 : S.speed;
  const since = Math.max(0, (now - changedAt) / 1000);
  if (watchView) {
    // The camera rides with the watched player: eased between the last two snapshots, then a
    // damped follow of about 0.1 s; a new player, a respawn or a turn of more than ~115° cuts.
    const p = 64 + 128 * slot;
    const wy = w.getFloat64(p + 64, true), wp = w.getFloat64(p + 72, true), deaths = w.getInt32(p + 12, true);
    let targetYaw = wy, targetPitch = wp;
    const blend = Math.min(1, since * 30 * speed);
    if (prior) {
      const b = new DataView(prior);
      if (b.getUint32(p, true) && b.getInt32(p + 12, true) === deaths) {
        const by = b.getFloat64(p + 64, true), bp = b.getFloat64(p + 72, true);
        targetYaw = by + remainder(wy - by, TAU) * blend;
        targetPitch = bp + (wp - bp) * blend;
      }
    }
    const cw = S.watchCam;
    const gap = Math.abs(remainder(targetYaw - cw.yaw, TAU));
    if (!cw.ready || cw.seat !== slot || cw.deaths !== deaths || gap > 2.0) { cw.yaw = targetYaw; cw.pitch = targetPitch; }
    else {
      const k = 1 - Math.exp(-elapsed / (gap > .6 ? .04 : .1));
      cw.yaw = remainder(cw.yaw + remainder(targetYaw - cw.yaw, TAU) * k, TAU);
      cw.pitch += (targetPitch - cw.pitch) * k;
    }
    cw.ready = true; cw.seat = slot; cw.deaths = deaths;
    yaw = heading = cw.yaw; pitch = cw.pitch;
  } else S.watchCam.ready = false;
  const alpha = Math.min(1, since * 30 * speed);
  const delay = Math.min(.08, since);
  smoothSnapshot(prior, wire, alpha, heading, rendered);
  // The own player's position ahead of the last tick (local prediction), on foot only; a joined
  // player's view is the smoothed snapshots alone, as the native client draws it.
  if (live && c && S.mode !== "client") {
    const me = player(S.current, S.ownSlot);
    const active = prediction.have && !watchView && me.present && me.health > 0 && me.vehicle < 0 && !S.paused;
    // Native caps a frame's step at 1.3 frame periods of the frame cap, the rate it presents at.
    // A page presents at most at the display's rate: the period is the longer of the two.
    const recent = S.frameMs.slice(-30).sort((a, b) => a - b);
    const shownRate = Math.min(S.settings.fps, recent.length ? 1000 / recent[recent.length >> 1] : S.settings.fps);
    const predicted = prediction.apply(rendered, slot, me, c, now, elapsed, shownRate, new DataView(S.current).getUint32(8, true), active, watchView);
    const shown = new DataView(rendered), o = 64 + 128 * slot;
    S.self = { predicted, shownX: shown.getFloat64(o + 48, true), shownZ: shown.getFloat64(o + 56, true), tickX: me.x, tickZ: me.z };
  } else if (watchView) prediction.ready = false;
  const scope = S.rightAim && cam.weapon === 4 && !watchView ? S.scopeFov : 0;
  const composed = view.compose(rendered, yaw, pitch, scope, S.cameraIndex, W, H);
  if (composed.status) { statusLine.textContent = `view refused (${composed.status})`; return; }
  const fx = fxSprites(rendered, composed.frame.eye, yaw, pitch, delay, rows) || { count: 0, alphaCount: 0 };
  hud.watchMode = killcam.active ? 3 : !live ? 2 : S.watching ? 1 : 0;
  const aligned = Math.abs(remainder(cam.heading - cam.yaw, TAU)) < .025 && Math.abs(cam.aimPitch - cam.pitch) < .025;
  const hs = hud.compose(wire, S.mapHud, { link: S.label, menu: S.paused ? 1 : 0, header: S.mouseMode === 2 ? 1 : 0,
                                          locked: S.mouseMode === 0 ? 1 : 0, aligned: watchView || aligned ? 1 : 0, scope });
  if (!hs) overlay(wire, live);
  const inst = hud.instances(hudBuffer);
  hudBuffer = inst.buffer;
  const stats = renderer.draw(composed.frame, null, rows, fx.count, fx.alphaCount, inst.data, inst.count);
  const cost = performance.now() - t0;
  S.composeMs.push(cost); if (S.composeMs.length > 600) S.composeMs.shift();
  S.metrics.frames++;
  S.metrics.last = { commands: stats.commands, sprites: fx.count, spans: inst.count, viewFuel: view.fuel, hudFuel: hud.fuel,
                     prediction: prediction.calls };
  if (S.metrics.frames % 15 === 0) info();
}

// The native loop's HUD additions, in its order: the replay timeline, the goal banner, the talk
// line, the match stats, the FPS label, the header strip, and the match menu when paused.
function overlay(wire, live) {
  const dv = new DataView(wire);
  const seconds = S.tick / 30, total = S.replayTicks / 30;
  if (!live && !S.paused) timeline(total);
  let goal = "";
  if (killcam.active) goal = killcam.banner;
  else if (!live && performance.now() / 1000 < S.highlightNoticeUntil) goal = "No highlights in this replay";
  else if (!live && S.highlightPlaying >= 0) {
    const h = S.replayScan.highlights[S.highlightPlaying];
    goal = `Highlight ${S.highlightPlaying + 1}/${S.replayScan.highlights.length}  \u00b7  ${h.label}  \u00b7  ${clock(seconds)} / ${clock(total)}`;
  } else if (!live) {
    const seat = dv.getUint32(4, true), mode = dv.getUint32(52, true), bots = dv.getUint32(10224, true);
    const state = S.replayEnd || S.tick >= S.replayTicks ? "end" : S.replayPaused ? "paused" : ["\u00bd\u00d7", "1\u00d7", "2\u00d7", "4\u00d7"][S.speedStep + 1];
    goal = `Replay ${clock(seconds)} / ${clock(total)}  \u00b7  ${state}  \u00b7  ${mode === MODE_TEAMS ? (seat % 4 < 2 ? "red " : "blue ") : ""}${((bots >>> seat) & 1) ? "bot" : "player"} ${seat + 1}`;
  } else if (S.watching) {
    const seat = dv.getUint32(4, true), mode = dv.getUint32(52, true);
    goal = `Watching ${mode === MODE_TEAMS ? (seat % 4 < 2 ? "red " : "blue ") : ""}bot ${seat + 1}${S.seatRequest >= 0 ? "  (taking over)" : ""}`;
  }
  if (!S.paused && goal) { hud.fill(330, 58, 870, 88, 0x0A1116, 220); hud.text(goal, 338, 60, 862, 86, 0xFFD36B, 1, 0); }
  // Talk: E beside a contact (the Market Annex's or Town's people).
  const map = dv.getUint32(0, true), slot = dv.getUint32(4, true);
  const self = player(wire, slot < 4 ? slot : 0);
  S.talkNear = contacts.nearest(map, slot, self);
  if (S.talkOpen >= 0 && S.talkOpen !== S.talkNear) S.talkOpen = -1;
  if (S.talkOpen < 0) S.talkLine = null;
  else if (!S.talkLine) S.talkLine = contacts.line(map, S.talkOpen);
  if (!S.paused && S.talkOpen >= 0 && S.talkLine) {
    const c = contacts.people(map)[S.talkOpen];
    hud.fill(300, 392, 900, 506, 0x0A1116, 235);
    hud.text(`${c[0]}  \u00b7  ${c[1]}`, 316, 398, 884, 428, 0xFFB455, 1, 0);
    wrapText(S.talkLine, 316, 430, 884, 480, 0xFFF1D6);
    hud.text("E  Close", 316, 478, 884, 502, 0x9FB4BF, 1, 0);
  } else if (!S.paused && S.talkNear >= 0) {
    const c = contacts.people(map)[S.talkNear];
    hud.fill(400, 440, 800, 474, 0x0A1116, 220);
    hud.text(`E  Talk to ${c[0]}  \u00b7  ${c[1]}`, 408, 443, 792, 471, 0xFFF1D6, 1, 0);
  }
  if (!S.paused && killcam.statsOpen && !killcam.active && live) statsPanel();
  if (!S.paused) { hud.fill(537, 16, 649, 50, 0x0A1116); hud.text(`${S.fps} FPS`, 545, 19, 641, 45, 0xFFF1D6, 1, 0); }
  if (S.mouseMode === 2) {
    hud.fill(0, 0, 1200, 40, 0x0A1116);
    hud.text("Chads du Combat: Part Deux  \u00b7  Drag to move window  \u00b7  ` to lock", 16, 5, 930, 35, 0xFFB455, 0, 0);
  }
  if (S.paused) menu.draw(hud);
}
// DT_WORDBREAK | DT_CENTER: the words in lines of the box's width, each centred.
let measure = null;
function wrapText(text, x, y, right, low, rgb) {
  measure = measure || new OffscreenCanvas(8, 8).getContext("2d");
  measure.font = `600 17px "Segoe UI", system-ui, sans-serif`;
  const lines = [];
  let lineText = "";
  for (const word of text.split(" ")) {
    const next = lineText ? lineText + " " + word : word;
    if (lineText && measure.measureText(next).width > right - x) { lines.push(lineText); lineText = word; } else lineText = next;
  }
  if (lineText) lines.push(lineText);
  const step = 23;
  lines.forEach((l, i) => { if (y + (i + 1) * step <= low + 2) hud.text(l, x, y + i * step, right, y + (i + 1) * step, rgb, 1, 0); });
}
// r201/r203: the match's numbers (Tab).
function statsPanel() {
  const t = S.tick / 30;
  const { numbers, last } = killcam.numbers(scan.tracker, t);
  const selfRow = killcam.active ? killcam.self : S.ownSlot;
  const seats = statsRows(numbers, selfRow);
  const top = 112, low = top + 34 + 20 + seats.length * 20 + 24;
  const titleText = last && numbers.winner >= 0
    ? (numbers.mode === MODE_TEAMS ? (numbers.winner === 0 ? "Red team wins" : "Blue team wins") : seatName(numbers.winner, numbers.mode, numbers.bots) + " wins")
    : "Match stats";
  const columns = [["", 316, 456, 0], ["K", 456, 496, 1], ["D", 496, 536, 1], ["Run", 536, 586, 1], ["Far", 586, 646, 1],
                   ["Dmg", 646, 706, 1], ["Acc", 706, 756, 1], ["", 764, 884, 0]];
  hud.fill(300, top, 900, low, 0x0A1116, 230);
  hud.text(titleText, 316, top + 6, 884, top + 32, 0xFFB455, 0, 0);
  for (const [name, x, right, align] of columns) if (name) hud.text(name, x, top + 34, right, top + 54, 0x9FB4BF, align, 0);
  seats.forEach((seat, row) => {
    const p = numbers.players[seat], y = top + 56 + row * 20, colour = seat === selfRow ? 0xFFB455 : 0xFFF1D6;
    const fav = p.favourite(), acc = p.accuracy();
    const cells = [seatName(seat, numbers.mode, numbers.bots), String(p.kills), String(p.deaths), String(p.best_streak),
                   p.longest_kill > 0 ? `${lround(p.longest_kill)}m` : "\u2013", String(p.dealt),
                   acc >= 0 ? `${acc}%` : "\u2013", fav >= 0 ? SHORT_WEAPONS[fav] : "\u2013"];
    cells.forEach((cell, k) => hud.text(cell, columns[k][1], y, columns[k][2], y + 20, colour, columns[k][3], 0));
  });
  hud.text("Tab  Close", 316, low - 22, 884, low - 2, 0x9FB4BF, 0, 0);
}

// r200: the replay's timeline under the banner (330..870 at y 94..102), with r201's marks.
function timeline(total) {
  const { left, right, top, low } = TIMELINE;
  const done = total > 0 ? Math.min(1, Math.max(0, S.tick / 30 / total)) : 0;
  const at = left + lround(done * (right - left));
  hud.fill(left - 4, top - 5, right + 4, low + 5, 0x0A1116, 200);
  hud.fill(left, top, right, low, 0x3A444C);
  if (at > left) hud.fill(left, top, at, low, 0xFFB455);
  hud.fill(Math.max(left, at - 2), top - 4, Math.min(right, at + 2), low + 4, 0xFFF1D6);
  for (const h of (S.replayScan && S.replayScan.highlights) || []) {
    const x = left + lround((total > 0 ? Math.min(1, Math.max(0, h.start / total)) : 0) * (right - left));
    hud.fill(x - 1, top - 9, x + 2, top - 2, 0x5FD3FF, 255);
  }
}

function avg(a) { return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0; }
function pct(a, p) { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; }
function info() {
  const mem = performance.memory ? ` · JS heap ${(performance.memory.usedJSHeapSize / 1048576).toFixed(0)} MB` : "";
  const t = S.tick / 30;
  const mode = S.mode === "replay" ? `Replay ${S.speed}x${S.replayPaused ? " paused" : ""} · ${clock(t)} / ${clock(S.replayTicks / 30)}${S.verified === false ? " · DIVERGED" : S.verifiedChecks ? ` · ${S.verifiedChecks} hash checks equal` : ""}`
    : (S.watching ? `Watching seat ${S.watchSeat + 1}` : `Playing seat ${S.ownSlot + 1}`)
      + (S.mode === "client" && S.client ? ` · joined · ${S.client.seq} snapshots · ${(S.client.bytes / 1024).toFixed(0)} KiB in · ${S.client.link.kind}` : "")
      + (S.lan ? ` · LAN host · ${S.lan.peers.size} joined` : "");
  $("info").textContent = `${MAP_TITLES[S.map]} · ${mode} · tick ${S.tick} · ${S.mode === "client" ? "state on the host" : `state ${S.hash}`} · frame ${avg(S.frameMs).toFixed(1)} ms (p95 ${pct(S.frameMs, .95).toFixed(1)}) · draw+compose ${avg(S.composeMs).toFixed(2)} ms · engine tick ${avg(S.tickMs).toFixed(2)} ms${mem}`;
}
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

function fitCanvas() {
  const box = $("stage").getBoundingClientRect();
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  let w = box.width, h = (w * H) / W;
  const room = document.fullscreenElement ? window.innerHeight : window.innerHeight - 70;
  if (h > room) { h = room; w = (h * W) / H; }
  for (const c of [canvas, titleCanvas, ui]) { c.style.width = `${Math.round(w)}px`; c.style.height = `${Math.round(h)}px`; }
  ui.style.setProperty("--u", `${(Math.round(w) / W).toFixed(4)}px`);
  titleCanvas.width = Math.round(w * ratio); titleCanvas.height = Math.round(h * ratio);
  if (renderer) renderer.resize(Math.round(w * ratio), Math.round(h * ratio));
}

// --- the match menu -------------------------------------------------------------------------
function openMenu() {
  if (S.paused) return;
  S.paused = true;
  menu.open();
  S.rightAim = S.leftDown = false;
  control.clear();
  if (S.mode === "replay") worker.postMessage({ type: "replay-control", paused: true });
  releaseLock();
}
function closeMenu() {
  if (!S.paused) return;
  S.paused = false;
  menu.open();
  if (S.mode === "replay") worker.postMessage({ type: "replay-control", paused: S.replayPaused });
  if (S.mouseMode === 0 && S.mode !== "replay") takeLock();
}
function takeLock() {
  if (document.pointerLockElement === canvas) return;
  try { const p = canvas.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch { /* needs a gesture */ }
}
let releasing = false;
function releaseLock() {
  if (document.pointerLockElement) { releasing = true; document.exitPointerLock(); }
}

// --- the title's outcomes -------------------------------------------------------------------
const booted = boot();
booted.catch((e) => { statusLine.textContent = "Could not load: " + e.message; console.error(e); });

async function play(o) {
  await booted;
  if (o.kind === "replay") return startReplay(o.id);
  const seed = params.get("seed") ? Number(params.get("seed")) >>> 0 : crypto.getRandomValues(new Uint32Array(1))[0];
  // Native: Local practice listens on 127.0.0.1 only; Host Game (Multiplayer) and Host Bot Battle
  // listen on the LAN, so here they are LAN hosts (cfg.lan) that players may join by invite.
  const cfg = o.kind === "practice" || o.kind === "host"
    ? { map: o.map, mode: o.teams ? 1 : 0, enemies: o.enemies ? 1 : 0, seed, skill: 0, bots: 0, watch: 0, practice: 1, kind: o.kind, ...(o.kind === "host" ? { lan: 1 } : {}) }
    : { map: o.map, mode: o.teams ? 1 : 0, enemies: 1, seed, skill: o.skill, bots: o.bots, watch: o.watch ? 1 : 0, kind: "battle", lan: 1 };
  await startMatch(cfg);
  if (o.kind === "host" && !params.get("noinvite")) { openMenu(); openInvite(); }
}

async function prepareMap(m) {
  const how = params.get("tiles") === "build" ? "built" : "prebuilt";
  const t0 = performance.now();
  if (S.tilesLoaded && S.tilesLoaded.has(m)) return;
  let file = null;
  if (how === "prebuilt") {
    statusLine.textContent = `Loading ${MAP_TITLES[m]}'s sight tiles...`;
    file = await fetchBytes(`data/tiles/${MAP_KEYS[m]}.tiles`);
    const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", file))].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (digest !== tilesManifest[MAP_KEYS[m]].sha256) throw new Error("tile file differs from the verified build");
  }
  const fetchMs = performance.now() - t0;
  const ready = waitFor("tiles-ready");
  worker.postMessage({ type: "tiles", map: m, how, file }, file ? [file] : []);
  const r = await ready;
  S.tilesLoaded = S.tilesLoaded || new Set();
  S.tilesLoaded.add(m);
  S.tilesInfo[MAP_KEYS[m]] = { source: r.source, fetchMs: Math.round(fetchMs), workerMs: Math.round(r.ms), totalMs: Math.round(performance.now() - t0), bytes: r.bytes };
}

async function startMatch(cfg) {
  if (S.phase === "playing") await quitMatch(true);
  await startSound();
  await prepareMap(cfg.map);
  await begin(cfg, "live");
}
async function startSound() {
  if (params.get("mute")) return;
  try { await sound.start(modules["chads-mix"].bytes.slice(0), modules["chads-mix"].meta); applySettings("audio"); } catch (e) { console.warn("sound unavailable", e); }
}

// What every match, replay and joined game starts from.
function resetMatch(cfg, kind) {
  S.cfg = cfg; S.map = cfg.map; S.mapHud = hudMap(records[cfg.map]);
  if (view.map !== cfg.map) view.load(cfg.map, records[cfg.map]);
  prediction.load(cfg.map, records[cfg.map]);
  S.mode = kind === "replay" ? "replay" : kind === "client" ? "client" : cfg.watch ? "battle" : "arena";
  S.label = kind === "replay" ? "Replay" : kind === "client" ? `LAN ${MAP_TITLES[cfg.map]}  \u00b7  joined`
    : `${cfg.lan ? "LAN host" : "Browser"} ${MAP_TITLES[cfg.map]}${cfg.skill === 1 ? "  \u00b7  Easy bots" : cfg.skill === 2 ? "  \u00b7  Hard bots" : ""}`;
  S.events = []; S.hashes = []; S.current = S.prior = null; S.watchSeat = -1; S.seatRequest = -1; S.takePending = false;
  S.verified = null; S.verifiedChecks = 0; S.replayEnd = false; S.speedStep = 0; S.speed = 1; S.replayPaused = false; S.dryPress = 0xffffffff;
  S.highlightPlaying = -1; S.highlightNoticeUntil = -1; S.replayScan = null; S.paused = false; S.rightAim = S.leftDown = false;
  S.travelPending = false; S.travelTo = -1; S.travelPress = 0; S.talkOpen = -1; S.talkLine = null;
  scan = new ReplayScan(); killcam = new KillCam(); S.killcam = killcam; prediction.reset();
  S.settings = video.load(); applySettings("all");      // a game starts from the saved settings
  control = new Control(inputModuleCompiled, modules["arena-input"].meta, 0);
  sound.cues.reset();
}
async function begin(cfg, kind, replay) {
  resetMatch(cfg, kind);
  S.lan = cfg.lan && kind !== "replay" ? { peers: new Map(), invite: null, names: 0 } : null;
  const started = waitFor("snapshot");
  if (kind === "replay" && cfg.joined) {
    // A joined player's replay: the frames they received (worker: frames-replay).
    S.replayTicks = replay.ticks; S.replayId = replay.id; S.replayHashes = null;
    S.replayScan = replay.scan || null;
    worker.postMessage({ type: "frames-replay", bytes: replay.recording.slice().buffer, scan: !replay.scan });
  } else if (kind === "replay") {
    S.replayTicks = replay.ticks; S.replayId = replay.id;
    S.replayHashes = new Map(replay.hashes || []);
    S.replayScan = replay.scan || null;
    worker.postMessage({ type: "replay", cfg, events: replay.events, ticks: replay.ticks, hashes: replay.hashes || [], scan: !replay.scan });
  } else {
    S.replayId = null; S.replayHashes = null;
    worker.postMessage({ type: "start", cfg });
  }
  await started;
  if (kind === "replay" && !replay.scan && S.replayScan) saveReplay({ ...replay, scan: S.replayScan }).catch(() => {});
  enterPlay(kind === "replay" ? "Replay: ← → player · Space pause · ↑ ↓ speed · , . 10 s · PgUp PgDn 1 min · R restart · H highlights · Esc menu"
    : cfg.watch ? "Bot Battle: ← → change bot · Space take control · Tab match stats · Esc menu"
    : "Click the view to aim with the mouse (M or ` mouse modes). WASD move · Space jump / jetpack · 1-5 weapons · R reload · E use · Tab stats · Esc menu");
  if (kind !== "replay") S.autosave = setInterval(() => persist(false), 5000);
}
function enterPlay(help) {
  S.phase = "playing";
  S.startedAt = Date.now();
  titleCanvas.hidden = true;
  showMusicState();
  music.play("gameplay");                  // native: music.gameplay() for every match and replay
  statusLine.textContent = S.helpText = help;
}

async function persist(final) {
  if (S.mode === "replay" || !S.cfg) return;
  if (S.mode === "client") return persistJoined();
  if (final) {
    const stopped = waitFor("stopped");
    worker.postMessage({ type: "stop" });
    await stopped;
  }
  const record = { date: S.startedAt, cfg: S.cfg, ticks: S.tick, events: S.events.slice(), hashes: S.hashes.slice(), finalHash: [S.tick, S.hash],
                   scan: scan.closed() };
  record.hashes.push([S.tick, S.hash]);
  if (S.replayKey) record.id = S.replayKey;
  else await pruneReplays(19).catch(() => {});       // native: the newest 19 and this one
  try { S.replayKey = await saveReplay(record); } catch (e) { console.warn("replay not saved", e); }
}

async function quitMatch(quiet, notice) {
  clearInterval(S.autosave);
  releaseLock();
  if (lanScreens.open) lanScreens.close();
  if (S.mode === "client") { await persist(true); clientClose(); }
  else if (S.mode !== "replay") { hostCloseAll(); await persist(true); }
  else { const stopped = waitFor("stopped"); worker.postMessage({ type: "stop" }); await stopped; }
  S.replayKey = null; S.lan = null;
  S.phase = quiet ? "loading" : "title";
  S.current = null; S.paused = false;
  if (!quiet) {
    title.returned(); titleCanvas.hidden = false;
    if (notice) title.notice = notice;
    statusLine.textContent = notice || "Match saved as a replay.";
    titleMusic();                          // back from the match: the title music starts by itself
  }
}

async function startReplay(id) {
  if (S.phase === "playing") await quitMatch(true);
  const r = await loadReplay(id);
  if (!r) throw new Error("replay not found");
  await startSound();
  if (!r.cfg.joined) await prepareMap(r.cfg.map);
  await begin(r.cfg, "replay", r);
}

// --- LAN host: the joining players' links, their snapshots ------------------------------------
// Each tick's snapshot is coded for each player's own seat against the last one that player was
// sent (Host::offer, Host::flush): wire.js canonical + delta, framed as native frames.
const fnv32 = (u8) => { let h = 0x811c9dc5; for (let i = 0; i < u8.length; ++i) h = Math.imul(h ^ u8[i], 0x01000193) >>> 0; return h; };
function hostSend(m, frameBytes, smoke) {
  for (const [id, seat] of m.peers) {
    const peer = S.lan.peers.get(id);
    if (!peer || !peer.link.open) continue;
    peer.seat = seat;
    // Host::flush codes the next snapshot only when the last one has gone; a data channel's
    // buffer stands in for the socket's.
    if (peer.link.buffered > 1 << 20) { ++peer.held; continue; }
    const wire = wireSnapshot(frameBytes, smoke, m.smokeCount, m.bots, seat);
    if (!wire) { hostPeerEnd(id, "had no valid snapshot"); continue; }
    const sections = canonical(wire);
    const payload = delta(sections, peer.sent);
    if (payload.length >= MAX_MESSAGE) { hostPeerEnd(id, "snapshot too large"); continue; }
    peer.link.send(wireFrame(FRAME_SNAPSHOT, payload));
    peer.sent = sections; ++peer.seq;
    peer.log.push([peer.seq, m.tick, fnv32(pack(sections))]);
    if (peer.log.length > 4000) peer.log.shift();
  }
}
function hostPeerSeat(id, seat) {
  const peer = S.lan && S.lan.peers.get(id);
  if (!peer) return;
  peer.seat = seat; peer.state = `seat ${seat + 1}`;
  if (lanScreens.mode === "host") lanScreens.refresh();
}
function hostPeerRefuse(id, error) {           // native: a notice frame, then the link closes
  const peer = S.lan && S.lan.peers.get(id);
  if (!peer) return;
  peer.link.send(wireFrame(FRAME_NOTICE, new TextEncoder().encode(`{"protocol": "cgpn-ffa-13", "error": "${error}"}`)));
  setTimeout(() => peer.link.end(), 300);
  S.lan.peers.delete(id);
  if (lanScreens.mode === "host") { lanScreens.refresh(); lanScreens.status(`A player was refused: ${error}`); }
}
function hostPeerEnd(id, why) {
  const peer = S.lan && S.lan.peers.get(id);
  if (!peer) return;
  peer.link.end();
  if (lanScreens.mode === "host") lanScreens.status(`${peer.name} left (${why}).`);
}
function hostCloseAll() {
  if (!S.lan) return;
  if (S.lan.invite) S.lan.invite.cancel();
  for (const peer of S.lan.peers.values()) { peer.link.onclose = null; peer.link.end(); }
  S.lan.peers.clear();
}
function hostAttach(invite) {
  const id = invite.id, link = invite.link;
  link.onopen = () => {
    if (!S.lan || S.phase !== "playing") { link.end(); return; }
    invite.closeSignal();
    if (S.lan.invite === invite) S.lan.invite = null;
    const peer = { id, link, seat: -1, sent: null, seq: 0, held: 0, log: [], name: `Player ${++S.lan.names}`, state: "joining", lines: 0 };
    S.lan.peers.set(id, peer);
    worker.postMessage({ type: "peer-join", id });
    if (lanScreens.mode === "host") { lanScreens.refresh(); lanScreens.status(`${peer.name} connected${link.kind === "same-device" ? " (same-device link)" : ""}.`); lanScreens.reinvite(); }
  };
  let pending = "";
  link.onmessage = (data) => {
    if (typeof data !== "string") return;
    pending += data;
    if (pending.length > MAX_MESSAGE * 2) { link.end(); return; }
    let at;
    while ((at = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, at); pending = pending.slice(at + 1);
      if (line.length > MAX_MESSAGE) { link.end(); return; }
      const peer = S.lan && S.lan.peers.get(id);
      if (peer) ++peer.lines;
      worker.postMessage({ type: "peer-line", id, line });
    }
  };
  link.onclose = () => {
    if (!S.lan) return;
    const peer = S.lan.peers.get(id);
    if (!peer) {
      // r212: the answer was taken but no link opened (the browser gives up after about 15 s).
      if (link.failed && invite.state === "connecting" && S.lan.invite === invite && lanScreens.mode === "host") {
        lanScreens.reinvite().then(() => lanScreens.status("That player could not connect: no direct route between your two networks (a strict network on one side). Both of you can run Multiplayer \u00b7 Test connection. A new invite is ready."));
      }
      return;
    }
    S.lan.peers.delete(id);
    worker.postMessage({ type: "peer-drop", id });
    if (lanScreens.mode === "host") { lanScreens.refresh(); lanScreens.status(`${peer.name} left; a bot plays on in a Bot Battle.`); }
  };
}
function openInvite() {
  if (!S.lan || lanScreens.open) return;
  if (!S.paused) openMenu();
  lanScreens.host({
    newInvite: async () => {
      if (S.lan.invite) S.lan.invite.cancel();
      const invite = new Invite();
      S.lan.invite = invite;
      hostAttach(invite);
      const code = await invite.make();
      invite.offerSameDevice((err, how) => { if (lanScreens.mode !== "host") return; if (err) lanScreens.status(String(err.message || err)); else lanScreens.status(how === "link" ? "Answer link received: connecting\u2026" : "Answer received from a tab of this browser: connecting\u2026"); });
      return code;
    },
    accept: async (code) => { if (!S.lan.invite) throw new Error("Make a new invite first."); await S.lan.invite.accept(code); },
    players: () => (S.lan ? [...S.lan.peers.values()].map((p) => ({ name: p.name, state: p.state })) : []),
    test: async () => connectionText(await testConnection()),
    done: () => {},
  });
}

// --- a joining player (native Client: arena_client_open / tick / read) ------------------------
let joiner = null;
function openJoin(prefill = "") {
  if (lanScreens.open) return;
  lanScreens.join({
    connect: async (code, status) => {
      await booted;
      if (joiner) joiner.cancel();
      const windows = windowsAddress(code);
      if (windows) {                    // a Windows host through its r207 bridge
        const link = new WindowsLink(windows);
        joiner = { link, cancel: () => link.end() };
        clientAttach(link, status);
        link.onclose = () => clientLost(S.pendingClient || S.client || { ended: true },
          link.failed && !link.received ? `No Windows host answered at ${windows}. Check the address on the host's Multiplayer screen, and that Windows Firewall allows the game.` : "The connection to the host was lost.");
        status(`Connecting to the Windows host at ${windows}\u2026`);
        return null;
      }
      joiner = new Joiner();
      clientAttach(joiner.link, status);
      if (!code) {
        joiner.sameDevice((what, err) => {
          if (what === "answered") status("Answered a host tab of this browser: connecting\u2026");
          else if (what === "fallback-asked") status("WebRTC did not connect between the tabs: using the same-device link\u2026");
          else if (what === "error") status(String(err && err.message || err));
        });
        return null;
      }
      const waiting = joiner;
      // r212: the first retry is 15 s without a reply from the host, then one every 8 s (Joiner.retry).
      waiting.onretry = (n) => {
        if (joiner !== waiting || S.client) return;
        status(n < 8 ? "Send your answer back to the host: Copy link gives a link the host only has to open. Still waiting for the host\u2026"
                     : "Still waiting for the host to open your answer. If they already have, your two networks cannot connect directly (a strict network on one side): both of you can run Multiplayer \u00b7 Test connection.");
      };
      return joiner.answer(code);
    },
    cancel: () => { if (joiner && !S.client) { joiner.cancel(); joiner = null; } },
  }, prefill);
}
// r209: this page was opened by a link. #join=<invite> opens Join Game with the invite and connects;
// #answer=<answer> hands the answer to the tab of this browser that hosts. The # part is never sent
// to the web server, and it is taken out of the address bar once read.
function openedByLink() {
  const m = /^#(join|answer)=([A-Za-z0-9_-]+)$/.exec(location.hash);
  if (!m) return;
  history.replaceState(null, "", location.pathname + location.search);
  if (m[1] === "join") { booted.then(() => openJoin(m[2])); return; }
  booted.then(async () => {
    lanScreens.notice("ANSWER LINK", "Handing the answer to your hosting tab\u2026");
    const taken = await forwardAnswer(m[2]);
    if (lanScreens.mode === "notice") lanScreens.status(taken
      ? "Your hosting tab took the answer and is connecting the player. You can close this tab."
      : "No tab of this browser is waiting with an invite. Open this link in the browser that hosts the match, with its invite still showing, or paste the answer code on the host's Invite players screen.");
  });
}
openedByLink();
window.addEventListener("hashchange", openedByLink);
function clientAttach(link, status) {
  const c = { link, base: null, seq: 0, rx: new Uint8Array(0), firstAt: 0, lastAt: 0, frames: [], header: null, travelPress: 0,
              lastSent: 0, log: [], started: false, bytes: 0, ended: false, heartbeat: 0 };
  S.pendingClient = c;
  link.onopen = () => {
    status && status(`Connected${link.kind === "same-device" ? " (same-device link)" : ""}: waiting for the host's first snapshot\u2026`);
    c.heartbeat = setInterval(() => { if (performance.now() - c.lastSent > 250) clientSend(null, performance.now(), c); }, 100);
    clientSend(null, performance.now(), c);
  };
  link.onmessage = (data) => clientReceive(c, data);
  link.onclose = () => clientLost(c, "The connection to the host was lost.");
}
function clientReceive(c, data) {
  if (c.ended || typeof data === "string") return;
  const bytes = new Uint8Array(data);
  c.bytes += bytes.length;
  const joined = new Uint8Array(c.rx.length + bytes.length);
  joined.set(c.rx); joined.set(bytes, c.rx.length);
  const r = wireFrames(joined);
  if (!r) return clientLost(c, "Incompatible arena protocol.");
  c.rx = r.rest.slice();
  for (const f of r.found) {
    if (f.kind === FRAME_NOTICE) {
      let error = "The host refused the link.";
      try { error = JSON.parse(new TextDecoder().decode(f.payload)).error || error; } catch { /* keep */ }
      return clientLost(c, error);
    }
    if (f.kind !== FRAME_SNAPSHOT) return clientLost(c, "Incompatible arena protocol.");
    const sections = undelta(f.payload, c.base);
    const wire = sections && snapshotOf(sections);
    if (!wire) return clientLost(c, "The host sent a malformed snapshot.");
    c.base = sections; ++c.seq;
    const now = performance.now();
    if (!c.firstAt) c.firstAt = now;
    const ms = Math.min(4e9, Math.max(0, now - c.firstAt));
    c.lastAt = ms;
    const w = new DataView(wire);
    if (!c.header) c.header = { map: w.getUint32(0, true), mode: w.getUint32(52, true) };
    if (f.payload.length + 4 <= 0xffff) c.frames.push([Math.floor(ms), f.payload.slice()]);   // Recorder::write
    c.log.push([c.seq, fnv32(pack(sections))]);
    if (c.log.length > 4000) c.log.shift();
    const tick = Math.round(ms * 30 / 1000);
    if (!c.started) { c.started = true; startClient(c, wire); }
    else if (S.client === c && S.phase === "playing") onSnapshot({ wire, tick, local: w.getUint32(4, true), bots: w.getUint32(10224, true) });
  }
}
async function startClient(c, wire) {
  const w = new DataView(wire);
  if (S.phase === "playing") await quitMatch(true);
  S.client = c; S.pendingClient = null;
  await startSound();
  resetMatch({ map: w.getUint32(0, true), mode: w.getUint32(52, true), joined: 1, kind: "joined" }, "client");
  S.lan = null;
  lanScreens.onclose = null; lanScreens.close();
  enterPlay("Joined the game. Click the view to aim (M or ` mouse modes). WASD move · Space jump / jetpack · 1-5 weapons · Tab stats · Esc menu");
  onSnapshot({ wire, tick: 0, local: w.getUint32(4, true), bots: w.getUint32(10224, true), started: true });
  S.autosave = setInterval(() => persist(false), 5000);
}
// The control line, sent once a tick (arena_client_tick: next_input every 1/30 s).
function clientSend(c, now, client = S.client) {
  if (!client || client.ended || !client.link.open) return;
  if (now - client.lastSent < 1000 / 30 - 1) return;
  const ctl = c ? { ...c } : (control ? control.frame(0, false, false, false) : null);
  if (!ctl) return;
  if (S.client === client && S.seatRequest >= 0) {
    // Asked until the snapshot shows the new seat (or 4 s): 16 + the seat, with the press.
    ctl.travel_to = 16 + S.seatRequest; ctl.travel_press = client.travelPress;
  } else if (!c) { ctl.travel_to = -1; ctl.travel_press = 0; }
  const line = controlPacket(controlBytes(ctl));
  if (!line) return;
  client.link.send(line);
  client.lastSent = now;
}
function recordingBytes(c) {          // CGRPLAY1, as arena_client_record writes it
  const head = new TextEncoder().encode(`{"protocol":"cgpn-ffa-13","kind":"joined","map":${c.header.map},"mode":${c.header.mode}}`);
  let size = 10 + head.length;
  for (const [, p] of c.frames) size += 8 + p.length;
  const out = new Uint8Array(size), v = new DataView(out.buffer);
  out.set(new TextEncoder().encode("CGRPLAY1")); v.setUint16(8, head.length, true); out.set(head, 10);
  let at = 10 + head.length;
  for (const [ms, p] of c.frames) {
    out[at] = 0xC7; out[at + 1] = 3; v.setUint16(at + 2, 4 + p.length, true); v.setUint32(at + 4, ms, true);
    out.set(p, at + 8); at += 8 + p.length;
  }
  return out;
}
async function persistJoined() {
  const c = S.client;
  if (!c || !c.header || !c.frames.length) return;
  const record = { date: S.startedAt, cfg: S.cfg, ticks: Math.round(c.lastAt * 30 / 1000), events: [], hashes: [],
                   recording: recordingBytes(c), scan: scan.closed() };
  if (S.replayKey) record.id = S.replayKey;
  else await pruneReplays(19).catch(() => {});
  try { S.replayKey = await saveReplay(record); } catch (e) { console.warn("replay not saved", e); }
}
function clientClose() {
  const c = S.client;
  if (!c) return;
  c.ended = true; clearInterval(c.heartbeat);
  c.link.onclose = null; c.link.end();
  S.client = null;
}
function clientLost(c, message) {
  if (c.ended) return;
  if (S.client === c && S.phase === "playing") { quitMatch(false, message); return; }
  c.ended = true; clearInterval(c.heartbeat);
  c.link.onclose = null; c.link.end();
  if (S.pendingClient === c) S.pendingClient = null;
  if (lanScreens.mode === "join") lanScreens.status(message);
  else if (S.phase === "title") title.notice = message;
}
function checkReplayEnd() {
  if (!S.replayHashes) return;
  const last = [...S.replayHashes.entries()].pop();
  if (last && S.tick === last[0]) S.verified = S.verified !== false && S.hash === last[1];
  info();
}
function replayControl(msg) { worker.postMessage({ type: "replay-control", ...msg }); }
function seekTo(tick) { S.highlightPlaying = -1; replayControl({ seek: Math.max(0, Math.min(S.replayTicks, Math.round(tick))) }); }
// H: the next best moment after the one playing (or after the clock), from its player's view.
function playHighlight(which) {
  const h = S.replayScan.highlights[which];
  S.highlightPlaying = which;
  S.watchSeat = h.seat; S.watchStep = 0;
  S.replayPaused = false;
  replayControl({ seek: Math.round(Math.min(h.start, S.replayTicks / 30) * 30), paused: false });
}
function nextHighlight() {
  const list = (S.replayScan && S.replayScan.highlights) || [];
  if (!list.length) { S.highlightNoticeUntil = performance.now() / 1000 + 2.0; return; }
  let which = S.highlightPlaying >= 0 ? S.highlightPlaying + 1 : 0;
  if (S.highlightPlaying < 0) while (which < list.length && list[which].start < S.tick / 30 - .5) ++which;
  playHighlight(which % list.length);
}
setInterval(() => {      // the reel plays on through the rest: the next at each one's end
  if (S.phase !== "playing" || S.mode !== "replay" || S.highlightPlaying < 0 || S.replayPaused || S.paused) return;
  const list = S.replayScan.highlights;
  if (S.tick / 30 >= list[S.highlightPlaying].end) {
    if (S.highlightPlaying + 1 < list.length) playHighlight(S.highlightPlaying + 1); else S.highlightPlaying = -1;
  }
}, 30);

// --- input (arena_window_proc) ----------------------------------------------------------------
const canvasPoint = (e, el = canvas) => {
  const r = el.getBoundingClientRect();
  return [(e.clientX - r.left) * W / r.width, (e.clientY - r.top) * H / r.height];
};
let lockLostAt = 0;
function reopened() {                    // back from the closing screen: as before it closed
  statusLine.textContent = "Ready.";
  if (S.musicBeforeQuit) { S.musicBeforeQuit = false; titleMusic(); }
}
window.addEventListener("keydown", (e) => {
  // The code screens and the music button take their own keys (typing, Tab, Enter on a button).
  if (lanScreens.open) return;
  if (e.target === musicButton && (e.code === "Enter" || e.code === "NumpadEnter" || e.code === "Space")) return;
  if (S.phase === "title") {
    const closed = title.closing;
    if (title.keydown(e)) e.preventDefault();
    if (closed && !title.closing) reopened();
    return;
  }
  if (S.phase !== "playing") return;
  const code = e.code, first = !e.repeat;
  if (["Space", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Tab", "Backquote", "F11"].includes(code)) e.preventDefault();
  if (S.paused && menu.editSensitivity >= 0) { menu.key(code, e.key, first); e.preventDefault(); return; }
  if (first && code === "F11") {
    S.settings.fullscreen = !document.fullscreenElement;
    video.save(S.settings);
    setFullscreen(S.settings.fullscreen);
    return;
  }
  if (code === "Escape") {
    e.preventDefault();
    if (!first || performance.now() - lockLostAt < 300) return;   // the lock's own Esc opened it
    if (!S.paused) openMenu(); else menu.key(code, e.key, first);
    return;
  }
  if (S.paused) { menu.key(code, e.key, first); return; }
  if (S.mode === "replay") {
    // A replay is only watched: ← → player, Space pause, ↑ ↓ speed, R restart, H highlights,
    // , . 10 s, PgUp PgDn a minute. Nothing reaches the controls.
    if (!first) return;
    if (code === "ArrowLeft" || code === "KeyA") S.watchStep = -1;
    else if (code === "ArrowRight" || code === "KeyD") S.watchStep = 1;
    else if (code === "Space") { S.replayPaused = !S.replayPaused; replayControl({ paused: S.replayPaused }); }
    else if (code === "ArrowUp" || code === "KeyW" || code === "ArrowDown" || code === "KeyS") {
      S.speedStep = Math.max(-1, Math.min(2, S.speedStep + (code === "ArrowUp" || code === "KeyW" ? 1 : -1)));
      S.speed = SPEEDS[S.speedStep + 1]; replayControl({ speed: S.speed });
    } else if (code === "KeyR") { S.replayPaused = false; seekTo(0); replayControl({ paused: false }); }
    else if (code === "KeyH") nextHighlight();
    else if (code === "Comma") seekTo(S.tick - 300);
    else if (code === "Period") seekTo(S.tick + 300);
    else if (code === "PageUp") seekTo(S.tick - 1800);
    else if (code === "PageDown") seekTo(S.tick + 1800);
    else if (code === "KeyC") S.cameraIndex = (S.cameraIndex + 1) % 5;
    if (S.watchStep && S.current) {   // paused or not: move the camera now
      selectWatch(S.current);
      setSlot(S.current, S.watchSeat);
      if (S.prior) setSlot(S.prior, S.watchSeat);
    }
    return;
  }
  if (killcam.active && code === "Space") { if (first) killcam.skip = true; return; }
  if (code === "Tab") { if (first) killcam.toggleStats(); return; }
  if (S.watching && ["ArrowLeft", "ArrowRight", "KeyA", "KeyD", "Space"].includes(code)) {
    if (first) { if (code === "Space") S.takePending = true; else S.watchStep = code === "ArrowLeft" || code === "KeyA" ? -1 : 1; }
    return;
  }
  if (first && (code === "Backquote" || code === "KeyM")) {
    S.mouseMode = code === "Backquote" ? (S.mouseMode + 1) % 3 : S.mouseMode === 0 ? 1 : 0;
    if (S.mouseMode === 0) { control.face(); takeLock(); } else releaseLock();
    return;
  }
  if (code === "KeyC" && first) { S.cameraIndex = (S.cameraIndex + 1) % 5; return; }   // the page's own camera key
  if (code === "KeyE" && (S.talkNear >= 0 || S.talkOpen >= 0)) {
    if (first) S.talkOpen = S.talkOpen >= 0 ? -1 : S.talkNear;
    return;
  }
  const vk = VK[code];
  if (vk !== undefined) control.keyEvent(vk, true);
});
window.addEventListener("keyup", (e) => {
  const vk = VK[e.code];
  if (vk !== undefined && control) control.keyEvent(vk, false);
});
let timelineDrag = false, lastScrub = 0;
function timelineAt(x) {
  const done = Math.min(1, Math.max(0, (x - TIMELINE.left) / (TIMELINE.right - TIMELINE.left)));
  seekTo(done * S.replayTicks);
}
titleCanvas.addEventListener("mousedown", (e) => {
  if (S.phase !== "title") return;
  const closed = title.closing, [x, y] = canvasPoint(e, titleCanvas);
  title.mousedown(x, y, e.button);
  if (closed && !title.closing) reopened();
});
titleCanvas.addEventListener("mouseup", (e) => { if (S.phase === "title") { const [x, y] = canvasPoint(e, titleCanvas); title.mouseup(x, y, e.button); } });
titleCanvas.addEventListener("contextmenu", (e) => e.preventDefault());
canvas.addEventListener("mousedown", (e) => {
  if (S.phase !== "playing") return;
  const [x, y] = canvasPoint(e);
  if (S.paused) return;
  if (S.mode === "replay") {
    if (e.button === 0 && y >= TIMELINE.top - 10 && y <= TIMELINE.low + 10 && x >= TIMELINE.left - 8 && x <= TIMELINE.right + 8) {
      timelineDrag = true; timelineAt(x);
    }
    return;
  }
  if (e.button === 0) {
    if (killcam.active) { killcam.skip = true; return; }
    if (S.mouseMode === 0 && !S.locked && !S.watching) { takeLock(); return; }   // the first click captures
    if (S.mouseMode === 2 && y < 40) return;          // the native header drags the window
    S.leftDown = true; S.dragDistance = 0; S.lastX = e.clientX; S.lastY = e.clientY;
    if (S.mouseMode === 0 || S.rightAim) control.fire = true;
  } else if (e.button === 2 && !(S.mouseMode === 2 && y < 40)) {
    S.rightAim = true; S.lastX = e.clientX; S.lastY = e.clientY;
    control.face();
    if (S.leftDown) control.fire = true;
  }
});
window.addEventListener("mouseup", (e) => {
  if (S.phase !== "playing") return;
  const [x, y] = canvasPoint(e);
  if (timelineDrag && e.button === 0) { timelineDrag = false; timelineAt(x); return; }
  if (S.paused) {
    if (e.target !== canvas) return;
    if (e.button === 0) menu.click(x, y); else if (e.button === 2) menu.rightClick(x, y);
    return;
  }
  if (e.button === 0 && S.leftDown) {
    if (S.mouseMode !== 0 && !S.rightAim && S.dragDistance < 4) S.firePending = true;
    S.leftDown = false;
    control.fire = false;
  } else if (e.button === 2) {
    S.rightAim = false;
    if (S.leftDown && S.mouseMode !== 0) control.fire = false;
  }
});
canvas.addEventListener("contextmenu", (e) => e.preventDefault());
document.addEventListener("pointerlockchange", () => {
  S.locked = document.pointerLockElement === canvas;
  if (!S.locked) {
    control && (control.fire = false);
    // The browser's Esc leaves the lock without a key event of its own: the menu opens as on Esc.
    if (!releasing && S.phase === "playing" && !S.paused && S.mouseMode === 0 && S.mode !== "replay") { lockLostAt = performance.now(); openMenu(); }
    releasing = false;
  }
});
document.addEventListener("fullscreenchange", () => { fitCanvas(); });
document.addEventListener("mousemove", (e) => {
  if (S.phase !== "playing" || S.paused) return;
  if (timelineDrag) { if (performance.now() - lastScrub > 120) { lastScrub = performance.now(); timelineAt(canvasPoint(e)[0]); } return; }
  if (S.watching || S.mode === "replay") return;
  const s = S.settings;
  const scoped = S.rightAim && control.weapon === 4;
  const sx = scoped ? Math.floor(s.mouse_x * s.scope_sensitivity / 100) : s.mouse_x;
  const sy = scoped ? Math.floor(s.mouse_y * s.scope_sensitivity / 100) : s.mouse_y;
  if (S.mouseMode === 0) {
    if (S.locked) control.look(e.movementX, e.movementY, sx, sy, s.invert_x, s.invert_y, true, scoped ? S.scopeFov : 0);
  } else if (S.leftDown || S.rightAim) {
    const dx = e.clientX - S.lastX, dy = e.clientY - S.lastY;
    S.dragDistance += Math.abs(dx) + Math.abs(dy);
    S.lastX = e.clientX; S.lastY = e.clientY;
    control.look(dx, dy, sx, sy, s.invert_x, s.invert_y, S.rightAim, scoped ? S.scopeFov : 0);
  }
});
canvas.addEventListener("wheel", (e) => {
  if (S.phase !== "playing" || S.paused) return;
  e.preventDefault();
  const steps = e.deltaY < 0 ? 1 : e.deltaY > 0 ? -1 : 0;
  if (S.rightAim && control.weapon === 4) {
    const i = Math.max(0, video.SCOPE_FOVS.indexOf(S.scopeFov));
    S.scopeFov = video.SCOPE_FOVS[Math.max(0, Math.min(video.SCOPE_FOVS.length - 1, i - steps))];
  } else S.cameraIndex = Math.max(0, Math.min(4, S.cameraIndex - steps));
}, { passive: false });
function neutral() {
  if (!control) return;
  control.clear(); S.rightAim = S.leftDown = false;
  if (S.phase === "playing" && S.mode === "client") clientSend(null, performance.now());
  else if (S.phase === "playing" && S.mode !== "replay" && !S.watching)
    worker.postMessage({ type: "input", controls: controlBytes(control.frame(0, false, false, false)).buffer });
}
window.addEventListener("blur", neutral);
document.addEventListener("visibilitychange", () => { if (document.hidden) neutral(); });
window.addEventListener("pagehide", () => { if (S.phase === "playing") persist(false); });
window.addEventListener("resize", fitCanvas);
fitCanvas();
schedule();

// For the browser-pane checks: synthetic play without real devices.
window.__play = {
  key(code, down) { const vk = VK[code]; if (vk !== undefined) control.keyEvent(vk, down); },
  look(dx, dy) { control.look(dx, dy, S.settings.mouse_x, S.settings.mouse_y, S.settings.invert_x, S.settings.invert_y, true, 0); },
  fire(down) { control.fire = down; },
  lockForTest(on) { S.locked = on; },
  take() { S.takePending = true; },
  watch(step) {
    S.watchStep = step;
    if (S.current && S.watching) { selectWatch(S.current); setSlot(S.current, S.watchSeat); if (S.prior) setSlot(S.prior, S.watchSeat); }
  },
  quit: () => quitMatch(),
  draw: () => drawFrame(performance.now()),
  start: (o = {}) => play({ kind: o.kind || (o.mode === "arena" ? "battle" : o.mode === "practice" ? "practice" : "battle"),
                            map: Number(o.map ?? params.get("map") ?? 0), teams: o.teams ?? true, enemies: true,
                            skill: o.skill ?? 0, bots: o.bots ?? 19, watch: o.watch ?? (o.mode !== "arena" && o.mode !== "practice") }),
  replay: (id) => play({ kind: "replay", id }),
  list: () => listReplays(),
  seek: (t) => seekTo(t),
  debug: () => { const w = waitFor("debug"); worker.postMessage({ type: "debug" }); return w; },
  speed: (s) => { S.speedStep = Math.max(-1, SPEEDS.indexOf(s) - 1); S.speed = s; replayControl({ speed: s }); },
  menu: (open) => (open ? openMenu() : closeMenu()),
  killcam: () => killcam,
  highlight: () => nextHighlight(),
};

// For the LAN and music checks: what each side sent and received (sequence, FNV-1a 32 of the packed
// sections) and the music log.
window.__lan = {
  host: () => (S.lan ? [...S.lan.peers.values()].map((p) => ({ id: p.id, name: p.name, seat: p.seat, seq: p.seq, held: p.held, lines: p.lines, kind: p.link.kind, log: p.log.slice(-600) })) : null),
  client: () => { const c = S.client || S.pendingClient; return c ? { seq: c.seq, bytes: c.bytes, kind: c.link.kind, open: c.link.open, log: c.log.slice(-600), frames: c.frames.length } : null; },
  shown: () => (S.current ? new Uint8Array(S.current.slice(0)) : null),
  sections: () => (S.client && S.client.base ? S.client.base.map((s) => Array.from(s)) : null),
  music: () => ({ playing: music.playing, current: music.current, requested: music.requested, unlocked: music.unlocked, volume: music.volume, log: music.log.slice(), inputs: S.inputLog.slice() }),
  invite: () => openInvite(),
  join: () => openJoin(),
};

if (params.get("autostart")) booted.then(() => window.__play.start({ mode: params.get("autostart") }));
