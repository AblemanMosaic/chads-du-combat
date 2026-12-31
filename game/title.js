// The title window (chads-title-window.cpp) on a 2D canvas: the reel, the heading, the six rows,
// the modal panels (Arena, Multiplayer, Bot Battle, Replay, Profile, Settings, Video, Controls, Audio), their
// keys, clicks, hints and notices, rule for rule. What a page cannot do stays visible and says so:
// the Expedition (the campaign) is marked "Windows only". Multiplayer's Host Game and Join Game,
// Bot Battle, Local practice and Replay run here; LAN games link browser to browser (game/lan.js).
// Quit shows a closing screen (a page cannot close its window).
import { DT, font, drawText, fillRect, veil } from "./gdi.js";
import * as video from "./settings.js";
import { say, P, replayWords, loadingWords } from "./uitext.js";
import { MosaicInstance } from "../engine/mosaic.js";
import { instantiate } from "../engine/chads-title.bindings.js";
import { shipped } from "./shipped.js";
import * as profile from "./profile.js";

const W = 1200, H = 675;
const TITLE_X = 69, TITLE_Y = 357, TITLE_ROW = 42;
export const BATTLE_MAPS = [0, 1, 3, 4, 2, 7, 8, 9];
export const BATTLE_BOT_COUNTS = [3, 7, 11, 15, 19];
export const BATTLE_SKILL_CODES = [1, 0, 2];
// r232: the mode both the Bot Battle and Multiplayer rows choose (the module's state word 25): 0
// Free for all, 1 Red vs Blue, 2 Capture the Flag, and 3, 4, 5 the same three in low gravity.
// Capture the Flag is played on flag maps only: Bot Battle map indexes 0, 5, 6, 7 (the depot, High
// Rise, Twin Keeps, The Crucible) and the host's map choices 0, 3, 4, 5, 6. The module never
// leaves it chosen elsewhere; if it came in so, the match is Red vs Blue. teamsMap: the host's
// choice 3, the depot in red and blue teams, where Free for all plays as Red vs Blue.
export const battleFlags = (mapIndex) => mapIndex === 0 || mapIndex >= 5;
export const hostFlags = (choice) => choice !== 1 && choice !== 2;
// r234: 6 King of the Hill and 7 it in low gravity; above the mode (word / 8) the match's
// options: score (0 standard, 1 short, 2 long) + 3 * time (0 none, 1..3 five, ten, fifteen
// minutes) + 12 * weapons (0 all, 1 rockets, 2 laser, 3 sniper rifles).
// r235: + 48 * pickups (0 on, 1 off) in the options, and Domination as mode 8 (9 in low gravity),
// written from 768 up: 768 + (mode - 8) + 8 * options.
// r237: Elimination is mode 10 (11 in low gravity), written so too.
// r250: the Weapon Ladder is mode 12 (13 in low gravity), written so too: free for all always.
// r240: above all that, 1536 * the mutator (0 none, 1 Instakill, 2 Vampire, 3 Big Heads, 4 Weapon
// of the Round).
export function modeRules(word, flags, teamsMap = false) {
  const mode = word % 8 + 8 * Math.floor((word % 1536) / 768), o = Math.floor(word / 8) % 96;
  if (mode >= 12) return { ...modeRules(word - (word % 8) - 768 * (Math.floor(word / 768) % 2) + (mode === 13 ? 3 : 0), false), ladder: true };
  const kind = mode >= 10 ? 5 : mode >= 8 ? 4 : mode >= 6 ? 3 : mode % 3;
  return { teams: teamsMap || kind !== 0, ctf: kind === 2 && flags, hill: kind === 3, dom: kind === 4, elim: kind === 5,
           low: mode >= 10 ? mode === 11 : mode >= 8 ? mode === 9 : mode >= 6 ? mode === 7 : mode >= 3,
           score: o % 3, time: Math.floor(o / 3) % 4, weapons: Math.floor(o / 12) % 4, picks: o < 48,
           mutator: Math.floor(word / 1536) % 5, series: Math.floor(word / 7680) % 3 };      // r246: 7680 * the series
}
const HEADING = font(92, 700), SUBHEADING = font(34, 700), UI = font(24, 600), TAG = font(16, 600);

