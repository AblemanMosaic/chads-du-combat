// r245: signed invites. This browser has a key of its own (Ed25519, made by the browser, kept in
// its IndexedDB and never readable, not even by this page). A host can sign an invite with it, and
// the player who accepts signs the answer, so each side sees the other's key and knows the
// connection is with that key's holder: the signature covers the WebRTC certificate fingerprint.
// What a key shows is "the same browser as before", nothing about who is sitting at it, and it is
// not a MosaicID. Another kind of signer needs only signer() below to change.
//
// The bytes and every yes or no are the Mosaic module chads-admit's (engine/admit.js). Declared
// platform parts here: WebCrypto (Ed25519, SHA-256, random bytes), IndexedDB, localStorage.
import { readEnvelope, admit, cleanName, INVITE, ANSWER, STEP } from "../engine/admit.js";
import { codeFromText, codeBytes, codeOf, codeText } from "./lan.js";
import { say, P } from "./uitext.js";

export const INVITE_SECONDS = 1800;
const LATE = 120;                          // a joining player's clock may be this much ahead
const PREFIX = { [INVITE]: "CDCS1-", [ANSWER]: "CDCT1-" };
const HEADING = new TextEncoder().encode("Chads.SignedInvite.v1\0");
const now = () => Math.floor(Date.now() / 1000);
const join = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const digest = async (bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
export const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
export const isSigned = (text) => /^CDC[ST]1-/.test(codeFromText(text));

// --- this browser's key --------------------------------------------------------------------------
function database() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("chads-browser-key", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("key");
    r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); r.onblocked = () => reject(new Error("blocked"));
  });
}
const request = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
async function load() {
  let made;
  try { made = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]); }
  catch { throw new Error(say(P.signed_unsupported)); }
  let pair = made, kept = false;
  try {
    const db = await database();
    // add() refuses when another tab stored one first: whatever is stored is the key
    const t = db.transaction("key", "readwrite"), store = t.objectStore("key");
    const old = await request(store.get("signing"));
    if (old) pair = old; else await request(store.add(made, "signing"));
    db.close(); kept = true;
  } catch { /* no storage here: a key for this page only */ }
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { key: raw, kept, name: await nameOf(raw), sign: async (bytes) => new Uint8Array(await crypto.subtle.sign("Ed25519", pair.privateKey, bytes)) };
}
let own = null;
export function signer() { if (!own) { own = load(); own.catch(() => { own = null; }); } return own; }
// What people read out to each other: 60 bits of the key's SHA-256, "K7QF-2M9D-XW3C".
export async function nameOf(key) {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", h = await digest(key);
  let bits = 0n; for (let i = 0; i < 8; ++i) bits = (bits << 8n) | BigInt(h[i]);
  let out = ""; for (let i = 0; i < 12; ++i) out += (i && i % 4 === 0 ? "-" : "") + letters[Number((bits >> BigInt(59 - 5 * i)) & 31n)];
  return out;
}

// --- keys played with before: the last time, on this browser only ---------------------------------
const SEEN = "chads-seen-keys", SEEN_MOST = 64;
const seenKeys = () => { try { const o = JSON.parse(localStorage.getItem(SEEN) || "{}"); return o && typeof o === "object" ? o : {}; } catch { return {}; } };
export const lastSeen = (key) => { const t = seenKeys()[hex(key)]; return Number.isFinite(t) ? t : 0; };
export function remember(key) {
  const all = Object.entries({ ...seenKeys(), [hex(key)]: now() }).filter((e) => Number.isFinite(e[1])).sort((a, b) => b[1] - a[1]).slice(0, SEEN_MOST);
  try { localStorage.setItem(SEEN, JSON.stringify(Object.fromEntries(all))); } catch { /* no storage */ }
}
export const seenText = (key) => { const t = lastSeen(key); return t ? say(P.signed_seen, new Date(t * 1000).toLocaleDateString()) : say(P.signed_new); };

// --- r246: the names this player gives keys, on this browser only ---------------------------------
const FRIENDS = "chads-friends", KEY = /^[0-9a-f]{64}$/;
const friendNames = () => { try { const o = JSON.parse(localStorage.getItem(FRIENDS) || "{}"); return new Map(Object.entries(o && typeof o === "object" ? o : {}).filter(([k, v]) => KEY.test(k) && typeof v === "string" && v)); } catch { return new Map(); } };
export const friendOf = (keyHex) => friendNames().get(keyHex) || "";
// Returns the name as it is kept ("" takes the name away); throws when another key has it.
export function nameFriend(keyHex, text) {
  const all = friendNames(), name = cleanName(text);
  if (name && [...all].some(([k, v]) => k !== keyHex && v.toLowerCase() === name.toLowerCase())) throw new Error(say(P.friend_taken, name));
  if (name) all.set(keyHex, name); else all.delete(keyHex);
  try { localStorage.setItem(FRIENDS, JSON.stringify(Object.fromEntries(all))); } catch { throw new Error(say(P.friend_not_kept)); }
  return name;
}
export function forget(keyHex) {
  nameFriend(keyHex, "");
  const all = seenKeys(); delete all[keyHex];
  try { localStorage.setItem(SEEN, JSON.stringify(all)); } catch { /* no storage */ }
}
// Everyone this browser knows: the named first, then the last played with.
export async function known() {
  const names = friendNames(), seen = seenKeys(), out = [];
  for (const k of new Set([...names.keys(), ...Object.keys(seen).filter((x) => KEY.test(x))])) {
    const bytes = Uint8Array.from(k.match(/../g), (x) => parseInt(x, 16));
    out.push({ key: k, code: await nameOf(bytes), name: names.get(k) || "", seen: seenText(bytes), at: Number(seen[k]) || 0 });
  }
  return out.sort((a, b) => (b.name ? 1 : 0) - (a.name ? 1 : 0) || a.name.localeCompare(b.name) || b.at - a.at);
}

