// The page: the native title (title.js) and the frame loop of arena-native-smoke.cpp in the
// browser. The match runs in a worker (worker.js: world-match.wasm, 30 Hz, a snapshot per tick);
// this thread draws as the native game does: the last two snapshots smoothed by the time since
// the newer one arrived (smooth.js), the player's own position predicted ahead of the last tick
// (motion.js, world-motion.wasm), the view composed by world-view.wasm, the effect sprites
// (fx.js), the HUD from the chads-hud-layout.wasm body (hud.js) with the native loop's own
// additions (the match menu, the kill cam and match stats banners and panel, the replay timeline,
// the talk lines, the FPS label), drawn by the WebGL2 renderer; sound from audio.js.
import { readVisualPack, readCastPack, VISUAL_NAMES } from "./packs.js";
import { ArenaRenderer } from "./render.js";
import { ViewComposer } from "./view.js";
import { smoothSnapshot, remainder } from "./smooth.js";
import { fxSprites } from "./fx.js";
import { Hud } from "./hud.js";
import { Control, VK, CODE_VK, binds } from "./controls.js";
import { Pad, MODE as PAD_MODE, KIND as PAD_KIND, REST as PAD_REST } from "./pad.js";      // r243
import { Touch, FLAG as TOUCH } from "./touch.js";      // r249
import { Sound, SoundCues, DRY } from "./audio.js";
import { saveReplay, listReplays, loadReplay, pruneReplays } from "./replays.js";
import { parseRecord, readFile as readMapFile, fileBytes as mapFileBytes, refusals as mapRefusals, pieces as mapPieces, Arrival as MapArrival, worldMesh } from "./mapfile.js";      // r242: a map from the editor
import { controlBytes } from "../engine/engine.js";
import { worldRecords, hudMap, wireSnapshot, seriesOf, MAP_KEYS, MAP_TITLES, WIRE_BYTES, PLAYERS } from "../engine/world.js";
import { ReplayScan, snapOf, lround } from "./stats.js";
import * as voting from "../engine/vote.js";      // r243
import { drawLinks, drawMind, drawRange, drawSeries, drawVote, drawFeedback, ownAccuracy, drawEnd, drawGoalText, drawHighlightBanner, drawReplayBanner, drawWatchingBanner as drawWatchingWords, drawNoHighlights, drawFlagCall, drawPanel, drawTimeline, seatName } from "./words.js";
import { KillCam, statsRows } from "./killcam.js";
import * as keys from "./keys.js";
import * as director from "./director.js";   // r234: the watch camera's director
import { MatchMenu, NOTICE } from "./menu.js";
import { Prediction } from "./motion.js";
import { Progress } from "./progress.js";
import { load as loadProfile, addMedal as profileMedal } from "./profile.js";
import { Title, Reel } from "./title.js";
import * as video from "./settings.js";
import * as contacts from "./contacts.js";
import { say, P, contactWords, uiStats } from "./uitext.js";
import { Music } from "./music.js";
import { Invite, Joiner, WindowsLink, windowsAddress, windowsWatchAddress, forwardAnswer, codeFromText, testConnection, connectionText, Watchers, isWatchLink } from "./lan.js";
import { LanScreens } from "./lanui.js";
import * as signed from "./signed.js";     // r245: signed invites
import { canonical, delta, undelta, frame as wireFrame, frames as wireFrames, snapshotOf, controlPacket, pack,
         FRAME_SNAPSHOT, FRAME_NOTICE, FRAME_MAP, FRAME_TALK, MAX_MESSAGE } from "../engine/wire.js";
import * as talk from "../engine/talk.js";      // r247: messages, pings, coming back after a drop
import { Calls, Greeting } from "./calls.js";
import * as range from "../engine/range.js";      // r247: the practice range

const $ = (id) => document.getElementById(id);
const canvas = $("view"), titleCanvas = $("title"), statusLine = $("status");
const params = new URLSearchParams(location.search);
const TAU = 2 * Math.PI, W = 1200, H = 675;
const SPEEDS = [0.5, 1, 2, 4];                       // replay speed steps -1..2, as native
const TIMELINE = { left: 330, right: 870, top: 94, low: 102 };

const S = {
  phase: "title", mode: "battle", cfg: null, map: -1, replayId: null, replayTicks: 0,
  prior: null, current: null, changedAt: 0, hasPrior: false,
  mindOn: false, mindSeat: -1, mind: null,      // r255
  watchSeat: -1, watchStep: 0, takePending: false, seatRequest: -1, seatRequestAt: 0, ownSlot: 0,
  // r234: the director has the watch camera (← → hand it to the player, V back), when it last cut and ran, its memory
  director: true, directorCutAt: 0, directorRanAt: -1, directorMemory: null,
  watchCam: { ready: false, seat: -1, deaths: -1, yaw: 0, pitch: 0 },
  // r235: the free-fly watch camera (F while watching or in a replay): its eye, view and the keys held
  fly: { on: false, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, held: new Set() },
  mouseMode: 0, locked: false, rightAim: false, leftDown: false, dragDistance: 0, firePending: false,
  paused: false, cameraIndex: 3, scopeFov: 24,
  travelPending: false, travelTo: -1, travelPress: 0,
  talkNear: -1, talkOpen: -1, talkLine: null,
  events: [], tick: 0, hash: "", stream: "", hashes: [], speedStep: 0, speed: 1, replayPaused: false, replayEnd: false,
  highlightPlaying: -1, highlightNoticeUntil: -1, replayScan: null, flagCall: [0, 0], flagCallUntil: -1,
  // r240: the hit marker (when, 0 a hit 1 a kill), the damage marks [sector, when], the status
  // feed [kind, a, b, c, when] (performance.now() ms), and the round and round weapon last told
  hitAt: -1e9, hitKind: 0, hurt: [], feed: [], feedRound: -1, feedWeapon: -1, sounds: [],   // r241: sounds, the sound indicator's
  frameMs: [], tickMs: [], composeMs: [], lastFrame: 0, lastDrawn: 0, fps: 0, fpsFrames: 0, fpsStarted: 0,
  dryPress: 0xffffffff, label: "", tilesInfo: {}, metrics: { frames: 0 }, verified: null,
  settings: video.load(),
};
window.__game = S;   // for checks in the browser pane
// r232: this page opened a watch link: it follows a host's match and plays no seat. The flag is
// S.client.watch (set by clientAttach); nothing a player does is sent or recorded as this page's own
// (no seat request, no travel, no kill cam of "its" death; player progress must test this too).
const watcherPage = () => S.mode === "client" && !!(S.client && S.client.watch);
// r232: the HUD's hint row for a watcher. 1 is the Bot Battle watcher's row (its "SPACE Take
// control" does nothing here): a row of its own needs a new mode in the chads-hud-text module.
const WATCHER_HUD_MODE = 4;      // the HUD words' own hint for a page that only watches

async function fetchBytes(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.arrayBuffer();
}
const fetchJson = async (url) => JSON.parse(new TextDecoder().decode(await fetchBytes(url)));

let stockRecords, visualMeshes;      // r244: the shipped maps, under any map worn (wearMap)
let worker, renderer, view, hud, control, sound, records, modules, tilesManifest, viewModule, prediction, inputModuleCompiled;
let scan = new ReplayScan(), killcam = new KillCam(), menu, title;
const progress = new Progress();          // r232: the player's own progress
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
    statusLine.textContent = say(P.closed_press_a_key_or);
    S.musicBeforeQuit = music.playing; music.play(null);          // native: music.stop() as the title closes
  },
  join: () => openJoin(),
  testConnection: async () => connectionText(await testConnection()),
});
S.title = title;
reel.load("assets/title-reel-web.pack").catch((e) => { statusLine.textContent = say(P.the_title_reel_could_not) + e.message; });

// --- music (music.js): the title's music button; the tracks follow the screens after that ------
const music = new Music();
S.music = music;
music.setVolume(S.settings.master_volume, S.settings.music_volume);
const musicButton = $("music"), ui = $("ui");
const touch = new Touch($("touch"));      // r249: the on-screen controls (a phone, a tablet)
S.touch = touch;
S.inputLog = [];                              // the person's last presses (for the music evidence)
for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, (e) => {
  S.inputLog.push({ type, at: Math.round(performance.now()), target: e.target && e.target.id || e.target.tagName });
  if (S.inputLog.length > 40) S.inputLog.shift();
}, true);
function showMusicState() {
  const on = music.playing;
  musicButton.setAttribute("aria-pressed", on ? "true" : "false");
  const name = on ? say(P.stop_music) : say(P.play_music);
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
  statusLine.textContent = say(P.loading_the_mosaic_modules_and);
  const names = ["world-match-web", "world-match-tiles", "world-view", "chads-hud-layout", "chads-mix", "arena-input", "world-motion", "chads-sound-cues"];
  const [bins, metas, worlds, visual, cast, manifest] = await Promise.all([
    Promise.all(names.map((n) => fetchBytes(`modules/${n}.wasm`))),
    Promise.all(names.map((n) => fetchJson(`modules/${n}.json`))),
    fetchBytes("data/arena-worlds.pack"), fetchBytes("assets/arena-visuals.pack"), fetchBytes("assets/arena-cast.pack"),
    fetchJson("data/tiles/tiles.json")]);
  tilesManifest = manifest;
  modules = Object.fromEntries(names.map((n, i) => [n, { bytes: bins[i], meta: metas[i] }]));
  records = worldRecords(worlds);
  stockRecords = records.slice();
  // r242: ?custom=1 plays the map the editor (editor.html) handed over, in place of the map it
  // started from: its sight tiles are built here. r244: LAN players are sent it, and replays keep it.
  if (params.get("custom")) {
    try {
      const c = JSON.parse(sessionStorage.getItem("chads-du-combat.custom-map") || "null");
      const record = Uint8Array.from(atob(c.record), (ch) => ch.charCodeAt(0));
      S.ownMap = mapFrom(mapFileBytes(c.base, record));
    } catch { S.ownMap = null; }
  }
  visualMeshes = readVisualPack(visual);
  renderer = new ArenaRenderer(canvas, visualMeshes, readCastPack(cast));
  renderer.palette = S.settings && S.settings.colour_blind ? 1 : 0;                   // r241
  renderer.look = S.settings ? S.settings.graphics : 0;                               // r251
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
      if (watcherPage()) return false;                     // r232: a watcher travels nowhere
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
  wearMap(S.ownMap);
  S.metrics.bootMs = Math.round(performance.now() - t0);
  applySettings("all");
  statusLine.textContent = say(P.ready_ms, S.metrics.bootMs);
}

// r244: a map from a file, ready to play (throws in words when it cannot be): the editor's, a LAN
// host's or a replay's.
function mapFrom(file) {
  const { base, record } = readMapFile(file), wrong = mapRefusals(stockRecords[base], record);
  if (wrong.length) throw new Error(wrong[0]);
  return { base, record, file, name: parseRecord(record).name };
}
// Puts that map in the place of the map it started from, for the matches from here on (null: the
// shipped maps again). Called between matches only.
function wearMap(custom) {
  if (S.custom === (custom || null)) return;
  const put = (map, record, mesh) => {
    const at = VISUAL_NAMES.indexOf(`world-${MAP_KEYS[map]}`), before = visualMeshes[at].vertexCount;
    records[map] = record;
    renderer.replaceMesh(at, mesh);
    worker.postMessage({ type: "map", map, record: record.slice().buffer });
    if (S.tilesLoaded) S.tilesLoaded.delete(map);
    if (view.map === map) view.map = -1;
    if (prediction.map === map) prediction.map = -1;
    return { asset: at, before, after: mesh.vertexCount };
  };
  const stockMesh = (map) => visualMeshes[VISUAL_NAMES.indexOf(`world-${MAP_KEYS[map]}`)];
  if (S.custom) put(S.custom.base, stockRecords[S.custom.base], stockMesh(S.custom.base));
  S.custom = custom || null;
  // drawn as edited: its blocks; the base map's landscape and dressing
  if (custom) custom.mesh = put(custom.base, custom.record, worldMesh(stockMesh(custom.base), parseRecord(stockRecords[custom.base]), parseRecord(custom.record)));
}

const waiters = new Map();
function waitFor(type) { return new Promise((resolve, reject) => waiters.set(type, { resolve, reject })); }

function onWorker(e) {
  const m = e.data;
  const w = waiters.get(m.type);
  if (w) { waiters.delete(m.type); w.resolve(m); }
  if (m.type === "error") {
    statusLine.textContent = say(P.engine_stopped) + m.message.split("\n")[0];
    console.error(m.message);
    for (const x of waiters.values()) x.reject(new Error(m.message));
    waiters.clear();
  } else if (m.type === "progress") {
    statusLine.textContent = m.stage === "tiles" ? say(P.building_the_bots_sight_tiles, (100 * m.fraction).toFixed(0))
      : m.stage === "scan" ? say(P.reading_the_replay_s_highlights, (100 * m.fraction).toFixed(0))
      : say(P.seeking, (100 * m.fraction).toFixed(0));
  } else if (m.type === "snapshot") onSnapshot(m);
  else if (m.type === "events") {
    for (const ev of m.events) S.events.push(ev);
  } else if (m.type === "scan") S.replayScan = m.scan;
  else if (m.type === "replay-end") { S.replayEnd = true; checkReplayEnd(); }
  else if (m.type === "tiles-digest") S.tilesInfo.builtSha256 = m.sha256;
  else if (m.type === "vote") { if (S.vote) { S.vote.peers.set(m.id, m.choice); votePrime(); } }      // r243
  else if (m.type === "peer-seat" || m.type === "peer-back") { hostPeerSeat(m.id, m.seat); if (m.act && m.seat >= 0) hostNotice(m.seat, talk.IS_BACK); }
  else if (m.type === "order") { if (m.nearest < PLAYERS) hostAnswer(m.nearest); }      // r248
  else if (m.type === "peer-full") hostPeerRefuse(m.id, say(P.the_match_is_full));
  else if (m.type === "peer-refused") hostPeerRefuse(m.id, signed.whyText(m.why));      // r245
  else if (m.type === "peer-timeout") hostPeerQuiet(m.id);      // r247
  else if (m.type === "peer-bad") hostPeerEnd(m.id, m.type === "peer-bad" ? say(P.sent_a_bad_control_line) : say(P.timed_out));
}

