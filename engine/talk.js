// r247: quick messages and pings, and coming back to a match after a drop. The rules (what each
// key does, how often a message may go, who hears it, the wire's bytes, where a marker is drawn,
// what a returning player gets, when to try the host again) are the sealed Mosaic module
// chads-talk (windows/arena-native/chads-talk.hlir), the one the Windows game runs; this file
// only hands it the numbers. The engine worker imports it, so it is read through game/shipped.js.
import { MosaicInstance } from "./mosaic.js";
import { shipped } from "../game/shipped.js";
const files = await shipped("chads-talk");
const body = new MosaicInstance(files.module, files.meta);
export const talkStats = { runs: 0 };
const bits = new DataView(new ArrayBuffer(8));
const real = (x) => { bits.setFloat64(0, x, true); return bits.getBigUint64(0, true); };
function run(length) {
  const r = body.runLength(length);
  ++talkStats.runs;
  if (r.halt) throw new Error(`talk rules refused (${r.halt})`);
  return new DataView(body.bytes.buffer, body.outputBase, r.length);
}
// words: whole numbers (below zero as two's complement) or BigInts of 64 bits
function ask(...words) {
  const v = body.data;
  words.forEach((x, i) => v.setBigUint64(8 * i, BigInt.asUintN(64, typeof x === "bigint" ? x : BigInt(x)), true));
  return run(8 * words.length);
}
const word = (o, k) => Number(o.getBigUint64(8 * k, true));
const signed = (o, k) => Number(o.getBigInt64(8 * k, true));
const ms = (t) => Math.max(0, Math.floor(t));

export const WORDS = 8, NONE = 99, TICKET = 16;
export const ON_MY_WAY = 8, DROPPED = 9, IS_BACK = 10;      // r248: only the host sends these
// A key went down -> {taken, list (0 closed, else the word lit), word (the message to send, -1 none)}
export function key(vk, first, list, allowed, teams, now, since) {
  const o = ask(1, vk, first ? 1 : 0, list, allowed ? 1 : 0, teams ? 1 : 0, ms(now), ms(since));
  return { taken: word(o, 0) === 1, list: word(o, 1), word: word(o, 2) - 1 };
}
// May a message go now? hand: {left, at, sent}, kept by the caller and changed here.
export const freshHand = () => ({ left: 0, at: 0, sent: 0 });
export function pace(hand, now) {
  const o = ask(2, ms(now), hand.left, hand.at, hand.sent);
  hand.left = word(o, 1); hand.at = word(o, 2);
  if (word(o, 0) !== 1) return false;
  ++hand.sent;
  return true;
}
// Who hears it: null when it does not go out. message: {seat, word, place: [x, y, z] cm or null}
export function hears(teams, humans, m) {
  const p = m.place || [0, 0, 0];
  const o = ask(3, teams ? 1 : 0, m.seat, humans >>> 0, m.word, m.place ? 1 : 0, ...p);
  return word(o, 0) === 1 ? { seats: word(o, 1), message: { ...m, place: word(o, 2) ? m.place : null } } : null;
}
export function pack(m) {
  const o = ask(4, m.seat, m.word, m.place ? 1 : 0, ...(m.place || [0, 0, 0]));
  return new Uint8Array(o.buffer.slice(o.byteOffset, o.byteOffset + o.byteLength));
}
export function welcome(match, ticket) {
  const out = new Uint8Array(1 + 2 * TICKET);
  out[0] = 1; out.set(match, 1); out.set(ticket, 1 + TICKET);
  return out;
}
// A payload of the wire's frame kind 5: {kind 0 unknown | 1 welcome, match, ticket | 2 message | 3 beat, rows}
export function read(payload) {
  if (payload.length > 1000) return { kind: 0 };
  body.data.setBigUint64(0, 5n, true);
  body.bytes.set(payload, 8);
  const o = run(8 + payload.length), kind = word(o, 0);
  if (kind === 1) return { kind, match: payload.slice(1, 1 + TICKET), ticket: payload.slice(1 + TICKET, 1 + 2 * TICKET) };
  if (kind === 3) return { kind, beat: word(o, 1), rows: Array.from({ length: word(o, 2) }, (_, k) => ({ seat: word(o, 3 + 3 * k), delay: word(o, 4 + 3 * k), late: word(o, 5 + 3 * k) })) };
  if (kind !== 2) return { kind: 0 };
  return { kind, seat: word(o, 1), word: word(o, 2), place: word(o, 3) ? [signed(o, 4), signed(o, 5), signed(o, 6)] : null };
}
// A marker on the screen: matrix (the world's clip matrix, 16 floats by rows), the eye in metres.
export function marker(age, matrix, place, eye) {
  const m = [0, 1, 2, 3, 4, 5, 6, 7, 12, 13, 14, 15].map((k) => real(matrix[k]));
  const o = ask(6, ms(age), ...m, ...place, ...[...eye].slice(0, 3).map(real), 0);
  return word(o, 0) === 1 ? { x: word(o, 1), y: word(o, 2), inside: word(o, 3) === 1, metres: word(o, 4), opacity: word(o, 5) } : null;
}
// The way the view looks, and the place `far` metres along it, in centimetres.
export function look(eye, yaw, pitch, far) {
  const o = ask(7, ...[...eye].slice(0, 3).map(real), real(yaw), real(pitch), real(far));
  return { way: [0, 8, 16].map((k) => o.getFloat64(k, true)), place: [signed(o, 3), signed(o, 4), signed(o, 5)] };
}
const half = (t, k) => new DataView(t.buffer, t.byteOffset, TICKET).getBigUint64(8 * k, true);
// Which of the kept tickets this is (-1: none)
export const ticketOf = (ticket, kept) => word(ask(8, half(ticket, 0), half(ticket, 1), ...kept.slice(0, 20).flatMap((t) => [half(t, 0), half(t, 1)])), 0) - 1;
// What a returning player gets: act 0 nothing, 1 they are there, 2 enter the old seat, 3 ask for
// its bot's body, 4 stay here; numbers, rounds: given back.
export function returning(battle, people, bots, seat, old, round, oldRound, away) {
  const o = ask(9, battle ? 1 : 0, people >>> 0, bots >>> 0, seat, old, round >>> 0, oldRound >>> 0, ms(away));
  return { act: word(o, 0), numbers: word(o, 1) === 1, rounds: word(o, 2) === 1 };
}
// The seats to call taken for a newcomer while some are kept for players who dropped.
export const newcomer = (held, kept) => word(ask(10, held >>> 0, kept >>> 0, 0, 0), 0);
// A ticket is shown while another link still holds it: whether that link is lost.
export const linkLost = (quiet) => word(ask(12, ms(quiet)), 0) === 1;
// The host is lost: 0 wait, 1 try it again now, 2 give up.
export const reconnect = (since, tries, refusals, last) => word(ask(11, ms(since), tries, refusals, ms(last)), 0);

