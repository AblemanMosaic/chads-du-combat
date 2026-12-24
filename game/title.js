// The title window (chads-title-window.cpp) on a 2D canvas: the reel, the heading, the six rows,
// the modal panels (Arena, Multiplayer, Bot Battle, Replay, Settings, Video, Controls, Audio), their
// keys, clicks, hints and notices, rule for rule. What a page cannot do stays visible and says so:
// the Expedition (the campaign) is marked "Windows only". Multiplayer's Host Game and Join Game,
// Bot Battle, Local practice and Replay run here; LAN games link browser to browser (game/lan.js).
// Quit shows a closing screen (a page cannot close its window).
import { DT, font, drawText, fillRect, veil } from "./gdi.js";
import * as video from "./settings.js";

const W = 1200, H = 675;
const TITLE_X = 69, TITLE_Y = 357, TITLE_ROW = 42;
const ROWS = ["New Expedition", "Continue Expedition", "Expedition Hub", "Arena", "Settings", "Quit"];
const ROW = { new: 0, continue: 1, hub: 2, multiplayer: 3, settings: 4, quit: 5 };
const ARENA = { multiplayer: 0, battle: 1, replay: 2, back: 3, count: 4 };
const BATTLE = { host: 0, map: 1, mode: 2, bots: 3, skill: 4, start: 5, back: 6, count: 7 };
export const BATTLE_MAPS = [0, 1, 3, 4, 2];
const BATTLE_MAP_NAMES = ["Four Corners Depot", "Original Chads", "Signal Yard", "Town", "Market Annex"];
export const BATTLE_BOT_COUNTS = [3, 7, 11, 15, 19];
const BATTLE_SKILL_NAMES = ["Easy", "Normal", "Hard"];
export const BATTLE_SKILL_CODES = [1, 0, 2];
const HEADING = font(92, 700), SUBHEADING = font(34, 700), UI = font(24, 600), TAG = font(16, 600);
const REPLAY_MAPS = ["Depot", "Original Chads", "Market Annex", "Signal Yard", "Town", "Hub", "Town Square"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const NOTICES = {
  expedition: "The Expedition is in the Windows game only.",
  hub: "The Expedition Hub is in the Windows game only.",
};

// chads_replays::describe's label for a saved web replay.
export function replayLabel(r) {
  const d = new Date(r.date);
  const when = `${MONTHS[d.getMonth()]} ${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  // chads_replays: a host records "multiplayer" or "bot-battle", a joining player "joined".
  const what = r.cfg.joined ? "Joined" : r.cfg.practice ? "Multiplayer" : "Bot Battle";
  const seconds = Math.floor(r.ticks / 30);
  return `${when}  \u00b7  ${what}  \u00b7  ${REPLAY_MAPS[r.cfg.map] ?? "Arena"}  \u00b7  ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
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
    this.battleMapIndex = 0; this.battleBotsIndex = 4; this.battleSkillIndex = 1; this.battleTeams = true; this.battleWatch = false;
    this.replays = [];
  }
  reset() {
    this.selected = 0; this.notice = null;
    this.arenaMenu = this.battleMenu = this.replayMenu = this.networkMenu = false;
    this.settingsMenu = this.videoMenu = this.controlsMenu = this.audioMenu = false;
    this.editSensitivity = -1; this.editDigits = "";
  }
  // --- what the native Title answers --------------------------------------------------------
  battleCode() {
    return { map: BATTLE_MAPS[this.battleMapIndex], teams: this.battleTeams, watch: this.battleWatch,
             skill: BATTLE_SKILL_CODES[this.battleSkillIndex], bots: BATTLE_BOT_COUNTS[this.battleBotsIndex] };
  }
  menuCount() {
    return this.arenaMenu ? ARENA.count : this.battleMenu ? BATTLE.count : this.replayMenu ? this.replays.length + 1
      : this.networkMenu ? (this.hostMap === 1 ? 7 : 6) : this.settingsMenu ? 4 : this.videoMenu ? 3
      : this.controlsMenu ? 8 : this.audioMenu ? 4 : ROWS.length;
  }
  modalActive() { return this.arenaMenu || this.battleMenu || this.replayMenu || this.networkMenu || this.settingsMenu || this.videoMenu || this.controlsMenu || this.audioMenu; }
  // r210: Multiplayer with its Enemies row has seven rows here (Test connection is the browser's
  // own), so it takes the Controls panel's tighter rows and stays clear of the hint.
  tightRows() { return this.controlsMenu || (this.networkMenu && this.hostMap === 1); }
  rowY() { return this.tightRows() ? 195 : 207; }
  rowPitch() { return this.tightRows() ? 42 : 54; }
  rowHeight() { return this.tightRows() ? 38 : 46; }
  editable(row) { return this.controlsMenu && (row === 0 || row === 1 || row === 6); }
  sensitivityLabel(row, name, value) {
    if (this.editSensitivity === row) return `${name}  ${this.editDigits}${Math.floor(performance.now() / 500) % 2 ? "|" : " "}`;
    return `${name}  ${value}%`;
  }
  // Rows a page cannot run: visible, tagged, and they say why when chosen.
  windowsOnly(row) {
    if (this.modalActive()) return false;
    return row === ROW.new || row === ROW.continue || row === ROW.hub;
  }
  rowText(index) {
    const s = this.settings;
    if (this.arenaMenu) return ["Multiplayer", "Bot Battle", "Replay", "Back"][index];
    if (this.replayMenu) return index < this.replays.length ? this.replays[index].label : "Back";
    if (this.battleMenu) {
      switch (index) {
        case BATTLE.host: return "Host Bot Battle";
        case BATTLE.map: return "Map  " + BATTLE_MAP_NAMES[this.battleMapIndex];
        case BATTLE.mode: return this.battleTeams ? "Mode  Red vs Blue" : "Mode  Free for all";
        case BATTLE.bots: return "Bots  " + BATTLE_BOT_COUNTS[this.battleBotsIndex];
        case BATTLE.skill: return "Skill  " + BATTLE_SKILL_NAMES[this.battleSkillIndex];
        case BATTLE.start: return this.battleWatch ? "Start  Watching" : "Start  Playing";
        default: return "Back";
      }
    }
    if (this.networkMenu) {
      if (index === 0) return "Host Game";
      if (index === 1) return "Join Game";
      if (index === 2) return this.hostMap === 2 ? "Map  Market Annex" : this.hostMap === 3 ? "Map  Four Corners  \u00b7  Red vs Blue"
        : this.hostMap ? "Map  Original Chads" : "Map  Four Corners Depot";
      if (this.hostMap === 1 && index === 3) return this.hostEnemies ? "Enemies  On" : "Enemies  Off";
      if (index === this.menuCount() - 3) return "Test connection";     // r210 (browser only)
      return index === this.menuCount() - 2 ? "Local practice" : "Back";
    }
    if (this.settingsMenu) return ["Video", "Controls", "Audio", "Back"][index];
    if (this.videoMenu) {
      if (index === 0) return `Frame cap  ${s.fps} FPS`;
      if (index === 1) return s.fullscreen ? "Display  Fullscreen" : "Display  Windowed";
      return "Back";
    }
    if (this.controlsMenu) {
      if (index === 0) return this.sensitivityLabel(0, "Mouse sensitivity X", s.mouse_x);
      if (index === 1) return this.sensitivityLabel(1, "Mouse sensitivity Y", s.mouse_y);
      if (index === 2) return s.invert_x ? "Invert mouse X  On" : "Invert mouse X  Off";
      if (index === 3) return s.invert_y ? "Invert mouse Y  On" : "Invert mouse Y  Off";
      if (index === 4) return `Camera distance  ${s.camera + 1}`;
      if (index === 5) return `Sniper scope view  ${s.scope_fov}`;
      if (index === 6) return this.sensitivityLabel(6, "Scope sensitivity", s.scope_sensitivity);
      return "Back";
    }
    if (this.audioMenu) {
      if (index === 0) return `Master volume  ${s.master_volume}%`;
      if (index === 1) return `Music volume  ${s.music_volume}%`;
      if (index === 2) return `Effects volume  ${s.effects_volume}%`;
      return "Back";
    }
    return ROWS[index];
  }
  saveSettings(changed) {
    this.notice = video.save(this.settings) ? "Settings saved." : "Settings could not be saved.";
    if (this.hooks.settings) this.hooks.settings(this.settings, changed);
  }
  commitSensitivity() {
    const value = video.sensitivityValue(this.editDigits);
    if (value === null) { this.notice = "Enter a sensitivity from 1 to 400."; return; }
    if (this.editSensitivity === 0) this.settings.mouse_x = value;
    else if (this.editSensitivity === 1) this.settings.mouse_y = value;
    else this.settings.scope_sensitivity = value;
    this.editSensitivity = -1; this.editDigits = "";
    this.saveSettings("controls");
  }
  beginSensitivityEdit(row) {
    if (!this.editable(row)) return;
    this.editSensitivity = this.selected = row; this.editDigits = ""; this.notice = null;
  }
  async openReplays() {
    this.replays = [];
    try { this.replays = (await this.hooks.replays(5)).map((r) => ({ id: r.id, label: replayLabel(r) })); }
    catch (e) { this.notice = "Replays could not be read: " + e.message; }
  }
  // Title::activate.
  activate(direction = 1) {
    if (this.loading) return;
    if (this.arenaMenu) {
      if (this.selected === ARENA.multiplayer) { this.arenaMenu = false; this.networkMenu = true; this.selected = 0; }
      else if (this.selected === ARENA.battle) { this.arenaMenu = false; this.battleMenu = true; this.selected = 0; }
      else if (this.selected === ARENA.replay) { this.arenaMenu = false; this.replayMenu = true; this.selected = 0; this.openReplays(); }
      else { this.arenaMenu = false; this.selected = ROW.multiplayer; }
      return;
    }
    if (this.replayMenu) {
      if (this.selected < this.replays.length) { this.play({ kind: "replay", id: this.replays[this.selected].id }); return; }
      this.replayMenu = false; this.arenaMenu = true; this.selected = ARENA.replay;
      return;
    }
    if (this.battleMenu) {
      const step = (value, count) => (value + (direction < 0 ? count - 1 : 1)) % count;
      switch (this.selected) {
        case BATTLE.host: this.play({ kind: "battle", ...this.battleCode() }); return;
        case BATTLE.map: this.battleMapIndex = step(this.battleMapIndex, 5); break;
        case BATTLE.mode: this.battleTeams = !this.battleTeams; break;
        case BATTLE.bots: this.battleBotsIndex = step(this.battleBotsIndex, 5); break;
        case BATTLE.skill: this.battleSkillIndex = step(this.battleSkillIndex, 3); break;
        case BATTLE.start: this.battleWatch = !this.battleWatch; break;
        default: this.battleMenu = false; this.arenaMenu = true; this.selected = ARENA.battle; break;
      }
      return;
    }
    if (this.networkMenu) {
      // Host Game: the match starts and others may join it (native outcome 4); Join Game: the
      // JOIN GAME screen (native's address entry; here the host's invite code).
      if (this.selected === 0) {
        this.play({ kind: "host", map: this.hostMap === 3 ? 0 : this.hostMap, teams: this.hostMap === 3, enemies: this.hostEnemies });
        return;
      }
      if (this.selected === 1) { if (this.hooks.join) this.hooks.join(); return; }
      if (this.selected === 2) { this.hostMap = [3, 2, 0, 1][this.hostMap & 3]; return; }
      if (this.hostMap === 1 && this.selected === 3) { this.hostEnemies = !this.hostEnemies; return; }
      if (this.selected === this.menuCount() - 3) {
        // r210: the STUN lookup an invite makes, alone; the result is the panel's hint line.
        if (this.hooks.testConnection && !this.testing) {
          this.testing = true; this.notice = "Testing your connection\u2026";
          this.hooks.testConnection().then((text) => { this.testing = false; if (this.networkMenu) this.notice = text; },
                                           () => { this.testing = false; if (this.networkMenu) this.notice = "The connection test could not run."; });
        }
        return;
      }
      if (this.selected === this.menuCount() - 2) {
        // Local practice: the map (3 is the depot in red and blue teams), enemies on Original Chads.
        this.play({ kind: "practice", map: this.hostMap === 3 ? 0 : this.hostMap, teams: this.hostMap === 3, enemies: this.hostEnemies });
        return;
      }
      this.networkMenu = false; this.arenaMenu = true; this.selected = ARENA.multiplayer;
      return;
    }
    if (this.settingsMenu) {
      if (this.selected === 3) { this.settingsMenu = false; this.selected = ROW.settings; }
      else {
        this.settingsMenu = false;
        this.videoMenu = this.selected === 0; this.controlsMenu = this.selected === 1; this.audioMenu = this.selected === 2;
        this.selected = 0;
      }
      this.notice = null;
      return;
    }
    const s = this.settings;
    if (this.videoMenu) {
      if (this.selected === 2) { this.videoMenu = false; this.settingsMenu = true; this.selected = 0; this.notice = null; return; }
      if (this.selected === 0) s.fps = video.nextIn(video.CAPS, s.fps);
      else s.fullscreen = !s.fullscreen;
      this.saveSettings(this.selected === 0 ? "fps" : "fullscreen");
      return;
    }
    if (this.controlsMenu) {
      if (this.selected === 7) { this.controlsMenu = false; this.settingsMenu = true; this.selected = 1; this.notice = null; return; }
      if (this.selected === 0) s.mouse_x = video.nextMouseRate(s.mouse_x);
      else if (this.selected === 1) s.mouse_y = video.nextMouseRate(s.mouse_y);
      else if (this.selected === 2) s.invert_x = !s.invert_x;
      else if (this.selected === 3) s.invert_y = !s.invert_y;
      else if (this.selected === 4) s.camera = (s.camera + 1) % 5;
      else if (this.selected === 5) s.scope_fov = video.nextIn(video.SCOPE_FOVS, s.scope_fov);
      else s.scope_sensitivity = video.nextScopeRate(s.scope_sensitivity);
      this.saveSettings("controls");
      return;
    }
    if (this.audioMenu) {
      if (this.selected === 3) { this.audioMenu = false; this.settingsMenu = true; this.selected = 2; this.notice = null; return; }
      const key = ["master_volume", "music_volume", "effects_volume"][this.selected];
      s[key] = video.nextVolume(s[key]);
      this.saveSettings("audio");
      return;
    }
    if (this.selected === ROW.hub) { this.notice = NOTICES.hub; return; }
    if (this.selected === ROW.new || this.selected === ROW.continue) { this.notice = NOTICES.expedition; return; }
    if (this.selected === ROW.multiplayer) { this.arenaMenu = true; this.selected = 0; this.notice = null; return; }
    if (this.selected === ROW.settings) { this.settingsMenu = true; this.selected = 0; this.notice = null; return; }
    if (this.selected === ROW.quit) this.quit();
  }
  quit() { this.closing = true; this.reset(); if (this.hooks.quit) this.hooks.quit(); }
  play(outcome) {
    this.loading = true; this.loadingStarted = performance.now(); this.notice = null;
    Promise.resolve(this.hooks.play(outcome)).then(() => { this.loading = false; }, (e) => {
      this.loading = false;
      this.notice = "Could not start: " + (e && e.message || e);
    });
  }
  // Back on the title after a match: as the native title picks up again.
  returned() {
    this.settings = video.load();
    this.reset();
    this.loading = false;
  }

  // --- input (title_proc) ---------------------------------------------------------------------
  keydown(e) {
    const code = e.code;
    if (this.closing) { this.closing = false; this.started = performance.now(); return true; }
    if (this.loading) return true;
    if (this.editSensitivity >= 0) {
      if (code === "Enter" || code === "NumpadEnter") this.commitSensitivity();
      else if (code === "Escape") { this.editSensitivity = -1; this.editDigits = ""; this.notice = null; }
      else if (code === "Backspace") { this.editDigits = this.editDigits.slice(0, -1); this.notice = null; }
      else if (e.key.length === 1) { this.editDigits = video.appendDigit(this.editDigits, e.key); this.notice = null; }
      return true;
    }
    if (e.repeat && (code === "Enter" || code === "Space")) return true;
    if (code === "ArrowUp" || code === "KeyW" || code === "ArrowDown" || code === "KeyS") {
      const count = this.menuCount();
      this.selected = (this.selected + (code === "ArrowUp" || code === "KeyW" ? count - 1 : 1)) % count;
      this.notice = null;
    } else if (code === "Enter" || code === "NumpadEnter" || code === "Space"
               || ((code === "ArrowLeft" || code === "ArrowRight") && this.networkMenu
                   && (this.selected === 2 || (this.hostMap === 1 && this.selected === 3)))) {
      this.activate();
    } else if ((code === "ArrowLeft" || code === "ArrowRight") && this.battleMenu && this.selected >= BATTLE.map && this.selected <= BATTLE.start) {
      this.activate(code === "ArrowLeft" ? -1 : 1);
    } else if (code === "Escape") {
      if (this.networkMenu || this.battleMenu || this.replayMenu) {
        this.selected = this.networkMenu ? ARENA.multiplayer : this.battleMenu ? ARENA.battle : ARENA.replay;
        this.networkMenu = this.battleMenu = this.replayMenu = false;
        this.arenaMenu = true; this.notice = null;
      } else if (this.arenaMenu) { this.arenaMenu = false; this.selected = ROW.multiplayer; this.notice = null; }
      else if (this.videoMenu || this.controlsMenu || this.audioMenu) {
        this.selected = this.videoMenu ? 0 : this.controlsMenu ? 1 : 2;
        this.videoMenu = this.controlsMenu = this.audioMenu = false;
        this.settingsMenu = true; this.notice = null;
      } else if (this.settingsMenu) { this.settingsMenu = false; this.selected = ROW.settings; }
      else this.quit();          // the native title closes the game
    } else return false;
    return true;
  }
  mousedown(x, y, button) {
    if (this.closing) { this.closing = false; this.started = performance.now(); return; }
    if (this.loading) return;
    if (button === 2) return;
    if (this.editSensitivity >= 0) { this.editSensitivity = -1; this.editDigits = ""; this.notice = null; return; }
    if (this.modalActive()) {
      const row = Math.floor((y - this.rowY()) / this.rowPitch());
      if (x >= 303 && x < 897 && y >= this.rowY() && row >= 0 && row < this.menuCount()
          && y < this.rowY() + row * this.rowPitch() + this.rowHeight()) { this.selected = row; this.activate(); }
      return;      // the native window drags from here; a page cannot move its window
    }
    const row = Math.floor((y - TITLE_Y) / TITLE_ROW);
    if (x >= TITLE_X && x < TITLE_X + 274 && y >= TITLE_Y && row >= 0 && row < this.menuCount()
        && y < TITLE_Y + (row + 1) * TITLE_ROW - 5) { this.selected = row; this.activate(); }
  }
  mouseup(x, y, button) {
    if (button !== 2 || !this.controlsMenu || this.loading) return;
    const row = Math.floor((y - this.rowY()) / this.rowPitch());
    if (x >= 303 && x < 897 && y >= this.rowY() && row >= 0 && row < this.menuCount()
        && y < this.rowY() + row * this.rowPitch() + this.rowHeight()) this.beginSensitivityEdit(row);
  }

  // --- drawing (Title::draw, draw_modal) ------------------------------------------------------
  label(text, box, rgb, flags, f, height) { drawText(this.ctx, text, box, rgb, flags, f, height); }
  tag(box, selected) {
    this.label("Windows only", box, selected ? 0x5B3E12 : 0x9FB4BF, DT.RIGHT | DT.VCENTER | DT.SINGLELINE, TAG, 16);
  }
  drawModal() {
    const c = this.ctx;
    veil(c, [0, 0, W, H], 0x05090D, 110);
    veil(c, [260, 70, 940, 635], 0x0A141C, 224);
    c.strokeStyle = "#d89a49"; c.lineWidth = 2; c.strokeRect(260, 70, 680, 565);
    const heading = this.arenaMenu ? "ARENA" : this.battleMenu ? "BOT BATTLE" : this.replayMenu ? "REPLAY"
      : this.networkMenu ? "MULTIPLAYER" : this.settingsMenu ? "SETTINGS" : this.videoMenu ? "VIDEO SETTINGS"
      : this.controlsMenu ? "CONTROLS" : "AUDIO";
    this.label(heading, [300, 98, 900, 153], 0xFFF1D6, DT.SINGLELINE | DT.VCENTER | DT.NOPREFIX, SUBHEADING, 34);
    const subtitle = this.arenaMenu ? "Play, watch, or replay" : this.battleMenu ? "Server bots \u00b7 watch them or play"
      : this.replayMenu ? "Your newest matches \u00b7 the last 20 are kept" : this.networkMenu ? "Choose how to play"
      : this.settingsMenu ? "Choose what to adjust" : this.videoMenu ? "Display and frame pacing"
      : this.controlsMenu ? "Look and movement preferences" : "Music and effects mix";
    this.label(subtitle, [302, 151, 898, 188], 0xFFB455, DT.SINGLELINE | DT.VCENTER | DT.NOPREFIX, UI, 24);
    const rowX = 303, rowWidth = 594;
    for (let i = 0; i < this.menuCount(); ++i) {
      const y = this.rowY() + this.rowPitch() * i;
      if (i === this.selected) veil(c, [rowX, y, rowX + rowWidth, y + this.rowHeight()], 0xFFB455, 238);
      const only = this.windowsOnly(i);
      this.label(this.rowText(i), [rowX + 18, y + 1, rowX + rowWidth - 18 - (only ? 120 : 0), y + this.rowHeight() - 2],
                 i === this.selected ? 0x101820 : 0xFFF1D6, DT.SINGLELINE | DT.VCENTER | DT.NOPREFIX | DT.END_ELLIPSIS, UI, 24);
      if (only) this.tag([rowX + 18, y + 1, rowX + rowWidth - 18, y + this.rowHeight() - 2], i === this.selected);
    }
    const hint = this.notice ? this.notice : this.arenaMenu
      ? "Multiplayer and Bot Battle: invite friends by link, over the internet or your network"
      : this.battleMenu ? "Dead, you watch a bot: \u2190 \u2192 change bot, SPACE takes it. LAN players join with Multiplayer \u00b7 Join Game."
      : this.replayMenu ? (this.replays.length ? "\u2190 \u2192 player \u00b7 SPACE pause \u00b7 \u2191 \u2193 speed \u00b7 , . skip 10 s \u00b7 PgUp PgDn a minute \u00b7 R restart"
                                              : "No recordings yet: every Multiplayer match and Bot Battle is recorded.")
      : this.networkMenu ? "Join with a browser host's invite link or code, or a Windows host's address"
      : this.settingsMenu ? "Changes save automatically"
      : this.videoMenu ? "Changes apply at once (the browser's fullscreen)"
      : this.controlsMenu ? "X and Y apply in campaign and multiplayer \u00b7 ` cycles mouse mode \u00b7 right-click types a value"
      : "Audio changes apply as the next buffer or effect plays";
    this.label(hint, [305, 543, 895, 606], 0xFFB455, DT.WORDBREAK | DT.NOPREFIX, UI, 24);
  }
  draw(now) {
    const c = this.ctx;
    c.setTransform(this.canvas.width / W, 0, 0, this.canvas.height / H, 0, 0);
    if (this.closing) {
      fillRect(c, [0, 0, W, H], 0x05090D);
      this.label("Chads du Combat", [0, 230, W, 330], 0xFFF1D6, DT.CENTER | DT.SINGLELINE | DT.VCENTER, HEADING, 92);
      this.label("Thanks for playing.", [0, 340, W, 390], 0xFFB455, DT.CENTER | DT.SINGLELINE | DT.VCENTER, SUBHEADING, 34);
      this.label("The game has closed. Press a key or click to go back to the title.", [0, 420, W, 460], 0xCED6D3,
                 DT.CENTER | DT.SINGLELINE | DT.VCENTER, UI, 24);
      return;
    }
    const index = Math.floor((now - this.started) / 1000 * (this.reel.fps || 24)) % (this.reel.frames || 792);
    this.frameIndex = index;
    const bitmap = this.reel.frame(index);
    if (bitmap) { c.imageSmoothingEnabled = true; c.drawImage(bitmap, 0, 0, W, H); }
    else fillRect(c, [0, 0, W, H], 0x0A1116);
    const titleFlags = DT.SINGLELINE | DT.NOPREFIX | DT.NOCLIP;
    this.label("Chads", [64, 62, 690, 190], 0xFFF1D6, titleFlags, HEADING, 92);
    this.label("du Combat", [62, 141, 720, 272], 0xFFF1D6, titleFlags, HEADING, 92);
    this.label("PART DEUX", [72, 245, 450, 292], 0xFFB455, DT.SINGLELINE | DT.NOPREFIX, SUBHEADING, 34);
    for (let i = 0; !this.loading && !this.modalActive() && i < this.menuCount(); ++i) {
      const y = TITLE_Y + TITLE_ROW * i;
      if (i === this.selected) fillRect(c, [TITLE_X, y, TITLE_X + 274, y + TITLE_ROW - 5], 0xFFB455);
      this.label(this.rowText(i), [TITLE_X + 16, y, TITLE_X + 269, y + TITLE_ROW - 5], i === this.selected ? 0x101820 : 0xFFF1D6,
                 DT.SINGLELINE | DT.VCENTER | DT.NOPREFIX, UI, 24);
      if (this.windowsOnly(i)) {
        veil(c, [TITLE_X + 282, y + 7, TITLE_X + 392, y + TITLE_ROW - 12], 0x0A1116, 190);
        this.label("Windows only", [TITLE_X + 282, y, TITLE_X + 392, y + TITLE_ROW - 5], 0xCED6D3,
                   DT.CENTER | DT.VCENTER | DT.SINGLELINE, TAG, 16);
      }
    }
    if (!this.loading && this.modalActive()) this.drawModal();
    if (this.loading) {
      const seconds = (now - this.loadingStarted) / 1000;
      const whole = Math.floor(seconds), millis = Math.floor((seconds - whole) * 1000);
      const caption = `Loading  ${String(whole).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
      const pulse = .55 + .45 * (1 + Math.sin(seconds * 3.2)) * .5;
      const light = Math.floor(180 + 75 * pulse);
      const tint = (light << 16) | (light << 8) | Math.floor(110 + 70 * pulse);
      fillRect(c, [424, 288, 776, 386], 0x0A1116);
      this.label(caption, [432, 307, 768, 372], tint, DT.CENTER | DT.VCENTER | DT.SINGLELINE, SUBHEADING, 34);
    }
    if (this.notice && !this.modalActive()) {
      fillRect(c, [430, 595, 1130, 650], 0x0A1116);
      this.label(this.notice, [445, 601, 1110, 643], 0xFFB455, DT.SINGLELINE | DT.VCENTER | DT.NOPREFIX | DT.END_ELLIPSIS, UI, 24);
    }
    ++this.presented;
  }
}