// chads_replays::describe's label for a saved web replay.
export function replayLabel(r) {
  const d = new Date(r.date), map = r.cfg.map;
  // chads_replays: a host records "multiplayer" or "bot-battle", a joining player "joined".
  const words = replayWords(d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), r.cfg.joined ? 0 : r.cfg.practice ? 1 : 2,
                     Number.isInteger(map) && map >= 0 && map < 10 ? map : 10, Math.floor(r.ticks / 30));
  return r.map && r.mapName ? words.replace(mapName(map), () => r.mapName) : words;      // r244: a map from a file by its own name
}

// The reel: the native title-reel.pak's 792 frames (720 x 405, 24 fps), re-encoded for the web
// (tools/make_reel.py), decoded a few frames ahead of the clock.
export class Reel {
  constructor() { this.ready = false; this.frames = 0; this.cache = new Map(); this.pending = new Set(); this.shown = null; this.decoded = 0; this.seen = 0; }
  async load(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    const buffer = await r.arrayBuffer();
    const v = new DataView(buffer);
    if (new TextDecoder().decode(new Uint8Array(buffer, 0, 8)) !== "CGREEL01") throw new Error("not a reel pack");
    this.frames = v.getUint32(8, true); this.width = v.getUint32(12, true); this.height = v.getUint32(16, true);
    this.fps = v.getUint32(20, true);
    const specLength = v.getUint32(24, true);
    this.offsets = new Uint32Array(this.frames + 1);
    for (let i = 0; i <= this.frames; ++i) this.offsets[i] = v.getUint32(28 + 4 * i, true);
    this.spec = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 28 + 4 * (this.frames + 1), specLength)));
    this.buffer = buffer;
    this.ready = true;
  }
  request(index) {
    if (!this.ready || this.cache.has(index) || this.pending.has(index)) return;
    this.pending.add(index);
    const blob = new Blob([new Uint8Array(this.buffer, this.offsets[index], this.offsets[index + 1] - this.offsets[index])], { type: "image/jpeg" });
    createImageBitmap(blob).then((bitmap) => {
      this.pending.delete(index);
      this.cache.set(index, bitmap);
      ++this.decoded;
    }, () => this.pending.delete(index));
  }
  // The frame for `index` (the newest decoded at or before it), decoding the next ones meanwhile.
  frame(index) {
    if (!this.ready) return null;
    for (let k = 0; k < 6; ++k) this.request((index + k) % this.frames);
    for (const [k, bitmap] of this.cache) {
      const ahead = (k - index + this.frames) % this.frames;
      if (ahead > 8 && bitmap !== this.shown) { bitmap.close(); this.cache.delete(k); }
    }
    const exact = this.cache.get(index);
    if (exact) { this.shown = exact; this.seen |= 1 << Math.floor(index / 132); }
    return this.shown;
  }
}

// r222: the title's menus are the Mosaic PLATFORM module chads-title (platform/chads-title.hlir,
// from build/gen_title.py): the rows and panels, what a key or a click does, how each setting
// steps, their words and their drawing. The Title below keeps the state between runs, turns a key
// event into the module's numbers and carries out its platform calls: label, fill and frame
// (drawing on the title canvas with gdi.js), setting (a setting takes a value) and ask (play,
// join, test the connection, list the replays, quit, save, apply). The reel, the loading box and
// the closing screen stay here. The JavaScript it replaces is tools/reference/title_r219.js.
const KEYS = { Enter: 1, NumpadEnter: 8, Escape: 2, Backspace: 3, ArrowUp: 5, KeyW: 5, ArrowDown: 6, KeyS: 6, Space: 7, ArrowLeft: 9, ArrowRight: 10 };
const SETTINGS = ["fps", "fullscreen", "mouse_x", "mouse_y", "invert_x", "invert_y", "camera", "scope_fov", "scope_sensitivity",
                  "master_volume", "music_volume", "effects_volume"];
