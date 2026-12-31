// r232: the player's own progress. The rules (totals, the last 20 matches, which looks are
// earned, the look chosen) are the sealed Mosaic module chads-profile
// (windows/arena-native/chads-profile.hlir), the one the Windows game runs; this file only stores
// the profile's 144 words in localStorage and hands the module its numbers.
import { MosaicInstance } from "../engine/mosaic.js";
import { shipped } from "./shipped.js";
export const WORDS = 144, LOOKS = 15, HISTORY = 20;
const KEY = "chads-du-combat.profile";
const files = await shipped("chads-profile");
const rules = new MosaicInstance(files.module, files.meta);
export const profileStats = { runs: 0 };

// words: an array of 144 non-negative integers (or null for a new profile). args: up to 19.
function ask(command, words, args = []) {
  const v = rules.data;
  for (let i = 0; i < 164; ++i) v.setBigUint64(8 * i, 0n, true);
  v.setBigUint64(0, BigInt(command), true);
  if (words) for (let i = 0; i < WORDS; ++i) v.setBigUint64(8 * (1 + i), BigInt(Math.max(0, Math.floor(Number(words[i]) || 0))), true);
  args.forEach((x, i) => v.setBigUint64(8 * (145 + i), BigInt(Math.max(0, Math.floor(Number(x) || 0))), true));
  const r = rules.runLength(1312);
  ++profileStats.runs;
  if (r.halt) throw new Error(`profile rules refused (${r.halt})`);
  const o = rules.data, at = rules.outputBase, out = [];
  for (let i = 0; i < r.length / 8; ++i) out.push(Number(o.getBigUint64(at + 8 * i, true)));
  return out;
}
// A stored profile made valid (null, or anything unreadable, gives a new one).
export const valid = (words) => ask(4, Array.isArray(words) && words.length === WORDS ? words : null);
// match: {when, map, rules, kills, deaths, shots, hits, damage, streak, longestCm, weapons[6], captures, seconds, ended}
// ended: 0 lost, 1 won, 2 left early. rules: 0 free for all, 1 teams, 2 capture the flag, +4 low gravity.
export function addMatch(words, m) {
  const w = m.weapons || [];
  return ask(1, words, [m.when, m.map, m.rules, m.kills, m.deaths, m.shots, m.hits, m.damage, m.streak, m.longestCm,
                        w[0], w[1], w[2], w[3], w[4], w[5], m.captures, m.seconds, m.ended]);
}
// {open (how many looks), mask, level, next (the first look still locked; 15: none)}
export function earned(words) { const [open, mask, level, next] = ask(2, words); return { open, mask, level, next }; }
// r235: one more of a medal (0 double kill, 1 triple, 2 multi, 3 killing spree, 4 rampage, 5 hill
// defended, 6 flag saver), saved at once
export const withMedal = (words, medal) => ask(5, words, [medal]);
export function addMedal(medal) { try { save(withMedal(load(), medal)); } catch { /* a failed save never disturbs a match */ } }
// The medals in a profile's words 20..23 (two counts to a word, 32 bits each)
export function medals(words) {
  const out = [];
  for (let k = 0; k < 7; ++k) { const w = BigInt(words[20 + (k >> 1)] || 0); out.push(Number((w >> BigInt(32 * (k & 1))) & 0xffffffffn)); }
  return out;
}
// way: 1 the next open look, 2 the one before.
export const changeLook = (words, way) => ask(3, words, [way]);
// The profile as named numbers, for a screen.
export function view(words) {
  const history = [];
  for (let i = 0; i < Math.min(words[19], HISTORY); ++i) {
    const at = 24 + 6 * i;
    history.push({ when: words[at], map: words[at + 1], rules: words[at + 2], kills: words[at + 3], deaths: words[at + 4], ended: words[at + 5] });
  }
  return { matches: words[1], wins: words[2], kills: words[3], deaths: words[4], shots: words[5], hits: words[6], damage: words[7],
           streak: words[8], longestCm: words[9], weapons: words.slice(10, 16), look: words[16], captures: words[17], seconds: words[18], history };
}

// r240: the weapons record beside the profile: kills, shots and hits by weapon slot
// (0..4 the guns, 5 a vehicle, 6 the Shard Cannon, 7 the Gel Launcher), r250: then the Energy
// Katana's (slot 8) three, 27 words; a record of 24 kept before r250 reads with zeros there.
// Commands 6 and 7 of the module (an input of 1744 bytes).  match: 27 more to add, or null to read
// the record made valid.
export const WEAPON_WORDS = 27, WEAPON_SLOTS = 9;
// where slot k's kills (kind 0), shots (1) or hits (2) are
export const weaponAt = (kind, k) => (k < 8 ? 8 * kind + k : 24 + kind);
const WEAPONS_KEY = "chads-du-combat.weapons";
export function weaponsAnswer(stored, match = null) {
  const v = rules.data;
  for (let i = 0; i < 218; ++i) v.setBigUint64(8 * i, 0n, true);
  v.setBigUint64(0, match ? 6n : 7n, true);
  const put = (at, list) => { for (let i = 0; i < WEAPON_WORDS; ++i) v.setBigUint64(8 * (at + i), BigInt(Math.max(0, Math.floor(Number(list && list[i]) || 0))), true); };
  put(164, stored); if (match) put(191, match);
  const r = rules.runLength(1744);
  ++profileStats.runs;
  if (r.halt || r.length !== 216) throw new Error(`weapons record refused (${r.halt})`);
  const o = rules.data, at = rules.outputBase, out = [];
  for (let i = 0; i < WEAPON_WORDS; ++i) out.push(Number(o.getBigUint64(at + 8 * i, true)));
  return out;
}
export function loadWeapons() {
  let body = null;
  try { body = JSON.parse(localStorage.getItem(WEAPONS_KEY) || "null"); } catch { body = null; }
  const ok = Array.isArray(body) && (body.length === WEAPON_WORDS || body.length === 24) && body.every((x) => Number.isSafeInteger(x) && x >= 0);
  return weaponsAnswer(ok ? body : null);
}
export function saveWeapons(words) { try { localStorage.setItem(WEAPONS_KEY, JSON.stringify(words)); return true; } catch { return false; } }

export function load() {
  let body = null;
  try { body = JSON.parse(localStorage.getItem(KEY) || "null"); } catch { body = null; }
  const ok = Array.isArray(body) && body.length === WORDS && body.every((x) => Number.isSafeInteger(x) && x >= 0);
  return valid(ok ? body : null);
}
// A failed save must never disturb a match: storage errors are swallowed.
export function save(words) { try { localStorage.setItem(KEY, JSON.stringify(words)); return true; } catch { return false; } }