// --- settings (chads_video::Settings in localStorage), applied at once ------------------------
function applySettings(changed) {
  const s = S.settings;
  music.setVolume(s.master_volume, s.music_volume);                                   // native: master x music
  if (sound) sound.setVolume(Math.floor(s.master_volume * s.effects_volume / 100));   // native: master x effects
  if (changed === "all" || changed === "camera") S.cameraIndex = s.camera;
  if (changed === "all" || changed === "scope") S.scopeFov = s.scope_fov;
  if (changed === "fullscreen") setFullscreen(s.fullscreen);
  if (renderer) renderer.palette = s.colour_blind ? 1 : 0;                            // r241: the teams' colours
  if (renderer) renderer.look = s.graphics;                                           // r251: New, Simple or Classic
  if (changed === "sound") S.sounds = [];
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
  const wire = m.wire || wireSnapshot(frameBytes, smoke, m.smokeCount, m.bots, m.local, undefined, m.rules);
  if (!wire) return;
  if (m.peers && S.lan && frameBytes) { S.lan.frame = frameBytes; S.lan.wire = wire; hostSend(m, frameBytes, smoke); hostKeep(wire); }      // r247
  if (m.tickMs !== undefined) { S.tickMs.push(m.tickMs); if (S.tickMs.length > 300) S.tickMs.shift(); }
  const live = S.mode !== "replay";
  const now = performance.now();
  if (m.wire) enterMap(new DataView(wire).getUint32(0, true));      // r243: the host moved to another map
  S.prior = S.current;
  S.current = wire;
  S.hasPrior = !!S.prior && !m.started && !m.seeked;
  S.changedAt = now;
  S.mind = m.mind ? { seat: m.mindSeat, words: m.mind } : null;      // r255
  S.tick = m.tick; S.hash = m.hash; S.stream = m.stream;
  if (m.tick % 300 === 0 && live) S.hashes.push([m.tick, m.hash]);
  if (!live) { S.verifiedChecks = m.replayChecked; if (m.replayDiverged) S.verified = false; }
  const w = new DataView(wire);
  const own = m.local;
  const ownBot = ((m.bots >>> own) & 1) === 1;
  const watcher = watcherPage();                 // r232: own is then the seat the host coded for, not this page's
  voteObserve(w, live && !watcher && !m.range, m);           // r243
  if (m.range) rangeObserve(m.range, live && !m.started);      // r247
  if (live) {
    // r201: the stream's numbers and its last 5 s (the kill cam and the match stats).
    const t = m.tick / 30, snap = snapOf(wire);
    const added = scan.add(t, snap);
    killcam.observe(wire.slice(0), snap, t, added, scan.tracker, watcher);
    feedObserve(w, added, now);                                       // r240: the status feed
    if (!watcher && !m.range) progress.observe(wire, snap, t, scan.tracker);     // r232: the player's own progress
    // r235: the round's holds and awards (chads-director's command 3), kept as they were at a win
    const round = w.getUint32(8, true), won = w.getInt32(16, true) >= 0;
    if (!S.holds || round !== S.holdRound) { S.holds = director.holdMemory(); S.holdRound = round; S.awardsWon = null; }
    const dt = S.holdTick < 0 || m.tick <= S.holdTick ? 0 : Math.min(1, (m.tick - S.holdTick) / 30);
    S.holdTick = m.tick;
    if (!won) { S.awards = director.awards(wire, S.holds, dt); S.awardsWon = null; }
    else if (!S.awardsWon) S.awardsWon = director.awards(wire, S.holds, dt) || S.awards;
    // The tick just made: the own seat's pose for the prediction (a host's own player only; a
    // native joining client draws its snapshots smoothed, without prediction).
    prediction.low = !!(m.rules && (m.rules[0] & 1));
    if (!ownBot && frameBytes) prediction.authority(frameBytes, own, m.jumpPress || 0, now);
  }
  if (S.firePending) { S.firePending = false; control.fire = false; }
  // Travel: the answer to the press, when the snapshot has seen it.
  if (S.travelPending && w.getUint32(12, true) >= S.travelPress) {
    S.travelPending = false; S.travelTo = -1;
    if (w.getInt32(20, true) === 1) closeMenu();
    else menu.noticeCode = w.getInt32(20, true) === 2 ? NOTICE.alive : NOTICE.occupied;
  }
  // Taking a seat: in the bot's body now, the controls start from where it faces.
  if (S.seatRequest >= 0 && own === S.seatRequest && !ownBot) {
    S.seatRequest = -1;
    control = new Control(inputModuleCompiled, modules["arena-input"].meta, w.getFloat64(64 + 128 * own + 64, true));
    prediction.reset();
  }
  // r238: out in Elimination (the options word's bit 3): the seat waits for the next fight and
  // the camera follows a teammate still in it (the arrows change who; nothing is taken)
  let elimMask = 0;
  if (live && !ownBot && !watcher && (w.getUint32(10228, true) & 8) && w.getUint32(64 + 128 * own, true)
      && w.getInt32(64 + 128 * own + 4, true) <= 0) {
    const team = (own & 3) < 2;
    for (let seat = 0; seat < PLAYERS; ++seat)
      if (seat !== own && ((seat & 3) < 2) === team && w.getUint32(64 + 128 * seat, true) && w.getInt32(64 + 128 * seat + 4, true) > 0)
        elimMask |= 1 << seat;
  }
  S.elimMask = elimMask; S.elimOut = elimMask !== 0;
  const watching = ownBot || !live || watcher || S.elimOut;   // r232: a watch link's page always watches
  S.watching = watching; S.ownSlot = own; S.botsMask = m.bots;
  if (watching) {
    if (selectWatch(wire, (S.takePending && !watcher && !S.elimOut && !S.vote ? keys.TAKE : 0) | (S.seatRequest >= 0 ? keys.REQUESTED : 0))) {
      S.seatRequest = S.watchSeat; S.seatRequestAt = now;
      if (S.mode === "client") ++S.client.travelPress;      // native: ++input.travel_press, sent as 16 + seat
      else worker.postMessage({ type: "input", request: S.seatRequest });
    }
    S.takePending = false;
    // r234: outside a replay the director picks whom the camera follows (the Mosaic module
    // chads-director, the one the Windows game runs), among the seats a step could reach: a
    // watcher's every player, a Bot Battle's bots.
    if (S.director && live && S.seatRequest < 0 && !S.elimOut) {
      let present = 0;
      for (let seat = 0; seat < PLAYERS; ++seat) if (w.getUint32(64 + 128 * seat, true)) present |= 1 << seat;
      const t = now / 1000, dt = S.directorRanAt < 0 ? 0 : t - S.directorRanAt;
      S.directorRanAt = t;
      if (!S.directorMemory) S.directorMemory = director.memory();
      const d = director.pick(wire, S.directorMemory, S.watchSeat, watcher ? present : present & m.bots, t - S.directorCutAt, dt);
      if (d.cut && d.seat !== S.watchSeat) { S.watchSeat = d.seat; S.directorCutAt = t; }
    }
  } else S.watchSeat = -1;
  if (S.seatRequest >= 0 && now - S.seatRequestAt > 4000) S.seatRequest = -1;
  const slot = watching ? S.watchSeat : own;
  setSlot(wire, slot);
  if (S.prior) setSlot(S.prior, slot);
  // Sound: everything new the listener can hear, from the watched player's head.  r233: the
  // cue module runs with the sound off too, for its flag calls (kinds 9..12, the band byte the
  // flag's team), which the HUD announces for three seconds.
  if (sound.cues && !m.seeked && !m.started) {
    const p = 64 + 128 * slot;
    const ear = [w.getFloat64(p + 48, true), w.getFloat64(p + 88, true) + 1.86, w.getFloat64(p + 56, true)];
    const list = sound.cues.observe(wire, ear, S.settings.sound_indicator ? 31 : 23);      // r241: 8 the sound indicator
    const hill = (w.getUint32(10228, true) & 64) ? 4 : 0;   // r234: King of the Hill's calls are 4 and 6
    for (let at = 0; at + 8 <= list.length; at += 8)
      if (list[at] === 1 && list[at + 1] >= 9 && list[at + 1] <= 12) {
        S.flagCall = [list[at + 1] - 9 + hill, list[at + 4]]; S.flagCallUntil = performance.now() / 1000 + 3;
      } else if (list[at] === 2 && list[at + 1] >= 8 && list[at + 1] <= 11) {
        // r235: a Domination point taken, the listener's pickup, a medal (code and b from the cue
        // module, after the call's sound); a medal counts in the profile.  r237: 11 an
        // Elimination fight won (b: the team)
        S.flagCall = [list[at + 1], list[at + 4]]; S.flagCallUntil = performance.now() / 1000 + 3;
        if (list[at + 1] === 10 && !watching && live && !m.range) profileMedal(list[at + 4]);
      } else if (list[at] === 2 && list[at + 1] === 12) { S.hitAt = now; S.hitKind = list[at + 4] ? 1 : 0; }   // r240: a hit, a kill
      else if (list[at] === 2 && list[at + 1] === 13) {                // r240: harm, and where from
        if (list[at + 4] < 16) { S.hurt.push([list[at + 4], now]); if (S.hurt.length > 4) S.hurt.shift(); }
      } else if (list[at] !== 2 && list[at + 7] >= 1 && list[at + 7] <= 16 && (list[at + 1] <= 7)) {
        // r241: the sound indicator: a shot, a blast, a jetpack or a vehicle, and where from
        const kind = list[at] === 1 && list[at + 2] & 1 ? 1 : list[at + 1] >= 6 ? 2 : 0;      // r252: byte 2 carries the layer too
        S.sounds.push([list[at + 7] - 1, kind, now]); if (S.sounds.length > 8) S.sounds.shift();
      }
    if (sound.ctx) sound.run(list);
  }
  if (m.started) { S.watchCam.ready = false; S.metrics.setupMs = Math.round(m.setupMs); }
  if (m.seeked) { S.replayEnd = false; S.metrics.lastSeekMs = Math.round(m.seekMs); statusLine.textContent = S.helpText; }
}
// r247: the practice range: the run going on, and the best one this browser kept
const RANGE_KEY = "chads.range.v1";
const keptRun = () => { try { return Number(localStorage.getItem(RANGE_KEY)) || 0; } catch { return 0; } };
function rangeObserve(now, live) {
  const before = S.range;
  const b = !before || !before.best ? range.best(keptRun(), 0, 0) : before.best;
  S.range = { ...now, best: b, fresh: !!before && before.fresh && now.state === 2 };
  if (!live || !before || now.runs !== before.runs + 1) return;
  const r = range.best(b.kept, now.down, Math.min(101, now.accuracy));
  S.range.best = r; S.range.fresh = r.fresh;
  if (r.fresh) try { localStorage.setItem(RANGE_KEY, String(r.kept)); } catch { /* not kept */ }
  if (sound.cues && sound.ctx) sound.run(sound.cues.play(r.fresh ? 12 : 11));
}
// r243: voting for the next map. From a win until the next round begins every player may choose one
// of the maps the module chads-vote offers; the host's page counts and moves the match.
function voteObserve(w, on, m) {
  const won = w.getInt32(16, true) >= 0;
  if (!on) { S.vote = null; return; }
  if (won && !S.vote && !customMatch(S.cfg)) {
    const choices = voting.offer(w.getUint32(0, true), w.getUint32(8, true), (w.getUint32(10228, true) & 2) !== 0);
    if (choices[0] !== voting.NONE) { S.vote = { choices, own: voting.NONE, peers: new Map(), until: m.tick / 30 + 6 }; S.seatRequest = -1; }
  } else if (!won && S.vote) {
    const vote = S.vote; S.vote = null;
    if (S.mode === "client") return;
    const map = vote.choices[voteCount(vote, m.peers).winner];
    if (map !== vote.choices[0]) moveMatch(map, w.getUint32(8, true), seriesOf(w));      // r246: the next round has begun: its number goes on (it skipped one)
  }
}
// peers: [id, seat] of the players still here, when known
function voteCount(vote, peers) {
  const here = peers ? new Set(peers.map((p) => p[0])) : null;
  return voting.tally([vote.own, ...[...vote.peers].filter(([id]) => !here || here.has(id)).map(([, choice]) => choice)]);
}
function voteFor(choice) {
  if (!S.vote || S.vote.choices[choice] === voting.NONE || S.vote.own === choice) return;
  S.vote.own = choice;
  if (S.mode === "client") ++S.client.travelPress;      // sent as 16 + the choice (clientSend)
  else votePrime();
}
// The leading map's sight tiles are fetched while the vote runs, so the move itself is short.
function votePrime() {
  const map = S.vote.choices[voteCount(S.vote).winner];
  S.primed = (S.primed || Promise.resolve()).then(() => prepareMap(map)).then(() => { if (S.phase === "playing") statusLine.textContent = S.helpText; })
    .catch((e) => console.warn("map not ready", e));
}
// The host's match goes on on another map: a new match with the same settings, the same players
// and links; the one that ended is kept as its own replay.
async function moveMatch(map, round, series) {
  if (S.moving) return;
  S.moving = true;
  const cfg = S.cfg, lan = S.lan, help = S.helpText, still = () => S.phase === "playing" && S.cfg === cfg;
  try {
    await S.primed; await prepareMap(map);
    if (!still()) return;
    clearInterval(S.autosave);
    await persist(true);
    if (!still()) return;
    S.replayKey = null;
    const next = { ...cfg, map, round, seed: crypto.getRandomValues(new Uint32Array(1))[0] };
    delete next.series; delete next.from;
    if (series) { next.series = String(series); next.from = S.ownSlot; }      // r246: the rounds won so far, and the host's seat they were won in
    const seats = lan ? Object.fromEntries([...lan.peers].map(([id, p]) => [id, p.seat])) : null;
    const carry = lan ? [...lan.peers].filter(([, p]) => p.link.open).sort((a, b) => a[1].seat - b[1].seat).map(([id]) => id) : [];
    resetMatch(next, "live");
    S.lan = lan;
    const started = waitFor("snapshot");
    worker.postMessage({ type: "start", cfg: next, carry, seats });
    await started;
    if (S.phase !== "playing") return;
    enterPlay(help);
    S.autosave = setInterval(() => persist(false), 5000);
  } finally { S.moving = false; }
}
// A joined match, or its replay, whose snapshots are now of another map: the page follows.
function enterMap(map) {
  if (map === S.map) return;
  S.map = map; S.mapHud = hudMap(records[map]);
  view.load(map, records[map]); prediction.load(map, records[map]); prediction.reset();
  if (S.mode === "client") S.label = say(P.lan_joined, customMatch({ map }) ? S.custom.name : MAP_TITLES[map]);
  S.current = S.prior = null; S.watchCam.ready = false; S.talkOpen = -1; S.talkLine = null; calls.reset();
  killcam = new KillCam(); S.killcam = killcam;
}
// r240: the status feed's lines: each new kill of the round (killer, victim, weapon slot), the
// mutator when a round starts, and with Weapon of the Round each new weapon.  Lines last 5 s.
function feedObserve(w, added, now) {
  const round = w.getUint32(8, true);
  const mutator = (w.getUint32(10228, true) & 16) ? (w.getUint32(364, true) >>> 12) & 7 : 0;
  if (round !== S.feedRound) {
    S.feedRound = round; S.feedWeapon = -1; S.feed = []; S.hurt = [];
    if (mutator >= 1 && mutator <= 4) S.feed.push([2, mutator, 0, 0, now]);
  }
  if (mutator === 4) {
    const held = w.getInt32(64 + 128 * (w.getUint32(4, true) % 20) + 20, true);
    if (held >= 0 && held <= 7 && held !== 3 && held !== S.feedWeapon) {
      S.feedWeapon = held; S.feed.push([3, held < 5 ? held : held + 1, 0, 0, now]);
    }
  }
  if ((w.getUint32(10228, true) >>> 7 & 3) === 3) {      // r250: the Weapon Ladder: each new rung of the seat shown
    const at = 64 + 128 * (w.getUint32(4, true) % 20), held = w.getInt32(at + 20, true);
    if (held >= 0 && held <= 7 && held !== S.feedWeapon) {
      S.feedWeapon = held; S.feed.push([4, held < 5 ? held : held + 1, Math.min(8, Math.max(0, w.getInt32(at + 8, true)) + 1), 0, now]);
    }
  }
  const kills = scan.tracker.kills;
  for (let i = Math.max(0, kills.length - added); i < kills.length; ++i) {
    const k = kills[i];
    S.feed.push([1, k.killer >= 0 && k.killer < 20 ? k.killer : 99, k.victim, k.weapon >= 0 && k.weapon < 9 ? k.weapon : 99, now]);
  }
  while (S.feed.length && (S.feed.length > 5 || now - S.feed[0][4] >= 5000)) S.feed.shift();
}
function setSlot(wire, slot) { new DataView(wire).setUint32(4, slot, true); }
// In a replay every player can be watched; in a Bot Battle, the bots (← → step through them).
// r229: which seat that is, and whether a take asked for becomes a seat request (flags: keys.TAKE,
// keys.REQUESTED), is the Mosaic module chads-keys' (game/keys.js). Returns true for a request.
// r232: a watch link's page follows any seat as a replay does (keys.REPLAY), which also means the
// module never grants it a take.
function selectWatch(wire, flags = 0) {
  const w = new DataView(wire);
  let present = 0;
  for (let seat = 0; seat < PLAYERS; ++seat) if (w.getUint32(64 + 128 * seat, true)) present |= 1 << seat;
  // r238: out in Elimination the seats that can be watched are the teammates still in the fight
  // (the module's bot mask is then theirs), and a seat that cannot be steps on to one that can
  if (S.elimOut && S.mode !== "replay") {
    let r = keys.watch(flags & ~keys.TAKE, S.watchSeat, S.watchStep, S.ownSlot, S.elimMask, S.elimMask);
    if (!((S.elimMask >>> r.seat) & 1)) r = keys.watch(0, r.seat, 1, S.ownSlot, S.elimMask, S.elimMask);
    S.watchSeat = r.seat; S.watchStep = 0;
    return false;
  }
  const r = keys.watch(flags | (S.mode === "replay" || watcherPage() ? keys.REPLAY : 0), S.watchSeat, S.watchStep, S.ownSlot, present, S.botsMask);
  S.watchSeat = r.seat;
  S.watchStep = 0;
  return r.take;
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
  pollPad();                                 // r243
  if (S.phase === "title") {
    // r249: a panel on a phone has the whole screen (the header is put away) and is drawn larger
    const small = touch.used && room.h < 500 && room.w > room.h && title.kind !== 0;
    if (document.body.classList.contains("panel") !== small) { document.body.classList.toggle("panel", small); title.zoom = small ? 1.18 : 1; fitCanvas(); }
    title.draw(now); return;
  }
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
  // r235: the free camera: the arrows turn, the module moves the eye
  const flying = S.fly.on && watchView && !killcam.active;
  if (S.fly.on && !flying && !(S.watching || S.mode === "replay")) S.fly.on = false;
  if (flying) {
    const f = S.fly, h = f.held, has = (...c) => c.some((x) => h.has(x));
    f.yaw = remainder(f.yaw + ((has("ArrowRight") ? 1 : 0) - (has("ArrowLeft") ? 1 : 0)) * 1.8 * elapsed, TAU);
    f.pitch = Math.max(-1.45, Math.min(1.45, f.pitch + ((has("ArrowUp") ? 1 : 0) - (has("ArrowDown") ? 1 : 0)) * 1.2 * elapsed));
    const held = (has("KeyW") ? 1 : 0) | (has("KeyS") ? 2 : 0) | (has("KeyA") ? 4 : 0) | (has("KeyD") ? 8 : 0)
      | (has("KeyE", "Space") ? 16 : 0) | (has("KeyQ", "ControlLeft") ? 32 : 0) | (has("ShiftLeft", "ShiftRight") ? 64 : 0);
    [f.x, f.y, f.z] = director.fly(held, f.yaw, f.pitch, S.paused ? 0 : elapsed, f.x, f.y, f.z);
    yaw = heading = f.yaw; pitch = f.pitch;
  }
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
  if (flying) flyEye(rendered, slot);      // r235: the eye stands in a seat nobody holds (or the one watched)
  const scope = S.rightAim && cam.weapon === 4 && !watchView ? S.scopeFov : 0;
  // r232: the player's own figure wears the look they chose (not a watched seat's, nor a replay's)
  const look = watchView || S.mode === "replay" || watcherPage() ? 0 : S.look;
  const composed = view.compose(rendered, yaw, pitch, scope, flying ? 5 : S.cameraIndex, W, H, look | (S.settings.view_fov << 8));   // r241: the field of view
  if (composed.status) { statusLine.textContent = say(P.view_refused, composed.status); return; }
  S.sight = { eye: composed.frame.eye, matrix: composed.frame.commands[0].matrix, yaw, pitch };      // r247: where a ping looks, and its marker
  const fx = fxSprites(rendered, composed.frame.eye, yaw, pitch, delay, rows) || { count: 0, alphaCount: 0 };
  hud.watchMode = killcam.active ? 3 : !live ? 2 : S.watching ? (watcherPage() || S.elimOut ? WATCHER_HUD_MODE : 1) : 0;
  const aligned = Math.abs(remainder(cam.heading - cam.yaw, TAU)) < .025 && Math.abs(cam.aimPitch - cam.pitch) < .025;
  const hs = hud.compose(wire, S.mapHud, { link: S.label, menu: S.paused ? 1 : 0, touch: touch.used, header: S.mouseMode === 2 ? 1 : 0,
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
  if (S.metrics.frames % 60 === 0) easePicture(now);      // r249
}

// r238: out in Elimination the watching banner names the teammate followed (who may be a
// person, not a bot) and has no camera line; otherwise it is the words module's.
function drawWatchingBanner(hud, seat, mode, taking, auto) {
  if (S.elimOut && S.current) drawGoalText(hud, say(P.banner_watching) + seatName(seat, mode, new DataView(S.current).getUint32(10224, true)));
  else drawWatchingWords(hud, seat, mode, taking, auto);
}
// The native loop's HUD additions, in its order: the replay timeline, the goal banner, the talk
// line, the match stats, the FPS label, the header strip, and the match menu when paused.
function overlay(wire, live) {
  const dv = new DataView(wire);
  const seconds = S.tick / 30, total = S.replayTicks / 30;
  if (!live && !S.paused) timeline(total);
  // r228: the goal banner is placed and drawn by the platform module chads-match-text
  // (game/words.js); which banner it is, and its numbers, are chosen here.
  // r229: which banner (none under the menu), and the replay's state on it, is the Mosaic module chads-keys' answer.
  const chosen = keys.banner((S.paused ? keys.MENU : 0) | (live ? 0 : keys.REPLAY) | (killcam.active ? keys.KILLCAM : 0)
    | (S.watching ? keys.WATCHING : 0) | (S.replayPaused ? keys.PAUSED : 0) | (S.replayEnd ? keys.ENDED : 0)
    | (S.seatRequest >= 0 ? keys.REQUESTED : 0), S.speedStep, S.tick, S.replayTicks, performance.now() / 1000,
    S.highlightNoticeUntil, live ? -1 : S.highlightPlaying);
  if (chosen.kind === 5) drawGoalText(hud, killcam.banner);
  else if (chosen.kind === 4) drawNoHighlights(hud);
  else if (chosen.kind === 1) {
    const h = S.replayScan.highlights[S.highlightPlaying];
    drawHighlightBanner(hud, S.highlightPlaying + 1, S.replayScan.highlights.length, h.label, seconds, total);
  } else if (S.fly.on && (chosen.kind === 2 || chosen.kind === 3)) drawGoalText(hud, say(P.free_camera));      // r235
  else if (chosen.kind === 2) {
    const seat = dv.getUint32(4, true), mode = dv.getUint32(52, true), bots = dv.getUint32(10224, true);
    drawReplayBanner(hud, seconds, total, chosen.a, seat, mode, bots);
  } else if (chosen.kind === 3 && !S.paused && performance.now() / 1000 < S.flagCallUntil) {
    drawFlagCall(hud, S.flagCall[0], S.flagCall[1]);     // r233: in the watching banner's place for three seconds
  } else if (chosen.kind === 3) {
    const seat = dv.getUint32(4, true), mode = dv.getUint32(52, true);
    // r232: the module's watching banner names a bot; a watch link's page may follow a person.
    // r234: and whether the director has the camera (V gives it back)
    const auto = S.mode === "replay" ? 0 : S.director ? 1 : 2;
    if (watcherPage()) drawGoalText(hud, say(P.banner_watching) + seatName(seat, mode, dv.getUint32(10224, true))
                                         + (auto === 1 ? say(P.auto_camera) : auto === 2 ? say(P.v_for_auto_camera) : ""));
    else drawWatchingBanner(hud, seat, mode, chosen.a === 1, auto);
  } else if (!S.paused && performance.now() / 1000 < S.flagCallUntil) drawFlagCall(hud, S.flagCall[0], S.flagCall[1]);
  if (live && S.watching && !S.elimOut && !S.paused && !killcam.active && !killcam.statsOpen && !touch.used) mindView(dv.getUint32(4, true));      // r255
  else askMind(-1);
  const lost = S.paused ? "" : hostSilence();      // r247: a joined player whose host is silent
  if (lost) drawGoalText(hud, lost);
  // r240: the hit marker, the damage marks and the status feed (chads-match-text op 10)
  if (live && !S.paused && !killcam.active && !killcam.statsOpen) {      // none under the stats panel
    const at = performance.now(), mode = dv.getUint32(52, true), bots = dv.getUint32(10224, true);
    const other = watcherPage() || S.watching, me = other ? 99 : dv.getUint32(4, true);   // following someone: no "you"
    drawFeedback(hud, other ? 1e9 : at - S.hitAt, S.hitKind, mode, bots, me,
                 other ? [] : S.hurt.filter((h) => at - h[1] < 1000).map((h) => [h[0], at - h[1]]),
                 S.feed.filter((l) => at - l[4] < 5000).map((l) => [l[0], l[1], l[2], l[3], at - l[4]]),
                 S.settings.sound_indicator ? S.sounds.filter((s) => at - s[2] < 700).map((s) => [s[0], s[1], at - s[2]]) : []);
  }
  // r247: quick messages: the list, what was said and the markers
  if (!S.paused && !killcam.statsOpen)
    calls.draw(hud, performance.now(), { teams: dv.getUint32(52, true) === 1, bots: dv.getUint32(10224, true), own: S.ownSlot,
                                         matrix: killcam.active || !S.sight ? null : S.sight.matrix, eye: S.sight && S.sight.eye, allowed: mayCall() });
  // r248: everyone's connection beside the stats; while playing only one's own, when it is bad
  if (live && !S.paused && !killcam.active && !S.vote) {
    const rows = S.lan ? linkRows() : S.mode === "client" && S.client && performance.now() - S.client.linksAt < 5000 ? S.client.links : [];
    if (rows.length && (killcam.statsOpen || S.mode === "client"))
      drawLinks(hud, !killcam.statsOpen, dv.getUint32(52, true) === 1, dv.getUint32(10224, true), S.ownSlot, rows);
  }
  if (S.range && !S.paused && !killcam.statsOpen)
    drawRange(hud, { ...S.range, bestDown: S.range.best.down, bestAccuracy: S.range.best.accuracy }, Math.max(0, Math.min(7, live ? control.weapon : player(wire, 0).weapon)));
  // Talk: E beside a contact (the Market Annex's or Town's people).
  const map = dv.getUint32(0, true), slot = dv.getUint32(4, true);
  const self = player(wire, slot < 4 ? slot : 0);
  S.talkNear = contacts.nearest(map, slot, self);
  if (S.talkOpen >= 0 && S.talkOpen !== S.talkNear) S.talkOpen = -1;
  if (S.talkOpen < 0) S.talkLine = null;
  else if (!S.talkLine) S.talkLine = contactWords(contacts.wordSet(map), S.talkOpen, 2);
  if (!S.paused && S.talkOpen >= 0 && S.talkLine) {
    hud.fill(300, 392, 900, 506, 0x0A1116, 235);
    hud.text(contactWords(contacts.wordSet(map), S.talkOpen, 0), 316, 398, 884, 428, 0xFFB455, 1, 0);
    wrapText(S.talkLine, 316, 430, 884, 480, 0xFFF1D6);
    hud.text(say(P.e_close), 316, 478, 884, 502, 0x9FB4BF, 1, 0);
  } else if (!S.paused && S.talkNear >= 0) {
    hud.fill(400, 440, 800, 474, 0x0A1116, 220);
    hud.text(contactWords(contacts.wordSet(map), S.talkNear, 1), 408, 443, 792, 471, 0xFFF1D6, 1, 0);
  }
  if (!S.paused && killcam.statsOpen && !killcam.active && live) statsPanel();
  if (!S.paused) { hud.fill(537, 16, 649, 50, 0x0A1116); hud.text(say(P.fps, S.fps), 545, 19, 641, 45, 0xFFF1D6, 1, 0); }
  if (S.mouseMode === 2) {
    hud.fill(0, 0, 1200, 40, 0x0A1116);
    hud.text(say(P.chads_du_combat_part_deux), 16, 5, 930, 35, 0xFFB455, 0, 0);
  }
  // r246: the match series: one line under the frame rate, the standings between rounds
  // (over the kill cam, too, as the match stands now)
  const sv = live && S.current ? new DataView(S.current) : dv, series = S.paused ? 0n : seriesOf(sv);
  if (series) drawSeries(hud, series, sv.getUint32(52, true), sv.getUint32(10224, true), !live || S.watching || watcherPage() ? 99 : S.ownSlot, sv.getInt32(16, true) >= 0);
  // r243: the vote for the next map; the counts are the host's to show
  if (S.vote && live && !S.paused)
    drawVote(hud, S.vote.own, S.vote.choices, S.mode === "client" ? null : voteCount(S.vote).counts, S.vote.until - seconds);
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
// r255: what the watched bot knows (B while watching).  The match's thread answers with each
// snapshot; only the game that runs the match can, so a joined player is told so.
function askMind(seat) {
  if (seat === S.mindSeat) return;
  S.mindSeat = seat;
  if (worker) worker.postMessage({ type: "mind", seat });
}
const MIND_HINT = BigUint64Array.of(0n, 98n), MIND_NONE = BigUint64Array.of(0n, 99n);
function mindView(seat) {
  const own = S.mode !== "client" && !watcherPage();
  askMind(own && S.mindOn ? seat : -1);
  const mind = !S.mindOn ? MIND_HINT : !own ? MIND_NONE : S.mind && S.mind.seat === seat ? S.mind.words : null;
  if (mind) drawMind(hud, S.mapHud.half, mind);
}
function statsPanel() {
  const t = S.tick / 30;
  const { numbers, last } = killcam.numbers(scan.tracker, t);
  // r232: a watcher has no row of its own: the row of the player it follows is the one marked.
  const selfRow = killcam.active ? killcam.self : watcherPage() && S.watchSeat >= 0 ? S.watchSeat : S.ownSlot;
  const seats = statsRows(numbers, selfRow);
  // r228: the panel is placed and drawn by the platform module chads-match-text (game/words.js):
  // its box, the title, the column heads, each row (the player's own highlighted) and the hint.
  drawPanel(hud, last && numbers.winner >= 0, numbers.mode, numbers.winner, numbers.bots, selfRow, seats.map((seat) => {
    const p = numbers.players[seat];
    return [seat, p.kills, p.deaths, p.best_streak, p.longest_kill, p.dealt, p.accuracy(), p.favourite()];
  }));
  // r235: after a win, the awards and the seconds to the next match (6 s after the win) under it
  if (last && numbers.winner >= 0 && S.awardsWon)
    drawEnd(hud, S.awardsWon, Math.max(0, Math.ceil(killcam.winUntil - 4 - t)), numbers.mode, numbers.bots, seats.length,
            watcherPage() || S.watching ? null : ownAccuracy(progress.byWeapon));      // r240: the player's own accuracy by weapon
}

// r200: the replay's timeline under the banner (330..870 at y 94..102), with r201's marks.
// r228: placed and drawn by the platform module chads-match-text (game/words.js) from the seconds
// played, the replay's seconds and each highlight's start; TIMELINE above is where a click lands.
function timeline(total) {
  drawTimeline(hud, S.tick / 30, total, ((S.replayScan && S.replayScan.highlights) || []).map((h) => h.start));
}

function avg(a) { return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0; }
function pct(a, p) { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; }
function info() {
  const mem = performance.memory ? ` · JS heap ${(performance.memory.usedJSHeapSize / 1048576).toFixed(0)} MB` : "";
  const t = S.tick / 30;
  const mode = S.mode === "replay" ? `Replay ${S.speed}x${S.replayPaused ? " paused" : ""} · ${clock(t)} / ${clock(S.replayTicks / 30)}${S.verified === false ? " · DIVERGED" : S.verifiedChecks ? ` · ${S.verifiedChecks} hash checks equal` : ""}`
    : (S.watching ? `Watching seat ${S.watchSeat + 1}` : `Playing seat ${S.ownSlot + 1}`)
      + (S.mode === "client" && S.client ? ` · joined · ${S.client.seq} snapshots · ${(S.client.bytes / 1024).toFixed(0)} KiB in · ${S.client.link.kind}` : "")
      + (S.lan ? ` · LAN host · ${S.lan.peers.size} joined` : "")
      + (S.lan && S.lan.watchers.size ? ` · ${S.lan.watchers.size}${say(P.info_watching)}` : "");   // r232
  $("info").textContent = `${customMatch({ map: S.map }) ? S.custom.name : MAP_TITLES[S.map]} · ${mode} · tick ${S.tick} · ${S.mode === "client" ? "state on the host" : `state ${S.hash}`} · frame ${avg(S.frameMs).toFixed(1)} ms (p95 ${pct(S.frameMs, .95).toFixed(1)}) · draw+compose ${avg(S.composeMs).toFixed(2)} ms · engine tick ${avg(S.tickMs).toFixed(2)} ms${mem}`;
}
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

// r249: on a touch screen a match fills it (the page's header and lines are put away), the title
// fills what is under the header; `room` is the screen and what a notch takes, for the controls.
const room = { w: 0, h: 0, left: 0, right: 0, top: 0, bottom: 0 };
let softness = 1000, softAt = 0;                 // the picture's scale in thousandths (chads-touch command 2)
function fitCanvas() {
  document.body.classList.toggle("touch", touch.used);
  document.body.classList.toggle("play", touch.used && S.phase === "playing");
  const box = $("stage").getBoundingClientRect(), edge = getComputedStyle($("touch"));
  // (the page's own size: a phone's innerWidth is larger while anything is wider than the screen)
  const page = document.documentElement;
  Object.assign(room, { w: page.clientWidth, h: touch.used ? Math.min(page.clientHeight, window.innerHeight) : window.innerHeight, left: parseFloat(edge.paddingLeft) || 0, right: parseFloat(edge.paddingRight) || 0,
                        top: parseFloat(edge.paddingTop) || 0, bottom: parseFloat(edge.paddingBottom) || 0 });
  const full = Math.min(window.devicePixelRatio || 1, 2), ratio = full * softness / 1000;
  let w = box.width, h = (w * H) / W;
  const high = document.fullscreenElement || (touch.used && S.phase === "playing") ? room.h
    : touch.used ? room.h - document.querySelector("header").offsetHeight : window.innerHeight - 70;
  if (h > high) { h = high; w = (h * W) / H; }
  for (const c of [canvas, titleCanvas, ui]) { c.style.width = `${Math.round(w)}px`; c.style.height = `${Math.round(h)}px`; }
  ui.style.setProperty("--u", `${(Math.round(w) / W).toFixed(4)}px`);
  titleCanvas.width = Math.round(w * full); titleCanvas.height = Math.round(h * full);
  if (renderer) renderer.resize(Math.round(w * ratio), Math.round(h * ratio));
}

// r249: a touch makes this a touch page, a mouse or a key makes it an ordinary one again (a laptop
// with a touch screen has both).
function usedTouch(on) {
  if (touch.used === on) return;
  touch.used = on;
  if (on) releaseLock();
  fitCanvas();
}
window.addEventListener("pointerdown", (e) => usedTouch(e.pointerType === "touch"), true);
window.addEventListener("keydown", (e) => { if (e.isTrusted && !lanScreens.open) usedTouch(false); }, true);
// r249: a call or another app stops a phone's sound, and only a touch may start it again
window.addEventListener("pointerup", (e) => {
  if (e.pointerType === "touch" && S.phase === "playing") for (const s of [sound, music]) if (s && s.ctx && s.ctx.state !== "running" && s.ctx.state !== "closed") s.ctx.resume().catch(() => {});
}, true);
if (window.matchMedia && matchMedia("(hover: none) and (pointer: coarse)").matches) touch.used = true;
// A match on a touch screen: the whole screen, on its side, and it stays lit. Each is asked for
// and none is needed: an iPhone has no full screen for a page.
let wholeScreen = false, awake = null;
async function touchScreen(on) {
  if (on && touch.used) {
    try { if (!document.fullscreenElement && $("stage").requestFullscreen) { await $("stage").requestFullscreen(); wholeScreen = true; } } catch { /* not allowed here */ }
    try { if (wholeScreen) await screen.orientation.lock("landscape"); } catch { /* held as the player holds it */ }
    try { if (navigator.wakeLock) awake = await navigator.wakeLock.request("screen"); } catch { /* it may dim */ }
  } else if (!on) {
    if (awake) { awake.release().catch(() => {}); awake = null; }
    if (wholeScreen && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    wholeScreen = false;
  }
}
// The picture's sharpness on a slow phone: asked of the module every second while a match is drawn.
function easePicture(now) {
  if (!touch.used || S.paused || S.frameMs.length < 40 || document.hidden) return;
  const mid = (a) => { const s = a.slice(-40).sort((x, y) => x - y); return s[s.length >> 1] * 1000; };
  const next = touch.ease(softness, mid(S.frameMs), mid(S.composeMs), now - softAt, S.settings.fps);
  if (next !== softness) { softness = next; softAt = now; S.frameMs = []; fitCanvas(); }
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
  if (S.mouseMode === 0 && S.mode !== "replay" && !watcherPage()) takeLock();   // r232: a watcher aims nothing
}
function takeLock() {
  if (touch.used) return;                  // r249: fingers need no pointer lock
  if (document.pointerLockElement === canvas) return;
  try { const p = canvas.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch { /* needs a gesture */ }
}
let releasing = false;
function releaseLock() {
  if (document.pointerLockElement) { releasing = true; document.exitPointerLock(); }
}

// --- the title's outcomes -------------------------------------------------------------------
const booted = boot();
booted.catch((e) => { statusLine.textContent = say(P.could_not_load) + e.message; console.error(e); });

// r232: the match's mode word: teams (1), and above the low byte low gravity (256), capture the
// flag (512, a team game), and in a Bot Battle the bots' personalities (1024).  r233: the host
// picks them (o.styles): 0 mixed (1024 alone), 1 plain (no 1024), 2..5 every bot aggressive,
// careful, a hunter or a flyer (1024 and the personality in the three bits from 2048).
// r234: King of the Hill (16384, a team game), and the match's options: the score (bits from
// 32768: 1 short, 2 long, r250: 3 the Weapon Ladder, free for all only), the time limit (from 131072: 1..3 five, ten, fifteen minutes) and the
// weapons (from 524288: 1 rockets, 2 laser, 3 sniper rifles).
// r235: Domination (4194304, a team game, not with the flags or the hill) and the pickups (8388608).
// r237: Elimination (2097152, a team game, not with the flags, the hill or the points).
// r240: the mutator (16777216 * 1..4: Instakill, Vampire, Big Heads, Weapon of the Round).
// r246: the match series (134217728 * 1..2: best of three, best of five).
function modeOf(o, battle) {
  const styles = battle ? (o.styles | 0) : 1;
  return (o.teams || o.ctf || o.hill || o.dom || o.elim ? 1 : 0) | (o.low ? 256 : 0) | (o.ctf ? 512 : 0)
    | (styles === 1 ? 0 : 1024) | (styles >= 2 ? (styles - 1) << 11 : 0)
    | (o.hill && !o.ctf ? 16384 : 0) | (o.ladder ? 3 : (o.score | 0) % 3) * 32768 | ((o.time | 0) & 3) * 131072 | ((o.weapons | 0) & 3) * 524288
    | (o.dom && !o.ctf && !o.hill ? 4194304 : 0) | (o.picks ? 8388608 : 0)
    | (o.elim && !o.ctf && !o.hill && !o.dom ? 2097152 : 0)
    | ((o.mutator | 0) % 5) * 16777216 | ((o.series | 0) % 3) * 134217728;
}
async function play(o) {
  await booted;
  try { S.look = loadProfile()[16] | 0; } catch { S.look = 0; }      // r232: the look chosen in the Profile panel
  if (o.kind === "replay") return startReplay(o.id);
  const seed = params.get("seed") ? Number(params.get("seed")) >>> 0 : crypto.getRandomValues(new Uint32Array(1))[0];
  // Native: Local practice listens on 127.0.0.1 only; Host Game (Multiplayer) and Host Bot Battle
  // listen on the LAN, so here they are LAN hosts (cfg.lan) that players may join by invite.
  if (o.kind === "range") {                  // r247: always on its own map as shipped
    const r = range.place();
    await startMatch({ map: r.map, mode: r.mode, enemies: 0, seed, skill: 0, bots: 0, watch: 0, practice: 1, range: 1, kind: "range" });
    return;
  }
  const cfg = o.kind === "practice" || o.kind === "host"
    ? { map: o.map, mode: modeOf(o, false), enemies: o.enemies ? 1 : 0, seed, skill: 0, bots: 0, watch: 0, practice: 1, kind: o.kind, ...(o.kind === "host" ? { lan: 1 } : {}) }
    : { map: o.map, mode: modeOf(o, true), enemies: 1, seed, skill: o.skill, bots: o.bots, watch: o.watch ? 1 : 0, kind: "battle", lan: 1 };
  await startMatch(cfg);
  if (o.kind === "host" && !params.get("noinvite")) { openMenu(); openInvite(); }
}

async function prepareMap(m) {
  const how = params.get("tiles") === "build" || (S.custom && m === S.custom.base) ? "built" : "prebuilt";      // r242
  const t0 = performance.now();
  if (S.tilesLoaded && S.tilesLoaded.has(m)) return;
  let file = null;
  if (how === "prebuilt") {
    statusLine.textContent = say(P.loading_s_sight_tiles, MAP_TITLES[m]);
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
  wearMap(cfg.range ? null : S.ownMap);      // r247: the range is on the shipped map
                                             // r244: not the map of a replay or a joined game before this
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
  const mapTitle = customMatch(cfg) ? S.custom.name : MAP_TITLES[cfg.map];      // r242
  S.label = kind === "replay" ? say(P.replay) : kind === "client" ? say(P.lan_joined, mapTitle)
    : cfg.range ? say(P.range_label, mapTitle) : say(cfg.lan ? P.lan_host_label : P.browser_label, mapTitle, cfg.skill === 1 ? say(P.easy_bots) : cfg.skill === 2 ? say(P.hard_bots) : "");
  S.events = []; S.hashes = []; S.current = S.prior = null; S.watchSeat = -1; S.seatRequest = -1; S.takePending = false;
  S.director = true; S.directorCutAt = 0; S.directorRanAt = -1; S.directorMemory = director.memory();
  S.fly.on = false; S.fly.held.clear();      // r235
  S.holds = null; S.holdRound = -1; S.holdTick = -1; S.awards = S.awardsWon = null;      // r235
  S.verified = null; S.verifiedChecks = 0; S.replayEnd = false; S.speedStep = 0; S.speed = 1; S.replayPaused = false; S.dryPress = 0xffffffff;
  S.highlightPlaying = -1; S.highlightNoticeUntil = -1; S.replayScan = null; S.flagCallUntil = -1; S.paused = false; S.rightAim = S.leftDown = false;
  S.travelPending = false; S.travelTo = -1; S.travelPress = 0; S.talkOpen = -1; S.talkLine = null; S.vote = null; S.sight = null; S.range = null; calls.reset();
  scan = new ReplayScan(); killcam = new KillCam(); S.killcam = killcam; prediction.reset();
  S.settings = video.load(); applySettings("all");      // a game starts from the saved settings
  control = new Control(inputModuleCompiled, modules["arena-input"].meta, 0);
  sound.cues.reset();
}
async function begin(cfg, kind, replay) {
  resetMatch(cfg, kind);
  S.lan = cfg.lan && kind !== "replay" ? { peers: new Map(), invite: null, names: 0, watchers: new Watchers(), signed: false, removed: new Set(), tag: talk.newTicket(), kept: [], beat: 0, beatAt: 0, frame: null } : null;   // r232: watchers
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
  enterPlay(kind === "replay" ? say(P.replay_player_space_pause_speed)
    : cfg.watch ? say(P.bot_battle_change_bot_space)
    : cfg.range ? say(P.range_help) : say(P.click_the_view_to_aim));
  if (kind !== "replay") S.autosave = setInterval(() => persist(false), 5000);
}
function enterPlay(help) {
  S.phase = "playing";
  S.startedAt = Date.now();
  titleCanvas.hidden = true;
  showMusicState();
  document.body.classList.remove("panel");
  softAt = performance.now(); fitCanvas(); touchScreen(true);      // r249
  music.play("gameplay");                  // native: music.gameplay() for every match and replay
  statusLine.textContent = S.helpText = help;
}

// r242: a match on the map from the editor
// r244: a replay keeps the map from a file worn while it was made
function keepMap(record) {
  if (S.custom) record.map = S.custom.file;
  if (customMatch(S.cfg)) record.mapName = S.custom.name;
}
const customMatch = (cfg) => !!(S.custom && cfg && cfg.map === S.custom.base);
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
  keepMap(record);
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
    touchScreen(false); fitCanvas();      // r249
    title.returned(); titleCanvas.hidden = false;
    if (notice) title.notice = notice;
    statusLine.textContent = notice || say(P.match_saved_as_a_replay);
    titleMusic();                          // back from the match: the title music starts by itself
  }
}

async function startReplay(id) {
  if (S.phase === "playing") await quitMatch(true);
  const r = await loadReplay(id);
  if (!r) throw new Error("replay not found");
  wearMap(r.map ? mapFrom(r.map) : null);      // r244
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
    const wire = wireSnapshot(frameBytes, smoke, m.smokeCount, m.bots, seat, undefined, m.rules);
    if (!wire) { hostPeerEnd(id, say(P.had_no_valid_snapshot)); continue; }
    const sections = canonical(wire);
    const payload = delta(sections, peer.sent);
    if (payload.length >= MAX_MESSAGE) { hostPeerEnd(id, say(P.snapshot_too_large)); continue; }
    peer.link.send(wireFrame(FRAME_SNAPSHOT, payload));
    peer.sent = sections; ++peer.seq;
    peer.log.push([peer.seq, m.tick, fnv32(pack(sections))]);
    if (peer.log.length > 4000) peer.log.shift();
  }
  hostSendWatchers(m, frameBytes, smoke);
  hostBeat(performance.now());               // r248
}
// r232: the watchers (watch links) get the same snapshot the players get, coded as for the host's
// own seat (or the first seat in the match), each against the last one that watcher was sent. The
// worker is told nothing of them; a watcher silent for 8 s is dropped here, by the page.
function hostSendWatchers(m, frameBytes, smoke) {
  const watchers = S.lan.watchers;
  if (!watchers.size) return;
  const r = watchers.send(performance.now(), () => {
    const f = new DataView(frameBytes.buffer, frameBytes.byteOffset, frameBytes.byteLength);
    let seat = m.local;
    if (!f.getUint32(64 + 104 * seat, true)) { seat = 0; while (seat < PLAYERS && !f.getUint32(64 + 104 * seat, true)) ++seat; }
    const wire = seat < PLAYERS ? wireSnapshot(frameBytes, smoke, m.smokeCount, m.bots, seat, undefined, m.rules) : null;
    return wire ? canonical(wire) : null;
  }, (sections, sent) => {
    const payload = delta(sections, sent);
    return payload.length >= MAX_MESSAGE ? null : wireFrame(FRAME_SNAPSHOT, payload);
  });
  for (const w of r.silent) { w.why = say(P.watcher_timed_out); w.link.end(); }
  for (const w of r.failed) { w.why = say(P.watcher_failed); w.link.end(); }
}
// r232: a watch invite's link opened: held among the watchers, or refused when 6 are watching.
function hostWatcherOpen(id, link, who) {
  if (!S.lan.watchers.full) sendMap(link);
  const w = S.lan.watchers.add(id, link, performance.now());
  if (!w) {
    link.send(wireFrame(FRAME_NOTICE, new TextEncoder().encode(`{"protocol": "cgpn-ffa-13", "error": "${say(P.watch_full)}"}`)));
    setTimeout(() => link.end(), 300);
    hostWatcherSay(say(P.watch_full));
    return;
  }
  w.name = say(P.watcher) + w.number + (who ? " " + (who.friend || who.name) : "");
  w.who = who;                               // r246: so that a removed watcher's key stays out
  hostWatcherSay(w.name + say(P.watcher_connected));
}
// The invite screen, when it is open: the list again, a new invite for the next person, then the line.
function hostWatcherSay(text) {
  if (lanScreens.mode !== "host") return;
  lanScreens.refresh();
  lanScreens.reinvite().then(() => { if (lanScreens.mode === "host") lanScreens.status(text); });
}
// r244: a map from a file is worn: the player or watcher is sent it before the first snapshot
function sendMap(link) {
  if (S.custom) for (const piece of mapPieces(S.custom.file)) link.send(wireFrame(FRAME_MAP, piece));
}
// --- r247: quick messages and pings (the Mosaic module chads-talk) -----------------------------
const calls = new Calls();
const teamsNow = () => !!S.current && new DataView(S.current).getUint32(52, true) === 1;
// Messages go between people: on a host with a link, or to a host that knows them (r248: or to the
// bots of one's own team, also with nobody linked); not while watching
// by a watch link, in a replay, under the menu, or once the round is won (the digits are votes then).
function mayCall() {
  if (S.phase !== "playing" || S.paused || !S.current || S.mode === "replay" || watcherPage() || S.vote) return false;
  if (new DataView(S.current).getInt32(16, true) >= 0) return false;
  return S.mode === "client" ? !!S.client && S.client.greet.welcomed && !S.client.lost : talk.mayCall(teamsNow(), S.ownSlot, !!S.lan && S.lan.peers.size > 0, S.watching ? 0 : new DataView(S.current).getUint32(10224, true));
}
function callKey(code, first) {
  const vk = CODE_VK[code];
  if (vk === undefined || boundKey(code) !== vk) return false;      // a key bound to an action stays that action
  return calls.key(vk, first, mayCall(), teamsNow(), performance.now(), sendCall);
}
// Where the view looks: along the camera's own ray to the world (world-motion's geometry), at most 300 m.
function lookedAt() {
  const s = S.sight;
  if (!s) return null;
  const { way } = talk.look(s.eye, s.yaw, s.pitch, 0);
  const far = prediction.ray(s.eye, way, 300);
  return talk.look(s.eye, s.yaw, s.pitch, far < 0 ? 300 : Math.max(0, far - 0.05)).place;
}
function standing() {
  const p = 64 + 128 * S.ownSlot, w = new DataView(S.current);
  if (!w.getUint32(p, true) || S.watching) return null;
  return [48, 88, 56].map((k) => Math.round(100 * w.getFloat64(p + k, true)));
}
function sendCall(word) {
  const now = performance.now(), place = word < 2 ? lookedAt() : word < 4 ? standing() : null;
  if (S.mode === "client") { if (S.client) S.client.greet.say(word, place, now); return; }
  hostCall(null, word, place, now);
}
function heard(m) {
  calls.receive(m, performance.now());
  if (sound.cues && sound.ctx) sound.run(sound.cues.play(11));
}
// The host carries a message: may this player send one now, who hears it, and to each of them.
function hostCall(peer, word, place, now) {
  const lan = S.lan, wire = lan ? lan.wire : S.current;
  if (!wire) return;
  const w = new DataView(wire), hand = peer ? peer.hand : calls.hand, seat = peer ? peer.seat : S.ownSlot;
  if (seat < 0 || w.getInt32(16, true) >= 0 || !talk.pace(hand, now)) return;
  const teams = w.getUint32(52, true) === 1, out = talk.hears(teams, peopleSeats(), { seat, word, place });
  if (!out) return;
  tellSeats(out.seats, out.message);
  if (teams && word < 6) worker.postMessage({ type: "order", seat, word, place: out.message.place });      // r248: the bots hear it too
}
function peopleSeats() {
  let people = 1 << S.ownSlot;
  if (S.lan) for (const p of S.lan.peers.values()) if (p.seat >= 0 && !p.away) people |= 1 << p.seat;
  return people >>> 0;
}
function tellSeats(seats, message) {
  if ((seats >>> S.ownSlot) & 1) heard(message);
  if (!S.lan) return;
  const bytes = talk.pack(message);
  for (const p of S.lan.peers.values())
    if (p.greeted && !p.away && p.seat >= 0 && p.seat !== S.ownSlot && (seats >>> p.seat) & 1) p.link.send(wireFrame(FRAME_TALK, bytes));
}
// r248: the nearest bot that took a message up says so, to its own team
function hostAnswer(seat) {
  const out = teamsNow() && talk.hears(true, peopleSeats(), { seat, word: 4, place: null });
  if (out) tellSeats(out.seats, { seat, word: talk.ON_MY_WAY, place: null });
}
// r248: a player dropped out, or is back: everyone is told
function hostNotice(seat, word) {
  if (S.lan && S.phase === "playing" && S.current) tellSeats(0xFFFFF, { seat, word, place: null });
}
// r248: once a second each player is sent a beat and what is known of everyone's connection
const BEAT_MS = 1000;
function linkRows() {
  return [...S.lan.peers.values()].filter((p) => p.seat >= 0 && p.greeted && !p.away).map((p) => ({ seat: p.seat, delay: p.delay, late: p.late })).sort((a, b) => a.seat - b.seat);
}
function hostBeat(now) {
  if (now - S.lan.beatAt < BEAT_MS) return;
  S.lan.beatAt = now; ++S.lan.beat;
  const bytes = wireFrame(FRAME_TALK, talk.packBeat(S.lan.beat, linkRows().filter((r) => r.delay >= 0).slice(0, PLAYERS)));
  for (const p of S.lan.peers.values()) {
    if (!p.greeted || p.away || p.seat < 0) continue;
    p.beats.set(S.lan.beat, now); p.beats.delete(S.lan.beat - 30);
    p.link.send(bytes);
  }
}
function hostPeerSeat(id, seat) {
  const peer = S.lan && S.lan.peers.get(id);
  if (!peer || peer.away) return;
  peer.seat = seat; peer.state = say(P.seat, seat + 1);
  if (lanScreens.mode === "host") lanScreens.refresh();
}
// --- r247: coming back after a drop --------------------------------------------------------------
// Each player holds a ticket the host gave them. When one drops, the host keeps the ticket with
// the seat, the round and the numbers they left with (ten minutes); who shows it gets them back.
const KEPT_MS = 600000, AWAY_MS = 30000;
const keyOf = (peer) => (peer.who ? peer.who.key : null);
function keepPlayer(peer) {
  const f = S.lan.frame, s = peer.seat;
  if (!f || s < 0 || peer.gone) return;
  peer.gone = true;
  const v = new DataView(f.buffer, f.byteOffset, f.byteLength), tally = S.lan.wire ? seriesOf(new DataView(S.lan.wire)) : 0n;
  if (!v.getUint32(64 + 104 * s, true)) return;
  hostNotice(s, talk.DROPPED);               // r248
  S.lan.kept.unshift({ ticket: peer.ticket, key: keyOf(peer), at: performance.now(), seat: s, round: v.getUint32(4, true),
    numbers: [v.getInt32(64 + 104 * s + 24, true), v.getInt32(64 + 104 * s + 28, true), v.getUint32(4448 + 4 * s, true), v.getUint32(4528 + 4 * s, true), v.getUint32(4608 + 4 * s, true)],
    rounds: tally && !teamsNow() ? Number((tally >> BigInt(3 * s)) & 7n) : 8 });
  if (S.lan.kept.length > 20) S.lan.kept.pop();
}
// A series that is won takes its rounds with it.
function hostKeep(wire) {
  if (!S.lan.kept.length) return;
  const now = performance.now();
  S.lan.kept = S.lan.kept.filter((k) => now - k.at < KEPT_MS);
  if ((seriesOf(new DataView(wire)) >> 62n) & 1n) for (const k of S.lan.kept) k.rounds = 8;
}
const keptSeats = () => S.lan.kept.reduce((mask, k) => mask | 1 << k.seat, 0) >>> 0;
function giveBack(id, peer, at) {
  const k = S.lan.kept.splice(at, 1)[0];
  peer.ticket = k.ticket;
  worker.postMessage({ type: "peer-back", id, old: { seat: k.seat, round: k.round, numbers: k.numbers, rounds: k.rounds, away: Math.floor(performance.now() - k.at) } });
  if (lanScreens.mode === "host") lanScreens.status(say(P.came_back, peer.name));
}
// What a player's line carries besides the controls: a greeting (answered with this match's name
// and the player's ticket), the ticket of a player who dropped, a message.
function hostHears(id, peer, line) {
  const now = performance.now();
  peer.spoke = now;
  if (peer.away) {                           // the same link speaks again: joined again, as they were
    peer.away = 0; peer.gone = false; peer.seat = -1;
    worker.postMessage({ type: "peer-join", id, known: true, keep: keptSeats() });
    const at = S.lan.kept.findIndex((k) => k.ticket === peer.ticket);
    if (at >= 0) giveBack(id, peer, at);
    if (lanScreens.mode === "host") lanScreens.refresh();
  }
  const more = talk.moreOf(line);
  if (!more) return;
  let answer = !peer.greeted;
  peer.greeted = true;
  if (more.ticket && talk.hexOf(more.ticket) !== talk.hexOf(peer.ticket) && peer.shown !== talk.hexOf(more.ticket)) {
    peer.shown = talk.hexOf(more.ticket); answer = true;
    // their old link may not have been missed yet: a silent one ends now, and they are kept from it
    for (const [other, p] of S.lan.peers) if (other !== id && talk.hexOf(p.ticket) === peer.shown && keyOf(p) === keyOf(peer) && talk.linkLost(now - p.spoke)) p.link.end();
    const at = talk.ticketOf(more.ticket, S.lan.kept.map((k) => k.ticket));
    if (at >= 0 && S.lan.kept[at].key === keyOf(peer)) giveBack(id, peer, at);
  }
  if (more.beat && peer.beats.has(more.beat[0])) {      // r248
    peer.delay = talk.delayOf(now, peer.beats.get(more.beat[0]), more.beat[1], peer.delay); peer.late = more.beat[2];
    peer.beats.delete(more.beat[0]);
  }
  if (answer) peer.link.send(wireFrame(FRAME_TALK, talk.welcome(S.lan.tag, peer.ticket)));
  if (more.word < talk.WORDS && more.press > peer.press) { peer.press = more.press; hostCall(peer, more.word, more.place, now); }
}
// Eight seconds of silence: the match goes on without them, but the link stays for thirty more.
function hostPeerQuiet(id) {
  const peer = S.lan && S.lan.peers.get(id);
  if (!peer) return;
  if (!peer.link.open) { hostPeerEnd(id, say(P.timed_out)); return; }
  keepPlayer(peer);
  const since = peer.away = performance.now();
  peer.state = say(P.seat_kept);
  setTimeout(() => { if (peer.away === since && S.lan && S.lan.peers.get(id) === peer) hostPeerEnd(id, say(P.timed_out)); }, AWAY_MS);
  if (lanScreens.mode === "host") { lanScreens.refresh(); lanScreens.status(say(P.left, peer.name, say(P.seat_kept))); }
}
function hostPeerRefuse(id, error) {           // native: a notice frame, then the link closes
  const peer = S.lan && S.lan.peers.get(id);
  if (!peer) return;
  peer.link.send(wireFrame(FRAME_NOTICE, new TextEncoder().encode(`{"protocol": "cgpn-ffa-13", "error": "${error}"}`)));
  setTimeout(() => peer.link.end(), 300);
  S.lan.peers.delete(id);
  if (lanScreens.mode === "host") { lanScreens.refresh(); lanScreens.status(say(P.a_player_was_refused, error)); }
}
function hostPeerEnd(id, why) {
  const peer = S.lan && S.lan.peers.get(id);
  if (!peer) return;
  peer.link.end();
  if (lanScreens.mode === "host") lanScreens.status(say(P.left, peer.name, why));
}
function hostCloseAll() {
  if (!S.lan) return;
  if (S.lan.invite) S.lan.invite.cancel();
  for (const peer of S.lan.peers.values()) { peer.link.onclose = null; peer.link.end(); }
  S.lan.peers.clear();
  S.lan.watchers.closeAll();                 // r232
}
function hostAttach(invite) {
  const id = invite.id, link = invite.link;
  let watcher = false;                       // r232: set once, when a watch invite's link opens
  link.onopen = () => {
    if (!S.lan || S.phase !== "playing") { link.end(); return; }
    invite.closeSignal();
    if (S.lan.invite === invite) S.lan.invite = null;
    // r245: before anything is sent, to a player or a watcher: may this connection come in
    const why = signed.checkOpened(S.lan, invite);
    if (why) { link.end(); if (lanScreens.mode === "host") lanScreens.reinvite().then(() => lanScreens.status(signed.whyText(why))); return; }
    // r232: a watcher is no peer: the worker (the match) hears of no join, line or drop of theirs.
    if (invite.watch) { watcher = true; hostWatcherOpen(id, link, invite.who || null); return; }
    const peer = { id, link, seat: -1, sent: null, seq: 0, held: 0, log: [], name: say(P.player, ++S.lan.names), state: "joining", lines: 0, who: invite.who || null,
      ticket: talk.newTicket(), greeted: false, shown: "", press: 0, hand: talk.freshHand(), away: 0, gone: false, spoke: 0,      // r247
      beats: new Map(), delay: -1, late: 0 };      // r248: the beats not yet answered, and what they told
    if (peer.who) peer.name += " " + (peer.who.friend || peer.who.name);
    sendMap(link);
    S.lan.peers.set(id, peer);
    worker.postMessage({ type: "peer-join", id, facts: invite.facts, keep: keptSeats() });
    if (lanScreens.mode === "host") { lanScreens.refresh(); lanScreens.status(say(P.connected, peer.name, link.kind === "same-device" ? say(P.same_device_link) : "")); lanScreens.reinvite(); }
  };
  let pending = "";
  link.onmessage = (data) => {
    if (typeof data !== "string") return;
    // r232: a watcher's lines are not read: only the time they came is kept (the 8 s silence rule).
    if (watcher) { if (S.lan) S.lan.watchers.heard(id, performance.now()); return; }
    pending += data;
    if (pending.length > MAX_MESSAGE * 2) { link.end(); return; }
    let at;
    while ((at = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, at); pending = pending.slice(at + 1);
      if (line.length > MAX_MESSAGE) { link.end(); return; }
      const peer = S.lan && S.lan.peers.get(id);
      if (peer) { ++peer.lines; hostHears(id, peer, line); }
      worker.postMessage({ type: "peer-line", id, line });
    }
  };
  link.onclose = () => {
    if (!S.lan) return;
    if (watcher) {                           // r232: gone from the watchers; the match is told nothing
      const w = S.lan.watchers.remove(id);
      if (w && lanScreens.mode === "host") { lanScreens.refresh(); lanScreens.status(w.name + (w.why || say(P.watcher_left))); }
      return;
    }
    const peer = S.lan.peers.get(id);
    if (!peer) {
      // r212: the answer was taken but no link opened (the browser gives up after about 15 s).
      if (link.failed && invite.state === "connecting" && S.lan.invite === invite && lanScreens.mode === "host") {
        lanScreens.reinvite().then(() => lanScreens.status(say(P.that_player_could_not_connect)));
      }
      return;
    }
    keepPlayer(peer);                        // r247
    S.lan.peers.delete(id);
    worker.postMessage({ type: "peer-drop", id });
    if (lanScreens.mode === "host") { lanScreens.refresh(); lanScreens.status(say(P.left_a_bot_plays_on, peer.name)); }
  };
}
function openInvite() {
  if (!S.lan || lanScreens.open) return;
  if (!S.paused) openMenu();
  lanScreens.host({
    newInvite: async () => {
      if (S.lan.invite) S.lan.invite.cancel();
      const invite = new Invite(), match = S.lan;
      S.lan.invite = invite;
      invite.check = (text) => signed.checkAnswer(match, invite, text, (who) => askHost(match, invite, who));      // r245
      hostAttach(invite);
      let code = await invite.make();
      if (match.signed) { invite.signed = await signed.signInvite(code); code = invite.signed.play.code; }
      invite.offerSameDevice((err, how) => { if (lanScreens.mode !== "host") return; if (err) lanScreens.status(String(err.message || err)); else lanScreens.status(how === "link" ? say(P.answer_link_received_connecting) : say(P.answer_received_from_a_tab)); });
      return code;
    },
    accept: async (code) => { if (!S.lan.invite) throw new Error(say(P.make_a_new_invite_first)); await S.lan.invite.accept(code); },
    players: () => (S.lan ? [...S.lan.peers.values()].map((p) => ({ name: p.name, state: p.state, who: p.who && (p.who.friend || p.who.name), remove: p.who ? () => { S.lan.removed.add(p.who.key); p.link.end(); } : null })) : []),
    // r245: anyone with the link, or signed players only; from now on, for this match
    signed: () => !!(S.lan && S.lan.signed),
    ownName: () => (ownKey ? ownKey.name + (ownKey.kept ? "" : say(P.signed_not_kept)) : ""),
    setSigned: async (on) => {
      if (on) ownKey = await signed.signer();
      if (!S.lan) return;
      S.lan.signed = on;
      worker.postMessage({ type: "admission", signed: on });
    },
    watchCode: (code) => { const i = S.lan && S.lan.invite; return i && i.signed && i.signed.play.code === code ? i.signed.watch.code : code; },
    // r232: "Copy watch link" makes the invite shown a watcher's; "Copy link" a player's again.
    // Only while it waits for its answer. Returns "" or why not.
    watch: (on) => {
      const invite = S.lan && S.lan.invite;
      const waiting = !!invite && invite.state === "waiting";
      if (!on) { if (waiting) invite.watch = false; return ""; }
      if (S.lan && S.lan.watchers.full) return say(P.watch_full);
      if (!waiting) return say(P.watch_not_ready);
      invite.watch = true;
      return "";
    },
    watchers: () => (S.lan ? S.lan.watchers.size : 0),
    // r246: each watcher, to be removed; a signed one's key is not let into this match again
    watching: () => (S.lan ? [...S.lan.watchers.values()].map((w) => ({ name: w.name, remove: () => { if (w.who) S.lan.removed.add(w.who.key); w.link.end(); } })) : []),
    known: friendsList,
    test: async () => connectionText(await testConnection()),
    done: () => {},
  });
}

// r245: a signed answer is good: the host sees whose it is and says yes or no. The match pauses as
// it does for the invite screen, so the pointer is free.
let ownKey = null;
// r246: "Players I know": the keys met before, with the names this player gives them
const friendsList = () => lanScreens.friends({ known: signed.known, name: signed.nameFriend, forget: signed.forget });
// The name box on the two questions: what to call this key, kept when the answer is yes.
const nameBox = (key) => ({ label: say(P.friend_call), value: signed.friendOf(key), keep: (text) => signed.nameFriend(key, text) });
async function askHost(match, invite, who) {
  if (S.lan !== match || match.invite !== invite || S.phase !== "playing") return false;
  if (!S.paused) openMenu();
  const yes = await lanScreens.ask(say(P.ask_host_heading), [[who.name, "who"], ...(who.friend ? [[say(P.friend_known, who.friend), "friend"]] : []), [who.watch ? say(P.ask_host_watch) : say(P.ask_host_play)], [who.seen], [say(P.signed_meaning), "note"]],
    say(P.let_them_in), say(P.refuse), nameBox(who.key));
  if (yes) who.friend = signed.friendOf(who.key);
  return yes && S.lan === match && match.invite === invite;
}
// The joining player's side: who signed the invite, before anything is connected. null: declined.
async function askGuest(code) {
  const invite = await signed.readInvite(code), by = await signed.signer();
  const minutes = Math.max(1, Math.round((invite.ends - Date.now() / 1000) / 60));
  const key = signed.hex(invite.key), friend = signed.friendOf(key);
  const yes = await lanScreens.ask(say(P.ask_guest_heading), [[invite.name, "who"], ...(friend ? [[say(P.friend_known, friend), "friend"]] : []), [invite.watch ? say(P.ask_guest_watch) : say(P.ask_guest_play)], [signed.seenText(invite.key)],
    [say(P.ask_guest_ends, minutes)], [say(P.ask_guest_yours, by.name + (by.kept ? "" : say(P.signed_not_kept)))], [say(P.signed_meaning), "note"]],
    say(P.accept_and_sign), say(P.decline), nameBox(key));
  if (!yes) return null;
  signed.remember(invite.key);
  return invite;
}

// --- a joining player (native Client: arena_client_open / tick / read) ------------------------
let joiner = null;
function openJoin(prefill = "") {
  if (lanScreens.open) return;
  lanScreens.join({
    known: friendsList,
    connect: async (code, status, watching = false) => {
      await booted;
      const plain = windowsAddress(code);
      // r233: Watch is for a Windows host's address (its bridge's /watch); a browser host is
      // watched through the watch link it sends, which Connect opens.
      if (watching && !plain && !isWatchLink(code)) throw new Error(say(P.watch_needs_windows_address));
      // r245: a signed invite is read and agreed to first; what it signed says play or watch
      let invite = null;
      if (signed.isSigned(code)) {
        status(say(P.signed_reading));
        invite = await askGuest(code);
        if (!invite) throw new Error(say(P.signed_declined));
        if (lanScreens.mode !== "join") return null;
      }
      if (joiner) joiner.cancel();
      const windows = plain && watching ? windowsWatchAddress(plain) : plain;
      if (windows) {                    // a Windows host through its r207 bridge
        const link = new WindowsLink(windows);
        joiner = { link, cancel: () => link.end() };
        clientAttach(link, status, watching, windows);
        link.onclose = () => clientDropped(S.pendingClient || S.client || { ended: true }, link,
          link.failed && !link.received ? say(P.no_windows_host_answered_at, windows) : say(P.the_connection_to_the_host));
        status(say(P.connecting_to_the_windows_host, windows));
        return null;
      }
      joiner = new Joiner();
      clientAttach(joiner.link, status, invite ? invite.watch : isWatchLink(code));     // r232: a watch link joins to watch
      if (!code) {
        joiner.sameDevice((what, err) => {
          if (what === "answered") status(say(P.answered_a_host_tab_of));
          else if (what === "fallback-asked") status(say(P.webrtc_did_not_connect_between));
          else if (what === "error") status(String(err && err.message || err));
        });
        return null;
      }
      const waiting = joiner;
      // r212: the first retry is 15 s without a reply from the host, then one every 8 s (Joiner.retry).
      waiting.onretry = (n) => {
        if (joiner !== waiting || S.client) return;
        status(n < 8 ? say(P.send_your_answer_back_to_2)
                     : say(P.still_waiting_for_the_host));
      };
      return invite ? signed.signAnswer(invite, await joiner.answer(invite.code)) : joiner.answer(code);
    },
    cancel: () => { if (joiner && !S.client) { joiner.cancel(); joiner = null; } },
  }, prefill);
}
// r209: this page was opened by a link. #join=<invite> opens Join Game with the invite and connects;
// #answer=<answer> hands the answer to the tab of this browser that hosts. The # part is never sent
// to the web server, and it is taken out of the address bar once read.
// r232: #watch=<invite> opens Join Game the same way, to watch: the box keeps the "#watch=" in
// front of the code, which is what makes the connection a watcher's (isWatchLink).
function openedByLink() {
  const m = /^#(join|answer|watch)=([A-Za-z0-9_-]+)$/.exec(location.hash);
  if (!m) return;
  history.replaceState(null, "", location.pathname + location.search);
  if (m[1] === "join") { booted.then(() => openJoin(m[2])); return; }
  if (m[1] === "watch") { booted.then(() => openJoin(`#watch=${m[2]}`)); return; }
  booted.then(async () => {
    lanScreens.notice(say(P.answer_link), say(P.handing_the_answer_to_your));
    const taken = await forwardAnswer(m[2]);
    if (lanScreens.mode === "notice") lanScreens.status(taken
      ? say(P.your_hosting_tab_took_the)
      : say(P.no_tab_of_this_browser));
  });
}
openedByLink();
window.addEventListener("hashchange", openedByLink);
// r232: watch: the link came from a watch link; the record carries it as c.watch (S.client.watch).
// r247: url: a Windows host's address: a lost connection to it is tried again (clientDropped).
function clientAttach(link, status, watch = false, url = "") {
  const c = { link, base: null, seq: 0, rx: new Uint8Array(0), firstAt: 0, lastAt: 0, frames: [], header: null, travelPress: 0,
              lastSent: 0, log: [], started: false, bytes: 0, ended: false, heartbeat: 0, watch: !!watch,
              url, greet: new Greeting(), heard: performance.now(), lost: null,
              links: [], linksAt: 0, late: { late: 0, share: 0 } };      // r248
  S.pendingClient = c;
  link.onopen = () => {
    status && status(say(P.connected_waiting_for_the_host, link.kind === "same-device" ? say(P.same_device_link) : ""));
    c.heartbeat = setInterval(() => { if (performance.now() - c.lastSent > 250) clientSend(null, performance.now(), c); }, 100);
    clientSend(null, performance.now(), c);
  };
  link.onmessage = (data) => clientReceive(c, data);
  link.onclose = () => clientDropped(c, link, say(P.the_connection_to_the_host));
}
// r247: a connection that ended without a word from the host. A Windows host's address is tried again
// (when and how long: chads-talk's command 11); another link needs a new invite, and the page
// says that the seat is kept.
function clientDropped(c, link, message) {
  if (c.ended || c.link !== link) return;
  if (c.url && S.client === c && S.phase === "playing") {
    if (!c.lost) c.lost = { tries: 0, refusals: 0, last: 0 };
    return;
  }
  clientLost(c, S.client === c && !c.watch && c.greet.welcomed ? say(P.host_kept) : message);
}
setInterval(() => {
  const c = S.client, now = performance.now();
  if (!c || c.ended || !c.url || S.phase !== "playing") return;
  if (!c.lost) { if (now - c.heard > 5000) c.link.end(); return; }      // as the Windows client: 5 s without a snapshot
  const act = talk.reconnect(now - c.heard, c.lost.tries, c.lost.refusals, now - c.lost.last);
  if (act === 2) { clientLost(c, c.lost.why || say(P.the_connection_to_the_host)); return; }
  if (act !== 1) return;
  ++c.lost.tries; c.lost.last = now;
  const old = c.link;
  let link;
  try { link = new WindowsLink(c.url); } catch { return; }
  c.link = link; c.base = null; c.rx = new Uint8Array(0); c.arrival = null; c.greet.again(); c.lastSent = 0;
  old.onclose = old.onmessage = old.onopen = null; old.end();
  link.onopen = () => clientSend(null, performance.now(), c);
  link.onmessage = (data) => { if (c.link === link) clientReceive(c, data); };
  link.onclose = () => clientDropped(c, link, say(P.the_connection_to_the_host));
}, 200);
// The banner while the host is silent, or "".
function hostSilence() {
  const c = S.mode === "client" ? S.client : null;
  if (!c || c.ended) return "";
  const quiet = performance.now() - c.heard;
  if (!c.lost && quiet < 1500) return "";
  return say(c.lost ? P.host_again : P.host_silent, Math.floor(quiet / 1000));
}
function clientReceive(c, data) {
  if (c.ended || typeof data === "string") return;
  const bytes = new Uint8Array(data);
  c.bytes += bytes.length;
  const joined = new Uint8Array(c.rx.length + bytes.length);
  joined.set(c.rx); joined.set(bytes, c.rx.length);
  const r = wireFrames(joined);
  if (!r) return clientLost(c, say(P.incompatible_arena_protocol));
  c.rx = r.rest.slice();
  for (const f of r.found) {
    if (f.kind === FRAME_NOTICE) {
      let error = say(P.the_host_refused_the_link);
      try { error = JSON.parse(new TextDecoder().decode(f.payload)).error || error; } catch { /* keep */ }
      if (c.lost) { ++c.lost.refusals; c.lost.why = error; c.link.end(); return; }      // r247: asked again, answered no
      return clientLost(c, error);
    }
    if (f.kind === FRAME_MAP) {              // r244: the host's own map, checked here before it is used
      try { const file = (c.arrival = c.arrival || new MapArrival()).take(f.payload, !!c.base); if (file) c.custom = mapFrom(file); }
      catch (e) { return clientLost(c, say(P.map_refused, e.message)); }
      continue;
    }
    if (f.kind === FRAME_TALK) {             // r247: a welcome, or a message
      const m = talk.read(f.payload);
      if (m.kind === 1 && !c.watch) c.greet.welcome(m.match, m.ticket);
      else if (m.kind === 2 && S.client === c && S.phase === "playing") heard(m);
      else if (m.kind === 3 && !c.watch) {   // r248: the host's beat
        const now = performance.now();
        if (c.linksAt) talk.lateness(c.late, 0, now - c.linksAt);
        c.links = m.rows; c.linksAt = now;
        c.greet.beaten(m.beat, now, c.late.share);
      }
      continue;
    }
    if (f.kind !== FRAME_SNAPSHOT || (c.arrival && c.arrival.part)) return clientLost(c, say(P.incompatible_arena_protocol));
    const sections = undelta(f.payload, c.base);
    const wire = sections && snapshotOf(sections);
    if (!wire) return clientLost(c, say(P.the_host_sent_a_malformed));
    c.base = sections; ++c.seq;
    const now = performance.now();
    if (c.linksAt) talk.lateness(c.late, now - c.heard, 0);      // r248
    c.heard = now; c.lost = null;            // r247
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
  wearMap(c.custom);                         // r244: the host's own map, or the shipped ones
  await startSound();
  resetMatch({ map: w.getUint32(0, true), mode: w.getUint32(52, true), joined: 1, kind: "joined" }, "client");
  S.lan = null;
  lanScreens.onclose = null; lanScreens.close();
  enterPlay(c.watch ? say(P.joined_to_watch) : say(P.joined_the_game_click_the));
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
  } else if (S.client === client && S.vote && S.vote.own !== voting.NONE) {      // r243: a vote
    ctl.travel_to = 16 + S.vote.own; ctl.travel_press = client.travelPress;
  } else if (!c) { ctl.travel_to = -1; ctl.travel_press = 0; }
  const line = controlPacket(controlBytes(ctl));
  if (!line) return;
  client.link.send(client.watch ? line : client.greet.line(line, now));      // r247: and what else there is to say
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
  keepMap(record);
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
// r229: which highlight plays, when the reel moves on, and where the replay goes are the Mosaic
// module chads-keys' (game/keys.js); the page sends the engine what it answers.
function playHighlight(which) {
  const h = S.replayScan.highlights[which];
  S.highlightPlaying = which;
  S.watchSeat = h.seat; S.watchStep = 0;
  S.replayPaused = false;
  replayControl({ seek: Math.round(keys.highlightStart(h.start, S.replayTicks / 30) * 30), paused: false });
}
function nextHighlight() {
  const list = (S.replayScan && S.replayScan.highlights) || [];
  const r = keys.next(S.highlightPlaying, list.map((h) => h.start), S.tick / 30);
  if (r.which < 0) { S.highlightNoticeUntil = performance.now() / 1000 + r.notice; return; }
  playHighlight(r.which);
}
setInterval(() => {      // the reel plays on through the rest: the next at each one's end
  if (S.phase !== "playing" || S.mode !== "replay" || S.highlightPlaying < 0) return;
  const list = S.replayScan.highlights;
  const r = keys.reel((S.replayPaused ? keys.PAUSED : 0) | (S.paused ? keys.MENU : 0), S.highlightPlaying, list.length,
                      S.tick / 30, list[S.highlightPlaying].end);
  if (r.act === 1) playHighlight(r.which); else if (r.act === 2) S.highlightPlaying = -1;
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
  // r243: a vote: 1 to 4, or up and down
  if (S.vote && !S.paused) {
    const digit = /^(?:Digit|Numpad)([1-4])$/.exec(code);
    if (digit) { if (first) voteFor(Number(digit[1]) - 1); return; }
    if (code === "ArrowUp" || code === "ArrowDown") {
      const own = S.vote.own === voting.NONE ? (code === "ArrowUp" ? 4 : -1) : S.vote.own;
      if (first) voteFor(Math.max(0, Math.min(3, own + (code === "ArrowUp" ? -1 : 1))));
      return;
    }
  }
  // r247: quick messages: X the list, Z sends, 1 to 7 choose
  if (callKey(code, first)) { e.preventDefault(); return; }
  // r235: the free-fly watch camera: F while watching (or in a replay) takes the camera off the
  // player; while it flies WASD move, Q E go down and up, Shift is fast, the arrows turn; F gives
  // the camera back to the player, V to the director. The step is the Mosaic module chads-director's.
  if ((S.watching || S.mode === "replay") && !killcam.active && !S.paused) {
    if (code === "KeyF") { if (first) flyToggle(!S.fly.on); e.preventDefault(); return; }
    if (S.fly.on && code === "KeyV" && first) { flyToggle(false); S.director = S.mode !== "replay"; S.directorCutAt = -100; return; }
    if (S.fly.on && FLY_KEYS.includes(code)) { S.fly.held.add(code); e.preventDefault(); return; }
  }
  // r229: what the key does (a replay's ← → player, Space pause, ↑ ↓ speed, R restart, H highlights,
  // , . 10 s, PgUp PgDn a minute; a match's Space, Tab, watch keys, mouse-mode keys and E) is the
  // Mosaic module chads-keys' answer (game/keys.js), the one the Windows game runs; the page
  // carries it out. In a replay nothing reaches the controls.
  const replay = S.mode === "replay";
  const k = keys.key(code, (S.paused ? keys.MENU : 0) | (replay ? keys.REPLAY : 0) | (killcam.active ? keys.KILLCAM : 0)
    | (S.watching ? keys.WATCHING : 0) | (killcam.statsOpen ? keys.STATS : 0) | (S.replayPaused ? keys.PAUSED : 0)
    | (first ? keys.FIRST : 0), S.speedStep, S.talkNear, S.talkOpen, S.mouseMode);
  if (k.route === 1) { menu.key(code, e.key, first); return; }
  if (k.act === keys.ACT.watch) { S.watchStep = k.watchStep; S.director = false; }
  else if (k.act === keys.ACT.director) { S.director = true; S.directorCutAt = -100; }
  else if (k.act === keys.ACT.mind) S.mindOn = !S.mindOn;      // r255
  else if (k.act === keys.ACT.pause) { S.replayPaused = k.paused; replayControl({ paused: S.replayPaused }); }
  else if (k.act === keys.ACT.speed) { S.speedStep = k.speedStep; S.speed = k.speed; replayControl({ speed: S.speed }); }
  else if (k.act === keys.ACT.restart) { S.replayPaused = k.paused; seekTo(0); replayControl({ paused: false }); }
  else if (k.act === keys.ACT.highlight) nextHighlight();
  else if (k.act === keys.ACT.jump) seekTo(keys.jump(S.tick, k.seek * 30, S.replayTicks));
  else if (k.act === keys.ACT.skip) killcam.skip = true;
  else if (k.act === keys.ACT.stats) killcam.statsOpen = k.statsOpen;
  else if (k.act === keys.ACT.take) S.takePending = !watcherPage();   // r232: a watcher takes no seat
  else if (k.act === keys.ACT.mouse) {
    S.mouseMode = k.mouseMode;
    if (S.mouseMode === 0) { control.face(); takeLock(); } else releaseLock();
  } else if (k.act === keys.ACT.talk) S.talkOpen = k.talkOpen;
  if (replay) {
    if (!first) return;
    if (code === "KeyC") S.cameraIndex = (S.cameraIndex + 1) % 5;   // the page's own camera key
    if (S.watchStep && S.current) {   // paused or not: move the camera now
      selectWatch(S.current);
      setSlot(S.current, S.watchSeat);
      if (S.prior) setSlot(S.prior, S.watchSeat);
    }
    return;
  }
  if (k.route === 0) return;
  if (code === "KeyC" && first) { S.cameraIndex = (S.cameraIndex + 1) % 5; return; }   // the page's own camera key
  // r237: through the player's key bindings (chads-binds) to the key the controls know
  const vk = boundKey(code);
  if (vk) control.keyEvent(vk, true);
});
window.addEventListener("keyup", (e) => {
  S.fly.held.delete(e.code);      // r235
  const vk = boundKey(e.code);
  if (vk && control) control.keyEvent(vk, false);
});
// r243: the gamepad (the Mosaic module chads-pad, game/pad.js), carried out as the keys and the
// mouse: a typed key goes through this page's own key handler, a control key past the bindings.
const pad = new Pad();
const PAD_CODES = { 9: "Tab", 13: "Enter", 16: "ShiftLeft", 27: "Escape", 32: "Space", 37: "ArrowLeft", 38: "ArrowUp", 39: "ArrowRight", 40: "ArrowDown",
  65: "KeyA", 68: "KeyD", 69: "KeyE", 70: "KeyF", 72: "KeyH", 81: "KeyQ", 82: "KeyR", 83: "KeyS", 86: "KeyV", 87: "KeyW", 88: "KeyX", 90: "KeyZ", 188: "Comma", 190: "Period" };
// r249: the fingers (game/touch.js): the pad's readings for pollPad; a slide's turn, a numbered
// choice and the timeline are carried out here.
let touchSeek = 0;
function pollTouch(where) {
  const shown = touch.used && S.phase === "playing" && !S.paused && !!S.current && !lanScreens.open;
  touch.show(shown);
  if (!shown) { touchSeek = 0; return null; }
  const picks = S.vote ? S.vote.choices.filter((m) => m !== voting.NONE).length : calls.list ? (teamsNow() ? 7 : 2 + 8 * 5) : 0;      // a free for all's list is 6 and 7
  const box = canvas.getBoundingClientRect();
  const r = touch.poll({ mode: where, picks, flags: (control.weapon === 4 ? TOUCH.sniper : 0) | (mayCall() ? TOUCH.talk : 0) | (killcam.active ? TOUCH.killcam : 0)
                                                   | (watcherPage() || S.elimOut ? TOUCH.noSeat : 0) }, room, { x: box.left, y: box.top, w: box.width });
  if (!r) return null;
  if (r.pick) typed(`Digit${r.pick}`);
  if (r.line) { if (r.line !== touchSeek && performance.now() - lastScrub > 120) { lastScrub = performance.now(); touchSeek = r.line; timelineAt(r.line); } }
  else touchSeek = 0;
  if (r.dx || r.dy) turn(where, r.dx, r.dy);
  return r.reading;
}
const typed = (code) => { for (const type of ["keydown", "keyup"]) window.dispatchEvent(new KeyboardEvent(type, { code, key: code, cancelable: true })); };
// The view turned by a pad's stick or a finger's slide, in mouse counts.
function turn(where, dx, dy) {
  const s = S.settings;
  if (where === PAD_MODE.flying) {
    S.fly.yaw = remainder(S.fly.yaw + dx * 0.0025 * s.mouse_x / 100 * (s.invert_x ? -1 : 1), TAU);
    S.fly.pitch = Math.max(-1.45, Math.min(1.45, S.fly.pitch - dy * 0.0025 * s.mouse_y / 100 * (s.invert_y ? -1 : 1)));
    return;
  }
  if (S.watching || S.mode === "replay" || !control) return;
  const scoped = S.rightAim && control.weapon === 4;
  const sense = (n) => (scoped ? Math.floor(n * s.scope_sensitivity / 100) : n);
  control.look(dx, dy, sense(s.mouse_x), sense(s.mouse_y), s.invert_x, s.invert_y, true, scoped ? S.scopeFov : 0);
}
function pollPad() {
  if (lanScreens.open || (S.phase !== "title" && !(S.phase === "playing" && S.current))) { touch.show(false); pad.forget(); return; }
  const flying = S.fly.on && (S.watching || S.mode === "replay") && !killcam.active;
  const where = S.phase === "title" ? PAD_MODE.title : S.paused || S.vote ? PAD_MODE.menu : flying ? PAD_MODE.flying : S.mode === "replay" ? PAD_MODE.replay
    : S.watching || killcam.active ? PAD_MODE.watching : PAD_MODE.playing;
  const r = pad.poll(where, control ? control.weapon : 0, pollTouch(where));
  if (!r) return;
  for (const e of r.events) {
    const talk = e.kind === PAD_KIND.use && (S.talkNear >= 0 || S.talkOpen >= 0);
    if (e.kind === PAD_KIND.typed || talk)
      window.dispatchEvent(new KeyboardEvent(e.down ? "keydown" : "keyup", { code: PAD_CODES[e.key], key: PAD_CODES[e.key], cancelable: true }));
    else if (e.kind === PAD_KIND.control || e.kind === PAD_KIND.use) { if (control && !(e.down && S.paused)) control.keyEvent(e.key, e.down); }
    else if (e.kind === PAD_KIND.left) { if (control) control.fire = e.down && !S.paused; }
    else if (e.kind === PAD_KIND.right) {
      S.rightAim = e.down && !S.paused;
      if (S.rightAim) control.face();
      if (control) control.alt = S.rightAim && control.weapon !== 4;
    }
  }
  if (r.dx || r.dy) turn(where, r.dx, r.dy);
}
// r237: a key as the controls see it after the bindings (0: nothing)
function boundKey(code) { const raw = CODE_VK[code]; return raw === undefined ? 0 : binds.translate(raw); }
// r235: the free camera's keys, starting it and its eye
const FLY_KEYS = ["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE", "Space", "ShiftLeft", "ShiftRight", "ControlLeft", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
function flyToggle(on) {
  const f = S.fly;
  f.held.clear();
  if (on && S.current) {      // it starts at the watched player's eye, looking where the camera looked
    const w = new DataView(S.current), p = 64 + 128 * w.getUint32(4, true);
    f.x = w.getFloat64(p + 48, true); f.y = w.getFloat64(p + 88, true) + 1.86; f.z = w.getFloat64(p + 56, true);
    f.yaw = S.watchCam.ready ? S.watchCam.yaw : w.getFloat64(p + 64, true);
    f.pitch = Math.max(-1.45, Math.min(1.45, S.watchCam.ready ? S.watchCam.pitch : 0));
  }
  f.on = on && !!S.current;
}
function flyEye(rendered, slot) {
  const v = new DataView(rendered);
  let seat = slot;
  for (let k = 0; k < 20; ++k) if (!v.getUint32(64 + 128 * k, true)) { seat = k; break; }
  const p = 64 + 128 * seat;
  v.setUint32(4, seat, true);
  v.setUint32(p, 1, true); v.setInt32(p + 4, 100, true); v.setInt32(p + 28, -1, true);
  v.setFloat64(p + 48, S.fly.x, true); v.setFloat64(p + 88, S.fly.y - 1.86, true); v.setFloat64(p + 56, S.fly.z, true);
}
let timelineDrag = false, lastScrub = 0;
function timelineAt(x) { seekTo(keys.timelineTime(x, S.replayTicks)); }   // r229: the module chads-keys' rule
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
  if (e.button === 0) {
    // r229: what the left button does first (nothing under the menu, a replay's timeline and
    // nothing else, a kill cam's skip) is the Mosaic module chads-keys' answer (game/keys.js).
    const p = keys.press((S.paused ? keys.MENU : 0) | (S.mode === "replay" ? keys.REPLAY : 0) | (killcam.active ? keys.KILLCAM : 0),
                         x, y, S.replayTicks);
    if (p.what === keys.PRESS.timeline) { timelineDrag = true; seekTo(p.time); }
    else if (p.what === keys.PRESS.skip) killcam.skip = true;
    if (p.what !== keys.PRESS.host) return;
  } else if (S.paused || S.mode === "replay") return;   // the other buttons do nothing there
  if (e.button === 0) {
    if (S.mouseMode === 0 && !S.locked && !S.watching) { takeLock(); return; }   // the first click captures
    if (S.mouseMode === 2 && y < 40) return;          // the native header drags the window
    S.leftDown = true; S.dragDistance = 0; S.lastX = e.clientX; S.lastY = e.clientY;
    if (S.mouseMode === 0 || S.rightAim) control.fire = true;
  } else if (e.button === 2 && !(S.mouseMode === 2 && y < 40)) {
    S.rightAim = true; S.lastX = e.clientX; S.lastY = e.clientY;
    control.face();
    if (S.leftDown) control.fire = true;
    // r238: with the mouse locked the right button is alt fire (the sniper rifle's is its scope)
    if (S.mouseMode === 0 && S.locked && control.weapon !== 4) control.alt = true;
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
    control.alt = false;
  }
});
canvas.addEventListener("contextmenu", (e) => e.preventDefault());
document.addEventListener("pointerlockchange", () => {
  S.locked = document.pointerLockElement === canvas;
  if (!S.locked) {
    control && (control.fire = false);
    control && (control.alt = false);
    // The browser's Esc leaves the lock without a key event of its own: the menu opens as on Esc.
    if (!releasing && S.phase === "playing" && !S.paused && S.mouseMode === 0 && S.mode !== "replay") { lockLostAt = performance.now(); openMenu(); }
    releasing = false;
  }
});
document.addEventListener("fullscreenchange", () => { fitCanvas(); });
document.addEventListener("mousemove", (e) => {
  if (S.phase !== "playing" || S.paused) return;
  if (timelineDrag) { if (performance.now() - lastScrub > 120) { lastScrub = performance.now(); timelineAt(canvasPoint(e)[0]); } return; }
  if (S.fly.on && (S.watching || S.mode === "replay")) {      // r235: the free camera looks with the mouse
    const s = S.settings, k = 0.0025;
    if (S.locked || S.leftDown || S.rightAim) {
      const dx = S.locked ? e.movementX : e.clientX - S.lastX, dy = S.locked ? e.movementY : e.clientY - S.lastY;
      S.fly.yaw = remainder(S.fly.yaw + dx * k * s.mouse_x / 100 * (s.invert_x ? -1 : 1), TAU);
      S.fly.pitch = Math.max(-1.45, Math.min(1.45, S.fly.pitch - dy * k * s.mouse_y / 100 * (s.invert_y ? -1 : 1)));
    }
    S.lastX = e.clientX; S.lastY = e.clientY;
    return;
  }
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
  pad.forget(); touch.forget();
  if (!control) return;
  control.clear(); S.rightAim = S.leftDown = false;
  if (S.phase === "playing" && S.mode === "client") clientSend(null, performance.now());
  else if (S.phase === "playing" && S.mode !== "replay" && !S.watching)
    worker.postMessage({ type: "input", controls: controlBytes(control.frame(0, false, false, false)).buffer });
}
window.addEventListener("blur", neutral);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) neutral();
  else if (S.phase === "playing" && touch.used) touchScreen(true);      // r249: hidden, a page loses its hold on the screen's light
});
window.addEventListener("pagehide", () => { if (S.phase === "playing") persist(false); });
window.addEventListener("resize", fitCanvas);
if (window.visualViewport) visualViewport.addEventListener("resize", fitCanvas);      // r249: a phone's bars come and go
fitCanvas();
schedule();

// For the browser-pane checks: synthetic play without real devices.
window.__play = {
  key(code, down) { const vk = boundKey(code); if (vk) control.keyEvent(vk, down); },
  look(dx, dy) { control.look(dx, dy, S.settings.mouse_x, S.settings.mouse_y, S.settings.invert_x, S.settings.invert_y, true, 0); },
  fire(down) { control.fire = down; },
  alt(down) { control.alt = down; },   // r238
  lockForTest(on) { S.locked = on; },
  vote: (k) => { if (k !== undefined) voteFor(k); return S.vote && { ...S.vote, peers: [...S.vote.peers], counts: voteCount(S.vote).counts }; },      // r243
  // r243: a pad's numbers without a pad ({buttons, lx, ly, rx, ry, lt, rt}), or null; what the pad did
  pad(r) { pad.test = r ? { ...PAD_REST, ...r } : null; return { polls: pad.polls, refused: pad.refused, state: pad.state.slice() }; },
  take() { S.takePending = true; },
  call: (word) => sendCall(word),            // r247
  links: () => (S.lan ? linkRows() : S.client ? S.client.links : []),      // r248
  calls: () => ({ said: calls.said.slice(), marks: calls.marks.slice(), list: calls.list, may: mayCall() }),
  lan: () => S.lan && { kept: S.lan.kept.map(({ ticket, key, ...k }) => k), peers: [...S.lan.peers.values()].map((p) => ({ seat: p.seat, away: p.away, state: p.state, greeted: p.greeted })) },
  greeting: () => S.client && { welcomed: S.client.greet.welcomed, lost: S.client.lost, link: S.client.link },
  watch(step) {
    S.watchStep = step;
    if (S.current && S.watching) { selectWatch(S.current); setSlot(S.current, S.watchSeat); if (S.prior) setSlot(S.prior, S.watchSeat); }
  },
  quit: () => quitMatch(),
  graphics(k) { if (k !== undefined) renderer.look = S.settings.graphics = k; return renderer.look; },      // r251
  draw: () => drawFrame(performance.now()),
  start: (o = {}) => play({ kind: o.kind || (o.mode === "arena" ? "battle" : o.mode === "practice" ? "practice" : "battle"),
                            map: Number(o.map ?? params.get("map") ?? 0), teams: o.teams ?? true, ctf: !!o.ctf, low: !!o.low, enemies: true,
                            skill: o.skill ?? 0, bots: o.bots ?? 19, watch: o.watch ?? (o.mode !== "arena" && o.mode !== "practice"), ...o.rules }),      // r243: rules, any more of play()'s
  replay: (id) => play({ kind: "replay", id }),
  custom: () => S.custom,      // r242: the map from the editor (its base, name and world mesh), or null
  list: () => listReplays(),
  seek: (t) => seekTo(t),
  debug: () => { const w = waitFor("debug"); worker.postMessage({ type: "debug" }); return w; },
  speed: (s) => { S.speedStep = Math.max(-1, SPEEDS.indexOf(s) - 1); S.speed = s; replayControl({ speed: s }); },
  menu: (open) => (open ? openMenu() : closeMenu()),
  killcam: () => killcam,
  highlight: () => nextHighlight(),
  // r236: the sound's state (sounds started, the worklet's last stats, its output channels)
  sound: () => ({ started: sound.started, stats: sound.stats || null, channels: sound.node ? sound.node.channelCount : 0,
                  outputChannels: sound.node ? sound.node.outputChannelCount?.[0] ?? null : null, context: sound.ctx ? sound.ctx.state : null }),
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
  // r232: the host's watchers, and whether this page is one.
  watchers: () => (S.lan ? [...S.lan.watchers.values()].map((w) => ({ id: w.id, name: w.name, seq: w.seq, held: w.held, lines: w.lines, kind: w.link.kind })) : null),
  watching: () => watcherPage(),
};

if (params.get("autostart")) booted.then(() => window.__play.start({ mode: params.get("autostart") }));
// r242: the editor's Play: a Bot Battle on the edited map, the player among eleven bots
else if (params.get("custom")) booted.then(() => (S.custom ? play({ kind: "battle", map: S.custom.base, teams: false, bots: 11, skill: 0, watch: false })
  : (statusLine.textContent = "The map from the editor could not be read; the game's own maps are here.")));