const TRUTHS = new Set(["fullscreen", "invert_x", "invert_y"]);
const CHANGES = [null, "controls", "fps", "fullscreen", "camera", "scope", "audio"];
const FONTS = [[HEADING, 92], [SUBHEADING, 34], [UI, 24], [TAG, 16]];
const SIZE = 2832, MENU = 222 * 8, LABELS = 2032, LABEL_ROOM = 160, NOTE_AT = 752, NOTE_ROOM = 512;
const PROFILE = 10, PROFILE_LINES = 6, LINE_ROOM = 128;   // r232: the Profile panel's lines lie where the replay labels do
const files = await shipped("chads-title");
const fromUtf8 = new TextDecoder(), utf8 = new TextEncoder(), line = new Uint8Array(2560);
const cut = (text, room) => { let t = utf8.encode(text); if (t.length > room) { let end = room; while (end > 0 && (t[end] & 0xC0) === 0x80) --end; t = t.subarray(0, end); } return t; };
let active = null;                                   // the title whose run is in progress
const platform = instantiate(files.module, {
  label: (corner, far, ink, kind, cells) => {        // cells: tx_buf, one byte in each 8-byte record
    const bytes = Math.floor(kind / 4), font = FONTS[kind % 4];
    for (let k = 0; k < bytes; ++k) line[k] = cells[8 * k];
    active.label(fromUtf8.decode(line.subarray(0, bytes)), [Math.floor(corner / 65536), corner % 65536, Math.floor(far / 65536), far % 65536],
                 ink % 16777216, Math.floor(ink / 16777216), font[0], font[1]);
  },
  fill: (x, y, right, low, paint) => {
    const opacity = Math.floor(paint / 16777216);
    if (opacity === 255) fillRect(active.ctx, [x, y, right, low], paint % 16777216); else veil(active.ctx, [x, y, right, low], paint % 16777216, opacity);
  },
  frame: (x, y, wide, high, colour) => { const c = active.ctx; c.strokeStyle = "#" + colour.toString(16).padStart(6, "0"); c.lineWidth = 2; c.strokeRect(x, y, wide, high); },
  setting: (which, value) => { const key = SETTINGS[which]; active.settings[key] = TRUTHS.has(key) ? value === 1 : value; },
  ask: (what, value) => {
    if (what === 9) return video.save(active.settings) ? 1 : 0;
    active.after.push([what, value]);                // the rest may start or close things: done when the run has returned
    return 0;
  },
}, { reads: "view" });
const body = new MosaicInstance(files.module, files.meta, platform.exports);
export const titleStats = { runs: 0, refused: 0 };

