// r245: who a match lets in, and how a signed invite is read. The rules are the Mosaic module
// chads-admit (rules/chads-admit.hlir), which the page runs when an answer comes and when the
// connection opens, and the match's worker again before it gives a seat. This file hands it the
// numbers; the signatures are checked in game/signed.js.
import { MosaicInstance } from "./mosaic.js";
import { shipped } from "../game/shipped.js";
const files = await shipped("chads-admit");
const body = new MosaicInstance(files.module, files.meta);
export const INVITE = 1, ANSWER = 2;
export const STEP = { answer: 1, connected: 2, seat: 3 };
const FACTS = ["signedOnly", "inviteSigned", "answerSigned", "signature", "thisInvite", "inTime", "used", "removed", "approved", "sameConnection"];
function ask(words, bytes = null) {
  words.forEach((w, i) => body.data.setBigUint64(8 * i, BigInt(w), true));
  const at = 8 * words.length;
  if (bytes) body.bytes.set(bytes, at);
  const r = body.runLength(at + (bytes ? bytes.length : 0));
  if (r.halt) throw new Error(`admission rules refused (${r.halt})`);
  const o = new DataView(body.bytes.buffer, body.outputBase);
  return Array.from({ length: r.length / 8 }, (_, i) => Number(o.getBigUint64(8 * i, true)));
}
// {status: 0 good, 1 not one, 2 ended; watch, ends, connection (its length), signed (bytes covered)}
export function readEnvelope(kind, bytes, now, late = 0) {
  if (bytes.length > 900) return { status: 1, watch: false, ends: 0, connection: 0, signed: 0 };
  const [status, watch, ends, connection, signed] = ask([1, kind, Math.floor(now), late], bytes);
  return { status, watch: watch === 1, ends, connection, signed };
}
// r246: a name someone gives a key, as it is kept ("" when nothing of it is left)
export function cleanName(text) {
  const bytes = new TextEncoder().encode(String(text).slice(0, 100));      // at most 400 bytes with whole characters
  body.data.setBigUint64(0, 3n, true); body.bytes.set(bytes, 8);
  const r = body.runLength(8 + bytes.length);
  if (r.halt) throw new Error(`admission rules refused (${r.halt})`);
  return new TextDecoder().decode(body.bytes.slice(body.outputBase + 8, body.outputBase + r.length));
}
// 0: yes; else why not (the module's header lists the reasons)
export const admit = (step, facts) => ask([2, step, ...FACTS.map((k) => (facts[k] ? 1 : 0))])[0];
