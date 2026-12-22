// The match's Esc menu (arena-native-smoke.cpp WindowInput: menu_count, menu_activate, the
// keys and clicks of arena_window_proc while paused, and the menu drawing of interactive_loop):
// MATCH MENU (Resume, Travel, Settings, Leave Match), TRAVEL (the map's four places, Back),
// SETTINGS (Video, Controls, Audio, Back) and their pages, drawn into the HUD as native does
// (veil, panel, large-font rows, a cyan marker, the hint or the last notice).
// Browser addition: a LAN host's MATCH MENU has "Invite players" before Leave Match (a page cannot
// listen on a port: each joining player needs an invite code; game/lan.js).
import * as video from "./settings.js";

export const PAGE = { Main: 0, Travel: 1, Settings: 2, Video: 3, Controls: 4, Audio: 5 };
const HEADINGS = ["MATCH MENU", "TRAVEL", "SETTINGS", "VIDEO SETTINGS", "CONTROLS", "AUDIO"];
const ORIGINAL = ["Home Base", "Central District", "Grand Galleria", "Lakeside"];
const ANNEX = ["Plaza", "Motor Pool", "Range", "Gate"];
const SQUARE = ["Gate", "Square", "Council", "Inn"];

export class MatchMenu {
  // host: { settings, apply(changed), resume(), quit(), travel(to) -> bool, mapId(), replay(), camera(), scopeFov(),
  //         invite() (optional: a LAN host's invite screen), lanHost() -> bool }
  constructor(host) { this.host = host; this.page = PAGE.Main; this.selected = 0; this.notice = ""; this.editSensitivity = -1; this.editDigits = ""; }
  inviting() { return !!(this.host.lanHost && this.host.lanHost()); }
  count() { return this.page === PAGE.Main ? (this.inviting() ? 5 : 4) : this.page === PAGE.Settings ? 4 : this.page === PAGE.Travel ? 5 : this.page === PAGE.Video ? 3 : this.page === PAGE.Controls ? 8 : 4; }
  rowTop() { return this.page === PAGE.Controls ? 207 : 237; }
  rowPitch() { return this.page === PAGE.Controls ? 38 : 44; }
  rowHeight() { return this.page === PAGE.Controls ? 34 : 36; }
  editable(row) { return this.page === PAGE.Controls && (row === 0 || row === 1 || row === 6); }
  open() { this.page = PAGE.Main; this.selected = 0; this.notice = ""; this.editSensitivity = -1; this.editDigits = ""; }
  sensitivityLabel(row, name, value) {
    return `${name}   ` + (this.editSensitivity === row ? this.editDigits + (Math.floor(performance.now() / 500) % 2 ? "" : "|") : `${value}%`);
  }
  saved(changed) {
    this.notice = video.save(this.host.settings) ? "Settings saved." : "Settings could not be saved.";
    this.host.apply(changed);
  }
  beginEdit(row) { this.editSensitivity = this.selected = row; this.editDigits = ""; this.notice = ""; }
  commitEdit() {
    const value = video.sensitivityValue(this.editDigits);
    if (value === null) { this.notice = "Enter a number from 1 to 400."; return; }
    const s = this.host.settings;
    if (this.editSensitivity === 0) s.mouse_x = value;
    else if (this.editSensitivity === 1) s.mouse_y = value;
    else s.scope_sensitivity = value;
    this.editSensitivity = -1; this.editDigits = "";
    this.saved("controls");
  }
  back() {
    const prior = this.page;
    this.page = prior === PAGE.Travel || prior === PAGE.Settings ? PAGE.Main : PAGE.Settings;
    this.selected = prior === PAGE.Travel ? 1 : prior === PAGE.Settings ? 2 : prior === PAGE.Video ? 0 : prior === PAGE.Controls ? 1 : 2;
    this.notice = "";
  }
  activate() {
    if (this.page === PAGE.Main) {
      if (this.selected === 0) this.host.resume();
      else if (this.selected === 1 || this.selected === 2) { this.page = this.selected === 1 ? PAGE.Travel : PAGE.Settings; this.selected = 0; this.notice = ""; }
      else if (this.selected === 3 && this.inviting()) this.host.invite();
      else this.host.quit();
      return;
    }
    if (this.page === PAGE.Settings) {
      if (this.selected === 3) { this.page = PAGE.Main; this.selected = 2; }
      else { this.page = [PAGE.Video, PAGE.Controls, PAGE.Audio][this.selected]; this.selected = 0; }
      this.notice = "";
      return;
    }
    if (this.selected === this.count() - 1) {
      const prior = this.page;
      this.page = prior === PAGE.Travel ? PAGE.Main : PAGE.Settings;
      this.selected = prior === PAGE.Travel ? 1 : prior === PAGE.Video ? 0 : prior === PAGE.Controls ? 1 : 2;
      this.notice = "";
      return;
    }
    if (this.page === PAGE.Travel) {
      if (this.host.replay()) { this.notice = "No travel in a replay."; return; }
      if (this.host.travel(this.selected)) this.notice = "Traveling\u2026";
      return;
    }
    const s = this.host.settings;
    let changed = "controls";
    if (this.page === PAGE.Video && this.selected === 0) { s.fps = video.nextIn(video.CAPS, s.fps); changed = "fps"; }
    else if (this.page === PAGE.Video && this.selected === 1) { s.fullscreen = !s.fullscreen; changed = "fullscreen"; }
    else if (this.page === PAGE.Controls && (this.selected === 0 || this.selected === 1)) {
      const key = this.selected === 0 ? "mouse_x" : "mouse_y";
      s[key] = video.nextMouseRate(s[key]);
    } else if (this.page === PAGE.Controls && this.selected === 2) s.invert_x = !s.invert_x;
    else if (this.page === PAGE.Controls && this.selected === 3) s.invert_y = !s.invert_y;
    else if (this.page === PAGE.Controls && this.selected === 4) { s.camera = (this.host.camera() + 1) % 5; changed = "camera"; }
    else if (this.page === PAGE.Controls && this.selected === 5) { s.scope_fov = video.nextIn(video.SCOPE_FOVS, this.host.scopeFov()); changed = "scope"; }
    else if (this.page === PAGE.Controls && this.selected === 6) s.scope_sensitivity = video.nextScopeRate(s.scope_sensitivity);
    else if (this.page === PAGE.Audio) {
      const key = ["master_volume", "music_volume", "effects_volume"][this.selected];
      s[key] = video.nextVolume(s[key]); changed = "audio";
    }
    this.saved(changed);
  }
  // A key while paused; true when the menu took it.
  key(code, key, first) {
    if (this.editSensitivity >= 0) {
      if (first && (code === "Enter" || code === "NumpadEnter")) this.commitEdit();
      else if (first && code === "Escape") { this.editSensitivity = -1; this.editDigits = ""; this.notice = ""; }
      else if (code === "Backspace") { this.editDigits = this.editDigits.slice(0, -1); this.notice = ""; }
      else if (key.length === 1) { this.editDigits = video.appendDigit(this.editDigits, key); this.notice = ""; }
      return true;
    }
    if (!first) return true;
    if (code === "Escape") { if (this.page !== PAGE.Main) this.back(); else this.host.resume(); return true; }
    if (code === "KeyQ") { this.host.quit(); return true; }
    if (code === "ArrowUp" || code === "KeyW" || code === "ArrowDown" || code === "KeyS") {
      const n = this.count();
      this.selected = (this.selected + (code === "ArrowUp" || code === "KeyW" ? n - 1 : 1)) % n;
    } else if (code === "Enter" || code === "NumpadEnter" || code === "Space") this.activate();
    return true;
  }
  // Left button up (x, y on the 1200 x 675 canvas).
  click(x, y) {
    if (this.editSensitivity >= 0) { this.editSensitivity = -1; this.editDigits = ""; return; }
    const row = Math.floor((y - this.rowTop()) / this.rowPitch());
    if (x >= 417 && x <= 783 && y >= this.rowTop() && row >= 0 && row < this.count()
        && y < this.rowTop() + row * this.rowPitch() + this.rowHeight()) { this.selected = row; this.activate(); }
  }
  rightClick(x, y) {
    if (this.page !== PAGE.Controls) return;
    const row = Math.floor((y - this.rowTop()) / this.rowPitch());
    if (x >= 417 && x <= 783 && y >= this.rowTop() && this.editable(row)
        && y < this.rowTop() + row * this.rowPitch() + this.rowHeight()) this.beginEdit(row);
  }
  label(row) {
    const s = this.host.settings;
    if (this.page === PAGE.Main) return (this.inviting() ? ["Resume", "Travel", "Settings", "Invite players", "Leave Match"] : ["Resume", "Travel", "Settings", "Leave Match"])[row];
    if (this.page === PAGE.Settings) return ["Video", "Controls", "Audio", "Back"][row];
    if (this.page === PAGE.Travel) {
      const map = this.host.mapId();
      return row === 4 ? "Back" : map === 1 ? ORIGINAL[row] : map === 2 || map === 5 ? ANNEX[row] : map === 6 ? SQUARE[row] : `Base ${row + 1}`;
    }
    if (this.page === PAGE.Video && row === 0) return `Frame cap   ${s.fps} FPS`;
    if (this.page === PAGE.Video && row === 1) return s.fullscreen ? "Display   Fullscreen" : "Display   Windowed";
    if (this.page === PAGE.Controls) {
      if (row === 0) return this.sensitivityLabel(0, "Mouse X", s.mouse_x);
      if (row === 1) return this.sensitivityLabel(1, "Mouse Y", s.mouse_y);
      if (row === 2) return s.invert_x ? "Invert mouse X   On" : "Invert mouse X   Off";
      if (row === 3) return s.invert_y ? "Invert mouse Y   On" : "Invert mouse Y   Off";
      if (row === 4) return `Camera distance   ${this.host.camera() + 1}`;      // the live ones (the wheel moves them)
      if (row === 5) return `Scope view   ${this.host.scopeFov()}`;
      if (row === 6) return this.sensitivityLabel(6, "Scope sensitivity", s.scope_sensitivity);
    }
    if (this.page === PAGE.Audio && row < 3)
      return ["Master volume   ", "Music volume   ", "Effects volume   "][row] + `${[s.master_volume, s.music_volume, s.effects_volume][row]}%`;
    return "Back";
  }
  // Into the HUD (whose body drew nothing: the menu option empties it, as native).
  draw(hud) {
    const hintTop = this.rowTop() + this.count() * this.rowPitch() + 12;
    let ok = hud.fill(0, 0, 1200, 675, 0x050B11, 120) && hud.fill(397, 140, 775, hintTop + 34 + 10, 0x050B11, 232)
      && hud.text(HEADINGS[this.page], 422, 155, 765, 202, 0xFFF1D6, 0, 1);
    for (let row = 0; ok && row < this.count(); ++row) {
      const top = this.rowTop() + row * this.rowPitch();
      if (row === this.selected) ok = hud.fill(405, top + 4, 411, top + this.rowHeight() - 4, 0x5BD9DE);
      ok = ok && hud.text(this.label(row), 422, top, 765, top + this.rowHeight(), row === this.selected ? 0x6FE7EA : 0xF2EFE0, 0, 1);
    }
    return ok && hud.text(this.notice || "Esc Back    Enter Select    Click Select", 410, hintTop, 765, hintTop + 34, 0xFFB455, 0, 0);
  }
}