// r232: the Profile panel's lines, from the profile's 144 words (profile.js: the rules are the
// sealed module's; the words are the page's phrases). A map's name is the one a replay's label has.
const mapName = (map) => replayWords(0, 1, 0, 0, 0, Number.isInteger(map) && map >= 0 && map < 10 ? map : 10, 0).split("  \u00b7  ")[2];
function matchLine(h) {
  const kind = h.rules & 3;   // r234: 3 King of the Hill; r238: 8 Elimination
  const mode = say(h.rules & 8 ? P.mode_elimination : kind === 3 ? P.mode_king_of_the_hill : kind === 2 ? P.mode_capture_the_flag : kind === 1 ? P.mode_red_vs_blue : P.mode_free_for_all) + (h.rules & 4 ? say(P.mode_low_gravity) : "");
  return say(P.profile_match, say(h.ended === 1 ? P.profile_won : h.ended === 2 ? P.profile_left : P.profile_lost), mapName(h.map), mode)
    + say(P.profile_score, h.kills, h.deaths);
}
export function profileLines(words) {
  const v = profile.view(words), e = profile.earned(words);
  const lines = [say(P.profile_level, e.level, v.matches, v.wins),
                 say(P.profile_kills, v.kills, v.deaths, v.shots > 0 ? Math.floor(v.hits * 100 / v.shots) : 0),
                 say(P.profile_best, v.streak, Math.floor(v.longestCm / 100), v.captures),
                 say(P.profile_looks, e.open, profile.LOOKS, profile.medals(words).reduce((a, b) => a + b, 0))];   // r235: and the medals won
  if (!v.history.length) lines.push(say(P.profile_no_matches));
  // r240: with a weapons record, the last match and the four weapons with the most kills (their
  // accuracy: hits of shots, rounded down); without one, the last two matches as before
  const line = weaponsLine();
  for (const h of v.history.slice(0, line ? 1 : 2)) lines.push(matchLine(h));
  if (line) lines.push(line);
  return lines;
}
const WEAPON_NAMES = () => [P.profile_w0, P.profile_w1, P.profile_w2, P.profile_w3, P.profile_w4, P.profile_w5, P.profile_w6, P.profile_w7, P.profile_w8];
export function weaponsLine(record = null) {
  let r = record;
  try { if (!r) r = profile.loadWeapons(); } catch { return ""; }
  const n = (kind, k) => r[profile.weaponAt(kind, k)];
  const used = [0, 1, 2, 3, 4, 5, 6, 7, 8].filter((k) => n(0, k) > 0 || n(1, k) > 0)
    .sort((a, b) => n(0, b) - n(0, a) || n(1, b) - n(1, a) || a - b).slice(0, 4);
  if (!used.length) return "";
  const names = WEAPON_NAMES();
  return say(P.profile_weapons) + used.map((k) => say(P.profile_sep) + say(names[k])
    + (n(1, k) > 0 ? say(P.profile_weapon_numbers, n(0, k), Math.floor(n(2, k) * 100 / n(1, k))) : say(P.profile_weapon_kills, n(0, k)))).join("");
}
// The chosen look's place among the open looks (1 the first) and how many are open.
export function lookPlace(words) {
  const e = profile.earned(words);
  let place = 1;
  for (let k = 0; k < words[16]; ++k) if (e.mask >> k & 1) ++place;
  return [place, e.open];
}