// r248: may messages be sent: other people are linked, or a bot is on one's own team.
export const mayCall = (teams, seat, linked, bots) => word(ask(13, teams ? 1 : 0, seat, linked ? 1 : 0, bots >>> 0), 0) === 1;
// A beat came back: the delay (ms). so: the delay before, or -1.
export const delayOf = (now, sent, held, so) => word(ask(14, ms(now), ms(sent), ms(held), so + 1), 0);
export function packBeat(beat, rows) {
  const o = ask(15, beat, rows.length, ...rows.flatMap((r) => [r.seat, r.delay, r.late]));
  return new Uint8Array(o.buffer.slice(o.byteOffset, o.byteOffset + o.byteLength));
}
// Snapshots coming late: at {late (ms so far), share (%)}, kept by the caller and changed here.
export function lateness(at, gap, span) {
  const o = ask(16, Math.min(9e8, ms(gap)), at.late, Math.min(9e8, ms(span)), at.share);
  at.late = word(o, 0); at.share = word(o, 1);
}

export const hexOf = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
export const bytesOf = (text) => (/^[0-9a-f]{32}$/.test(text) ? Uint8Array.from(text.match(/../g), (x) => parseInt(x, 16)) : null);
export const newTicket = () => crypto.getRandomValues(new Uint8Array(TICKET));

// What a player's control line carries besides the controls ("more"), as hosts before r247 ignore:
// [1, word (99 none), press, has a place, x, y, z, ticket in hex or ""], and r248, only to a host that
// sends beats: the beat's number, how long it was held (ms), the player's late share (%).
export const moreText = (m) => `,"more":[1,${m.word},${m.press},${m.place ? 1 : 0},${(m.place || [0, 0, 0]).join(",")},"${m.ticket || ""}"${m.beat ? "," + m.beat.join(",") : ""}]`;
export function moreOf(line) {
  if (!line.includes('"more"')) return null;
  let more;
  try { more = JSON.parse(line).more; } catch { return null; }
  if (!Array.isArray(more) || more.length < 8 || more[0] !== 1) return null;
  const whole = (x, most) => Number.isInteger(x) && x >= -most && x <= most;
  if (!whole(more[1], 99) || more[1] < 0 || !whole(more[2], 0x7fffffff) || more[2] < 0 || ![4, 5, 6].every((k) => whole(more[k], 1e8)) || typeof more[7] !== "string") return null;
  return { word: more[1], press: more[2], place: more[3] === 1 ? [more[4], more[5], more[6]] : null, ticket: bytesOf(more[7]),
           beat: more.length >= 11 && whole(more[8], 0x7fffffff) && more[8] > 0 && whole(more[9], 60000) && more[9] >= 0 && whole(more[10], 100) && more[10] >= 0 ? [more[8], more[9], more[10]] : null };
}
