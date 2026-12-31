// r220: the page's words outside the match's HUD. The title screen, the Esc menu, the LAN screens,
// the contacts and the status lines are written by the Mosaic PLATFORM module chads-ui-text
// (platform/chads-ui-text.hlir, from build/gen_ui_text.py and build/ui-phrases.json). It hands
// each line to this file's one platform function, say(slot, bytes), through its generated binding
// layer. This file packs the numbers and text arguments in and returns the line; it makes no
// words. The JavaScript it replaces is tools/reference/ui_text_r219.js.
import { MosaicInstance } from "../engine/mosaic.js";
import { instantiate } from "../engine/chads-ui-text.bindings.js";
import { shipped } from "./shipped.js";
export { P } from "./phrase-ids.js";

const files = await shipped("chads-ui-text");
const fromUtf8 = new TextDecoder(), utf8 = new TextEncoder(), line = new Uint8Array(2560);
let said = "";
const platform = instantiate(files.module, {
  say: (slot, bytes, cells) => {                       // cells: tx_buf, one byte in each 8-byte record
    for (let k = 0; k < bytes; ++k) line[k] = cells[8 * k];
    said = fromUtf8.decode(line.subarray(0, bytes));
  },
}, { reads: "view" });
const body = new MosaicInstance(files.module, files.meta, platform.exports);
export const uiStats = { runs: 0, refused: 0 };
const SIZE = 1776, TEXT = 240, ROOM = 512;

// One run: the operation, a, b, the values (whole numbers; true is 1) and up to three texts.
function run(op, a, b, values, texts) {
  const d = body.data;
  body.bytes.fill(0, 0, SIZE);
  d.setBigUint64(0, BigInt(op), true); d.setBigUint64(8, BigInt(a), true); d.setBigUint64(16, BigInt(b), true);
  for (let k = 0; k < values.length; ++k) d.setBigUint64(24 + 8 * k, BigInt(Math.trunc(Number(values[k])) >>> 0), true);
  for (let j = 0; j < texts.length; ++j) {
    let t = utf8.encode(String(texts[j]));
    if (t.length > ROOM) { let end = ROOM; while (end > 0 && (t[end] & 0xC0) === 0x80) --end; t = t.subarray(0, end); }
    d.setBigUint64(216 + 8 * j, BigInt(t.length), true);
    body.bytes.set(t, TEXT + ROOM * j);
  }
  said = "";
  const r = body.runLength(SIZE);
  ++uiStats.runs;
  if (r.halt) { ++uiStats.refused; return ""; }
  return said;
}

// A phrase by its number (phrase-ids.js), its text arguments in order. A phrase without
// arguments is asked for once.
const fixed = new Map();
export function say(id, ...args) {
  if (args.length) return run(1, id, 0, [], args);
  let text = fixed.get(id);
  if (text === undefined) { text = run(1, id, 0, [], []); fixed.set(id, text); }
  return text;
}

// The values a menu row is written from: v[2..13] the settings (s, with the camera distance and
// scope view to show), v[14] the row being typed plus one, v[15] the cursor shows.
function rowValues(s, camera, scope, editRow, cursor) {
  const v = new Array(24).fill(0);
  v[2] = s.fps; v[3] = s.fullscreen ? 1 : 0; v[4] = s.mouse_x; v[5] = s.mouse_y; v[6] = s.invert_x ? 1 : 0; v[7] = s.invert_y ? 1 : 0;
  v[8] = camera + 1; v[9] = scope; v[10] = s.scope_sensitivity; v[11] = s.master_volume; v[12] = s.music_volume; v[13] = s.effects_volume;
  v[14] = editRow + 1; v[15] = cursor ? 1 : 0;
  return v;
}
// The Esc menu: a row (state: { inviting, map, settings, camera, scope, editRow, digits, cursor }) and a heading.
export function escRow(page, row, state) {
  const v = rowValues(state.settings, state.camera, state.scope, state.editRow, state.cursor);
  v[0] = state.inviting ? 1 : 0; v[1] = state.map;
  // r241: the Video page's field of view, team colours and sound indicator
  v[16] = state.settings.view_fov ?? 65; v[17] = state.settings.colour_blind ? 1 : 0; v[18] = state.settings.sound_indicator ? 1 : 0;
  v[19] = state.settings.graphics ?? 0;      // r251
  return run(2, page, row, v, [state.digits]);
}
export const escHeading = (page) => run(3, page, 0, [], []);
// The title screen: a row (state as escRow's, with { count, battleMap, teams, bots, skill, watch,
// hostMap, enemies, label }) and a panel's heading (part 0), subtitle (1) or hint (2).
export function titleRow(kind, row, state) {
  const v = rowValues(state.settings, state.settings.camera, state.settings.scope_fov, state.editRow, state.cursor);
  v[16] = state.count; v[17] = state.battleMap; v[18] = state.mode ?? (state.teams ? 1 : 0); v[19] = state.bots; v[20] = state.skill;
  v[21] = (state.watch ? 1 : 0) + 2 * (state.styles | 0); v[22] = state.hostMap; v[23] = state.enemies ? 1 : 0;
  return run(4, kind, row, v, [kind === 3 ? state.label : state.digits]);
}
export const titlePart = (kind, part, replays = 0) => run(5, kind, part, [replays], []);
// what: 0 joined, 1 multiplayer, 2 bot battle; map 10 and up reads "Arena".
export const replayWords = (month, day, hours, minutes, what, map, seconds) => run(6, 0, 0, [month, day, hours, minutes, what, map, seconds], []);
export const loadingWords = (whole, millis) => run(7, 0, 0, [whole, millis], []);
// A contact: set 0 the Annex, 1 the Annex after Chapter 1, 2 Town; part 0 name and role, 1 the
// prompt to talk, 2 their line.
export const contactWords = (set, who, part) => run(8, set, who, [part], []);