export class Title {
  // hooks: play(outcome) -> Promise (the game starts; rejects with a reason), replays() -> Promise
  // of [{id, label}], settings(s, changed) applies settings at once, quit().
  constructor(canvas, reel, hooks) {
    this.canvas = canvas; this.ctx = canvas.getContext("2d"); this.reel = reel; this.hooks = hooks;
    this.settings = video.load();
    this.reset();
    this.started = performance.now();
    this.active = false; this.loading = false; this.closing = false; this.presented = 0;
    this.hostMap = 0; this.hostEnemies = true;
    // r232: battleMode is the mode of both Bot Battle and Multiplayer (see modeRules above).
    this.battleMapIndex = 0; this.battleBotsIndex = 4; this.battleSkillIndex = 1; this.battleMode = 0; this.battleWatch = false;
    // r233: the bots' personalities: 0 mixed, 1 plain, 2 aggressive, 3 careful, 4 hunters, 5 flyers
    this.battleStyles = 0;
    this.replays = []; this.after = []; this.testing = false;
    this.profile = null; this.profileLines = []; this.lookPlace = 0; this.looksOpen = 0;
  }
  // kind: the panel in front (0 the title's rows, 1 Arena, 2 Bot Battle, 3 Replay, 4 Multiplayer, 5 Settings, 6 Video, 7 Controls, 8 Audio,
  // 10 Profile).
  reset() { this.kind = 0; this.selected = 0; this.noticeCode = 0; this.noticeText = ""; this.editSensitivity = -1; this.editDigits = ""; }
  // A notice of the page's own (a reason a match did not start, a connection test's result).
  set notice(text) { if (text) { this.noticeCode = 255; this.noticeText = String(text); } else { this.noticeCode = 0; this.noticeText = ""; } }
  get notice() { return this.noticeCode === 255 ? this.noticeText : null; }
  battleCode() {
    return { map: BATTLE_MAPS[this.battleMapIndex], ...modeRules(this.battleMode, battleFlags(this.battleMapIndex)), watch: this.battleWatch,
             skill: BATTLE_SKILL_CODES[this.battleSkillIndex], bots: BATTLE_BOT_COUNTS[this.battleBotsIndex], styles: this.battleStyles };
  }
  // One run of the module: op 1 a key, 2 the left button down, 3 the right button up, 4 draw, 5 draw the notice.
  run(op, key = 0, again = 0, ch = 0, x = 0, y = 0) {
    const d = body.data, s = this.settings, word = (k, v) => d.setBigUint64(8 * k, BigInt(v), true);
    body.bytes.fill(0, 0, SIZE);
    word(3, this.replays.length); word(5, s.fps); word(6, s.fullscreen ? 1 : 0); word(7, s.mouse_x); word(8, s.mouse_y); word(9, s.invert_x ? 1 : 0); word(10, s.invert_y ? 1 : 0);
    word(11, s.camera + 1); word(12, s.scope_fov); word(13, s.scope_sensitivity); word(14, s.master_volume); word(15, s.music_volume); word(16, s.effects_volume);
    word(17, this.editSensitivity + 1); word(18, Math.floor(performance.now() / 500) % 2 === 1 ? 1 : 0);
    word(20, this.battleMapIndex); word(21, this.battleMode); word(22, BATTLE_BOT_COUNTS[this.battleBotsIndex]); word(23, this.battleSkillIndex);
    word(24, (this.battleWatch ? 1 : 0) + 2 * this.battleStyles); word(25, this.hostMap); word(26, this.hostEnemies ? 1 : 0);
    word(27, this.editDigits.length);
    for (let k = 0; k < this.editDigits.length; ++k) body.bytes[240 + k] = this.editDigits.charCodeAt(k);
    if (this.noticeCode === 255) { const t = cut(this.noticeText, NOTE_ROOM); word(28, t.length); body.bytes.set(t, NOTE_AT); }
    const m = (k, v) => d.setBigUint64(MENU + 8 * k, BigInt(v), true);
    m(0, op); m(1, key); m(2, again ? 1 : 0); m(3, ch); m(4, this.kind); m(5, this.selected); m(6, this.noticeCode); m(7, this.replays.length);
    d.setFloat64(MENU + 64, x, true); d.setFloat64(MENU + 72, y, true);
    m(10, this.hostMap); m(11, this.hostEnemies ? 1 : 0); m(12, this.battleMapIndex); m(13, this.battleBotsIndex); m(14, this.battleSkillIndex);
    m(15, this.battleMode); m(16, (this.battleWatch ? 1 : 0) + 2 * this.battleStyles); m(17, this.hooks.testConnection && !this.testing ? 1 : 0); m(18, this.loading ? 1 : 0);
    if (this.kind === PROFILE) {
      this.profileLines.slice(0, PROFILE_LINES).forEach((text, k) => { const t = cut(text, LINE_ROOM); m(20 + k, t.length); body.bytes.set(t, LABELS + LINE_ROOM * k); });
      m(26, this.lookPlace); m(27, this.looksOpen);
    } else this.replays.forEach((r, k) => { const t = cut(r.label, LABEL_ROOM); m(20 + k, t.length); body.bytes.set(t, LABELS + LABEL_ROOM * k); });
    active = this; this.after = [];
    const r = body.runLength(SIZE);
    active = null;
    ++titleStats.runs;
    if (r.halt) { ++titleStats.refused; return false; }
    const out = (k) => Number(d.getBigUint64(body.outputBase + 8 * k, true));
    this.kind = out(0); this.selected = out(1); this.editSensitivity = out(2) - 1;
    if (out(3) !== 255) { this.noticeCode = out(3); this.noticeText = ""; }
    let digits = "";
    for (let k = 0; k < out(4); ++k) digits += String.fromCharCode(out(5 + k));
    this.editDigits = digits;
    this.hostMap = out(20); this.hostEnemies = out(21) === 1; this.battleMapIndex = out(22); this.battleBotsIndex = out(23); this.battleSkillIndex = out(24);
    this.battleMode = out(25); this.battleWatch = (out(26) & 1) === 1; this.battleStyles = out(26) >> 1;
    const taken = out(27) === 1, after = this.after;
    this.after = [];
    for (const [what, value] of after) this.carry(what, value);
    return taken;
  }
  // What the module asked for, once its run has returned.
  carry(what, value) {
    // the host's map choice: 3 is the depot in red and blue teams; 4, 5, 6 (r232) are High Rise,
    // Twin Keeps and The Crucible, maps 7, 8, 9
    const map = this.hostMap === 3 ? 0 : this.hostMap >= 4 ? this.hostMap + 3 : this.hostMap;
    // r232: teams, ctf and low from the mode; with choice 3 Free for all plays as Red vs Blue
    const rules = modeRules(this.battleMode, hostFlags(this.hostMap), this.hostMap === 3);
    if (what === 1) this.play({ kind: "replay", id: this.replays[value].id });
    else if (what === 2) this.play({ kind: "battle", ...this.battleCode() });
    else if (what === 3) this.play({ kind: "host", map, ...rules, enemies: this.hostEnemies });
    else if (what === 4) this.play({ kind: "practice", map, ...rules, enemies: this.hostEnemies });
    else if (what === 5) { if (this.hooks.join) this.hooks.join(); }
    else if (what === 6) {
      // r210: the STUN lookup an invite makes, alone; the result is the panel's hint line.
      this.testing = true;
      this.hooks.testConnection().then((text) => { this.testing = false; if (this.kind === 4) this.notice = text; },
                                       () => { this.testing = false; if (this.kind === 4) this.notice = say(P.the_connection_test_could_not); });
    } else if (what === 7) this.openReplays();
    else if (what === 8) this.quit();
    else if (what === 10) { if (this.hooks.settings) this.hooks.settings(this.settings, CHANGES[value]); }
    else if (what === 14) this.openProfile(value);
    else if (what === 16) this.play({ kind: "range" });      // r247
  }
  // r232: the Profile panel: way 0 reads the stored profile (the panel opens), 1 chooses the next
  // open look, 2 the one before, and stores it. A profile that cannot be read or stored never
  // stops the title: the panel then shows what it has.
  openProfile(way) {
    try {
      let words = way && this.profile ? this.profile : profile.load();
      if (way) { words = profile.changeLook(words, way); profile.save(words); }
      this.profile = words;
      this.profileLines = profileLines(words);
      [this.lookPlace, this.looksOpen] = lookPlace(words);
    } catch { this.profile = null; this.profileLines = []; this.lookPlace = 0; this.looksOpen = 0; }
  }
  async openReplays() {
    this.replays = [];
    try { this.replays = (await this.hooks.replays(5)).map((r) => ({ id: r.id, label: replayLabel(r) })); }
    catch (e) { this.notice = say(P.replays_could_not_be_read) + e.message; }
  }
  quit() { this.closing = true; this.reset(); if (this.hooks.quit) this.hooks.quit(); }
  play(outcome) {
    this.loading = true; this.loadingStarted = performance.now(); this.notice = null;
    Promise.resolve(this.hooks.play(outcome)).then(() => { this.loading = false; }, (e) => {
      this.loading = false;
      this.notice = say(P.could_not_start) + (e && e.message || e);
    });
  }
  // Back on the title after a match: as the native title picks up again.
  returned() {
    this.settings = video.load();
    this.reset();
    this.loading = false;
  }

