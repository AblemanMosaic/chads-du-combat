// The match's Esc menu (arena-native-smoke.cpp WindowInput: menu_count, menu_activate, the keys
// and clicks of arena_window_proc while paused, and the menu drawing of interactive_loop).
// r221: the menu is the Mosaic PLATFORM module chads-menu (platform/chads-menu.hlir, from
// build/gen_menu.py): its pages and rows, what a key, a click or a typed digit does, how each
// setting steps, its words and its drawing. This file keeps the menu's state between runs, turns
// a key event into the module's numbers, and carries out the module's four platform calls:
// hud_fill and hud_text (drawing into the HUD), setting (a setting takes a value) and ask (resume,
// leave, invite, travel, save, apply). The JavaScript it replaces is tools/reference/menu_r219.js.
import * as video from "./settings.js";
import { MosaicInstance } from "../engine/mosaic.js";
import { instantiate } from "../engine/chads-menu.bindings.js";
import { shipped } from "./shipped.js";
import { CODE_VK, binds } from "./controls.js";

export const PAGE = { Main: 0, Travel: 1, Settings: 2, Video: 3, Controls: 4, Audio: 5, Keys: 6 };   // r237: KEYS
export const NOTICE = { none: 0, alive: 6, occupied: 7 };
const KEYS = { Enter: 1, NumpadEnter: 1, Escape: 2, Backspace: 3, KeyQ: 4, ArrowUp: 5, KeyW: 5, ArrowDown: 6, KeyS: 6, Space: 7 };
const SETTINGS = ["fps", "fullscreen", "mouse_x", "mouse_y", "invert_x", "invert_y", "camera", "scope_fov", "scope_sensitivity",
                  "master_volume", "music_volume", "effects_volume", "view_fov", "colour_blind", "sound_indicator", "graphics"];   // r241; r251: graphics
const TRUTHS = new Set(["fullscreen", "invert_x", "invert_y", "colour_blind", "sound_indicator"]);
const CHANGES = [null, "controls", "fps", "fullscreen", "camera", "scope", "audio", "fov", "palette", "sound", "graphics"];
const SIZE = 1904, MENU = 222 * 8;

const files = await shipped("chads-menu");
const fromUtf8 = new TextDecoder(), line = new Uint8Array(2560);
let active = null;                                   // the menu whose run is in progress
const platform = instantiate(files.module, {
  hud_fill: (x, y, right, low, paint) => { active.hud.fill(x, y, right, low, paint % 16777216, Math.floor(paint / 16777216)); },
  hud_text: (x, y, right, low, look, cells) => {     // cells: tx_buf, one byte in each 8-byte record
    const bytes = Math.floor(look / 4294967296), low32 = look % 4294967296;
    for (let k = 0; k < bytes; ++k) line[k] = cells[8 * k];
    active.hud.text(fromUtf8.decode(line.subarray(0, bytes)), x, y, right, low, low32 % 16777216, Math.floor(low32 / 33554432) % 4, Math.floor(low32 / 16777216) % 2);
  },
  setting: (which, value) => { const key = SETTINGS[which]; active.host.settings[key] = TRUTHS.has(key) ? value === 1 : value; },
  ask: (what, value) => {
    const host = active.host;
    if (what === 4) return host.travel(value) ? 1 : 0;
    if (what === 5) return video.save(host.settings) ? 1 : 0;
    if (what === 7) return 1;          // the display: a page changes it when the setting is applied
    if (what === 8) return binds.set(Math.floor(value / 256), value % 256);   // r237: a key binding
    if (what === 9) return binds.defaults();
    // The rest may open or close screens: done when the module's run has returned.
    active.after.push(what === 1 ? () => host.resume() : what === 2 ? () => host.quit() : what === 3 ? () => host.invite() : () => host.apply(CHANGES[value]));
    return 0;
  },
}, { reads: "view" });
const body = new MosaicInstance(files.module, files.meta, platform.exports);
export const menuStats = { runs: 0, refused: 0 };

