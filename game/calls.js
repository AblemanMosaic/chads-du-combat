// r247: quick messages and pings on the page: the list of words, what was said, the markers, and
// what a joined player sends. The rules are the Mosaic module chads-talk (engine/talk.js) and the
// drawing is chads-match-text's operation 13 (game/words.js); this file keeps the lists.
import * as talk from "../engine/talk.js";
import { drawTalk } from "./words.js";

const SAID_MS = 7000, MARK_MS = 10000, SEND_MS = 1000, HELLOS = 150;

export class Calls {
  constructor() { this.press = 0; this.reset(); }
  reset() { this.list = 0; this.since = 0; this.said = []; this.marks = []; this.hand = talk.freshHand(); }
  // A key: true when it was taken here. send(word) sends one.
  key(vk, first, allowed, teams, now, send) {
    const r = talk.key(vk, first, this.list, allowed, teams, now, this.since);
    if (r.list && (r.list !== this.list || r.taken)) this.since = now;
    this.list = r.list;
    if (r.word >= 0) send(r.word);
    return r.taken;
  }
  receive(m, now) {
    this.said.push({ ...m, at: now });
    if (this.said.length > 4) this.said.shift();
    if (!m.place) return;
    this.marks = this.marks.filter((x) => x.seat !== m.seat);
    this.marks.push({ ...m, at: now });
    if (this.marks.length > 6) this.marks.shift();
  }
  draw(hud, now, { teams, bots, own, matrix, eye, allowed }) {
    this.said = this.said.filter((m) => now - m.at < SAID_MS);
    this.marks = this.marks.filter((m) => now - m.at < MARK_MS);
    if (this.list && (!allowed || now - this.since > 6000)) this.list = 0;
    const marks = [];
    if (matrix) for (const m of this.marks) {
      if (m.seat === own && m.word >= 2) continue;      // where the sender stands: on oneself it says nothing
      const at = talk.marker(now - m.at, matrix, m.place, eye);
      if (at) marks.push([at.x, at.y, m.word, at.metres, at.opacity]);
    }
    if (!this.list && !this.said.length && !marks.length) return true;
    return drawTalk(hud, this.list, teams, bots, own, this.said.map((m) => [m.seat, m.word, Math.max(0, Math.floor(now - m.at))]), marks);
  }
}

// --- a joined player's side of the wire: the greeting, the ticket, the message being sent --------
const KEY = "chads.tickets.v1";
function tickets() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(list) ? list.filter((x) => x && talk.bytesOf(String(x.m)) && talk.bytesOf(String(x.t))).slice(0, 6) : [];
  } catch { return []; }
}
function keepTicket(m, t) {
  try { localStorage.setItem(KEY, JSON.stringify([{ m, t }, ...tickets().filter((x) => x.m !== m)].slice(0, 6))); } catch { /* not kept */ }
}
export class Greeting {
  constructor() { this.again(); this.press = 0; this.out = null; }
  // r248: the host's beat came: given back with the next line, with the time it was held and how late things are
  beaten(beat, now, late) { this.beat = { beat, at: now, late }; }
  again() { this.welcomed = false; this.lines = 0; this.offer = ""; this.beat = null; }      // a new connection to the host
  // The host's welcome: its match's name and this player's ticket. One kept from before the
  // connection was lost is shown to the host of that very match, and to no other.
  welcome(match, ticket) {
    const m = talk.hexOf(match), t = talk.hexOf(ticket), kept = tickets().find((x) => x.m === m);
    if (kept && kept.t !== t && !this.offer) { this.offer = kept.t; this.lines = 0; return; }
    keepTicket(m, t);
    this.welcomed = true;
  }
  say(word, place, now) { this.out = { word, place, press: ++this.press, until: now + SEND_MS }; }
  // the control line with what else there is to tell the host (an older host reads past it)
  line(text, now) {
    const out = this.out && now < this.out.until ? this.out : null;
    const beat = this.beat; this.beat = null;
    if (!out && !beat && (this.welcomed || this.lines >= HELLOS)) return text;
    ++this.lines;
    return text.slice(0, -2) + talk.moreText({ word: out ? out.word : talk.NONE, press: out ? out.press : 0, place: out ? out.place : null,
                                               ticket: this.welcomed ? "" : this.offer,
                                               beat: beat ? [beat.beat, Math.min(60000, Math.max(0, Math.floor(now - beat.at))), beat.late] : null }) + "}\n";
  }
}