  // r249: on a phone a panel is drawn larger, about its own middle (the module's 260..940 x 70..635).
  // Where a finger is in the module's pixels:
  unzoomed(x, y) { const z = this.kind ? this.zoom || 1 : 1; return [600 + (x - 600) / z, 352.5 + (y - 352.5) / z]; }

  // --- input (title_proc) ---------------------------------------------------------------------
  keydown(e) {
    if (this.closing) { this.closing = false; this.started = performance.now(); return true; }
    if (this.loading) return true;
    return this.run(1, KEYS[e.code] || 0, e.repeat, e.key.length === 1 ? e.key.charCodeAt(0) : 0);
  }
  mousedown(x, y, button) {
    if (this.closing) { this.closing = false; this.started = performance.now(); return; }
    if (this.loading) return;
    if (button === 2) return;
    [x, y] = this.unzoomed(x, y);
    this.run(2, 0, 0, 0, x, y);      // the native window drags from the title's own rows; a page cannot move its window
  }
  mouseup(x, y, button) {
    if (button !== 2 || this.loading) return;
    [x, y] = this.unzoomed(x, y);
    this.run(3, 0, 0, 0, x, y);
  }

  // --- drawing (Title::draw, draw_modal) ------------------------------------------------------
  label(text, box, rgb, flags, f, height) { drawText(this.ctx, text, box, rgb, flags, f, height); }
  draw(now) {
    const c = this.ctx;
    c.setTransform(this.canvas.width / W, 0, 0, this.canvas.height / H, 0, 0);
    if (this.closing) {
      fillRect(c, [0, 0, W, H], 0x05090D);
      this.label(say(P.chads_du_combat), [0, 230, W, 330], 0xFFF1D6, DT.CENTER | DT.SINGLELINE | DT.VCENTER, HEADING, 92);
      this.label(say(P.thanks_for_playing), [0, 340, W, 390], 0xFFB455, DT.CENTER | DT.SINGLELINE | DT.VCENTER, SUBHEADING, 34);
      this.label(say(P.the_game_has_closed_press), [0, 420, W, 460], 0xCED6D3,
                 DT.CENTER | DT.SINGLELINE | DT.VCENTER, UI, 24);
      return;
    }
    const index = Math.floor((now - this.started) / 1000 * (this.reel.fps || 24)) % (this.reel.frames || 792);
    this.frameIndex = index;
    const bitmap = this.reel.frame(index);
    if (bitmap) { c.imageSmoothingEnabled = true; c.drawImage(bitmap, 0, 0, W, H); }
    else fillRect(c, [0, 0, W, H], 0x0A1116);
    const z = this.kind ? this.zoom || 1 : 1;
    if (z !== 1) c.setTransform(this.canvas.width / W * z, 0, 0, this.canvas.height / H * z, this.canvas.width / W * 600 * (1 - z), this.canvas.height / H * 352.5 * (1 - z));
    this.run(4);                     // the title's words, its rows or the panel in front
    if (this.loading) {
      const seconds = (now - this.loadingStarted) / 1000;
      const whole = Math.floor(seconds), millis = Math.floor((seconds - whole) * 1000);
      const caption = loadingWords(whole, millis);
      const pulse = .55 + .45 * (1 + Math.sin(seconds * 3.2)) * .5;
      const light = Math.floor(180 + 75 * pulse);
      const tint = (light << 16) | (light << 8) | Math.floor(110 + 70 * pulse);
      fillRect(c, [424, 288, 776, 386], 0x0A1116);
      this.label(caption, [432, 307, 768, 372], tint, DT.CENTER | DT.VCENTER | DT.SINGLELINE, SUBHEADING, 34);
    }
    this.run(5);                     // the notice under the title's rows
    ++this.presented;
  }
}