export class MatchMenu {
  // host: { settings, apply(changed), resume(), quit(), travel(to) -> bool, mapId(), replay(), camera(), scopeFov(),
  //         invite() (optional: a LAN host's invite screen), lanHost() -> bool }
  constructor(host) { this.host = host; this.page = PAGE.Main; this.selected = 0; this.noticeCode = 0; this.editSensitivity = -1; this.editDigits = ""; this.hud = null; this.after = []; }
  inviting() { return !!(this.host.lanHost && this.host.lanHost()); }
  // One run of the module: op 1 open, 2 a key, 3 a click, 4 a right click, 5 draw.
  run(op, key = 0, first = 0, ch = 0, x = 0, y = 0, vk = 0) {
    const d = body.data, s = this.host.settings, word = (k, v) => d.setBigUint64(8 * k, BigInt(v), true);
    body.bytes.fill(0, 0, SIZE);
    word(3, this.inviting() ? 1 : 0); word(4, this.host.mapId()); word(5, s.fps); word(6, s.fullscreen ? 1 : 0); word(7, s.mouse_x); word(8, s.mouse_y);
    word(9, s.invert_x ? 1 : 0); word(10, s.invert_y ? 1 : 0); word(11, this.host.camera() + 1); word(12, this.host.scopeFov());
    word(13, s.scope_sensitivity); word(14, s.master_volume); word(15, s.music_volume); word(16, s.effects_volume);
    word(17, this.editSensitivity + 1); word(18, Math.floor(performance.now() / 500) % 2 === 0 ? 1 : 0);
    word(19, s.view_fov); word(20, s.colour_blind ? 1 : 0); word(21, s.sound_indicator ? 1 : 0);      // r241: the Video page's new rows
    word(22, s.graphics);      // r251: 0 New, 1 Simple, 2 Classic
    word(27, this.editDigits.length);
    for (let k = 0; k < this.editDigits.length; ++k) body.bytes[240 + k] = this.editDigits.charCodeAt(k);
    const m = (k, v) => d.setBigUint64(MENU + 8 * k, BigInt(v), true);
    m(0, op); m(1, key); m(2, first ? 1 : 0); m(3, ch); m(4, this.page); m(5, this.selected); m(6, this.noticeCode); m(7, this.host.replay() ? 1 : 0);
    d.setFloat64(MENU + 64, x, true); d.setFloat64(MENU + 72, y, true); m(10, s.camera); m(11, s.scope_fov);
    // r237: the keys (a byte each from word 12; r238: ten) and the key's virtual key
    for (let i = 0; i < 10; ++i) body.bytes[MENU + 96 + i] = binds.keys[i];
    m(14, vk);
    active = this; this.after = [];
    const r = body.runLength(SIZE);
    active = null;
    ++menuStats.runs;
    if (r.halt) { ++menuStats.refused; return false; }
    const out = (k) => Number(d.getBigUint64(body.outputBase + 8 * k, true));
    this.page = out(0); this.selected = out(1); this.editSensitivity = out(2) - 1; this.noticeCode = out(3);
    let digits = "";
    for (let k = 0; k < out(4); ++k) digits += String.fromCharCode(out(5 + k));
    this.editDigits = digits;
    const after = this.after; this.after = [];
    for (const f of after) f();
    return true;
  }
  open() { this.run(1); }
  // A key while paused; true when the menu took it.
  key(code, key, first) { this.run(2, KEYS[code] || 0, first, key.length === 1 ? key.charCodeAt(0) : 0, 0, 0, CODE_VK[code] || 0); return true; }
  // Left button up (x, y on the 1200 x 675 canvas).
  click(x, y) { this.run(3, 0, 0, 0, x, y); }
  rightClick(x, y) { this.run(4, 0, 0, 0, x, y); }
  // Into the HUD (whose body drew nothing: the menu option empties it, as native).
  draw(hud) { this.hud = hud; const ok = this.run(5); this.hud = null; return ok; }
}