// --- the envelopes ---------------------------------------------------------------------------------
async function seal(kind, watch, ends, once, connection, answered, by) {
  const head = new Uint8Array(8); head[0] = 1; head[1] = kind; head[2] = watch ? 1 : 0;
  new DataView(head.buffer).setUint32(4, ends, true);
  const covered = join(head, once, by.key, connection);
  const bytes = join(covered, await by.sign(join(HEADING, answered, covered)));
  return { bytes, code: PREFIX[kind] + codeText(bytes), hash: await digest(bytes) };
}
async function open(kind, text, late) {
  const code = codeFromText(text);
  let bytes = null;
  try { if (code.startsWith(PREFIX[kind])) bytes = codeBytes(code.slice(PREFIX[kind].length)); } catch { /* not base64 */ }
  if (!bytes) throw new Error(say(P.that_is_not_an_invite));
  const e = readEnvelope(kind, bytes, now(), late);
  if (e.status === 1) throw new Error(say(P.the_code_is_damaged));
  return { ...e, once: bytes.slice(8, 24), key: bytes.slice(24, 56), plain: bytes.slice(56, 56 + e.connection), covered: bytes.slice(0, e.signed), signature: bytes.slice(e.signed), hash: await digest(bytes) };
}
async function holds(e, answered) {
  try {
    const key = await crypto.subtle.importKey("raw", e.key, "Ed25519", false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, e.signature, join(HEADING, answered, e.covered));
  } catch { return false; }
}
const NONE = new Uint8Array(32);

// The host: an ordinary code signed twice, to play and to watch; which one was answered says which.
export async function signInvite(code) {
  const by = await signer(), ends = now() + INVITE_SECONDS, once = crypto.getRandomValues(new Uint8Array(16)), connection = codeBytes(code.slice(6));
  const play = await seal(INVITE, false, ends, once, connection, NONE, by), watch = await seal(INVITE, true, ends, once, connection, NONE, by);
  return { ends, once, play, watch };
}
// The joining player: what the invite says, once its signature holds. Nothing has been connected yet.
export async function readInvite(text) {
  const e = await open(INVITE, text, LATE);
  if (e.status === 2) throw new Error(say(P.signed_ended));
  if (!(await holds(e, NONE))) throw new Error(say(P.signed_bad_signature));
  return { ...e, name: await nameOf(e.key), code: codeOf("offer", e.plain) };
}
export async function signAnswer(invite, code) {
  return (await seal(ANSWER, invite.watch, invite.ends, invite.once, codeBytes(code.slice(6)), invite.hash, await signer())).code;
}

// --- the host's door --------------------------------------------------------------------------------
const WHY = { 1: P.signed_only, 2: P.signed_mixed, 3: P.signed_bad_signature, 4: P.signed_other_invite, 5: P.signed_removed, 6: P.signed_ended, 7: P.signed_used, 8: P.signed_not_approved, 9: P.signed_other_channel };
export const whyText = (why) => say(WHY[why] || P.signed_only);
// Every answer comes through here, signed or not. match: {signed, removed (Set of keys)}; invite: a
// lan.js Invite; asks(who) shows the person to the host and resolves true or false. Returns the
// ordinary answer code of the bytes that were checked; sets invite.facts, invite.who, invite.watch.
export async function checkAnswer(match, invite, text, asks) {
  const facts = { signedOnly: match.signed, inviteSigned: !!invite.signed, answerSigned: isSigned(text) };
  let e = null;
  if (facts.answerSigned) e = await open(ANSWER, text, LATE);
  if (e && invite.signed) {
    const to = e.watch ? invite.signed.watch : invite.signed.play;
    facts.thisInvite = same(e.once, invite.signed.once);
    facts.signature = facts.thisInvite && await holds(e, to.hash);
  }
  // asked twice: before the host is shown anyone, and again after the time that took them
  const may = () => {
    facts.signedOnly = match.signed;
    facts.used = invite.state !== "waiting";
    facts.inTime = !invite.signed || now() <= invite.signed.ends;
    facts.removed = !!e && match.removed.has(hex(e.key));
    const why = admit(STEP.answer, facts);
    if (why) throw new Error(whyText(why));
  };
  may();
  if (!e) { invite.facts = facts; return text; }
  const who = { key: hex(e.key), friend: friendOf(hex(e.key)), name: await nameOf(e.key), seen: seenText(e.key), watch: e.watch };
  facts.approved = await asks(who) === true;
  if (!facts.approved) throw new Error(say(P.signed_refused, who.name));
  may();
  remember(e.key);
  invite.facts = facts; invite.who = who; invite.watch = e.watch;
  return codeOf("answer", e.plain);
}
// The connection opened: 0, or why it is ended before a byte is sent.
export function checkOpened(match, invite) {
  const f = invite.facts || {};                            // no answer was taken: nothing is claimed
  f.inviteSigned = !!invite.signed; f.signedOnly = match.signed;
  f.removed = !!invite.who && match.removed.has(invite.who.key);
  f.sameConnection = invite.link.kind === "webrtc";        // not the same-device channel
  invite.facts = f;
  return admit(STEP.connected, f);
}
