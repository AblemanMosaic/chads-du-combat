// LAN play between browsers: the native game's TCP link (arena-net-native.cpp) as a WebRTC data
// channel, ordered and reliable as TCP is, so every snapshot can be coded against the last one the
// player received, exactly as native does.
//
// A static page has no server, so the two pages meet by codes: the host makes an invite code (its
// WebRTC offer, made small), the joining player pastes it and gets an answer code back, which the
// host pastes. No signalling server and no relay (TURN) is used. A public STUN server (Cloudflare,
// ICE below) tells each browser its public address, so the codes also work across the internet for
// most home connections; strict networks (some mobile carriers, offices) cannot connect directly.
// r209: the codes also travel as links (inviteLink / answerLink): the code sits after the # of the
// page's own address, which browsers never send to the web server.
// r232: a watch link (watchLink: #watch=<the same invite code>) lets one person watch the match:
// the host keeps that connection among its Watchers (below), outside the match's players.
//
// Same-device test: a host tab and a joining tab of this browser on this machine swap the codes
// by themselves over a BroadcastChannel; if WebRTC still cannot connect there, the two tabs carry
// the same messages over the BroadcastChannel instead (same bytes, same order).
//
// Messages: host -> player, native frames (0xC7, kind, 16-bit length, payload) as binary
// messages; player -> host, the native control lines (text).
const CODE_PREFIX = { offer: "CDCI1", answer: "CDCA1" };
const SAME_DEVICE = "chads-du-combat.lan";
import { say, P } from "./uitext.js";
export const STUN_SERVER = "stun:stun.cloudflare.com:3478";
const ICE = { iceServers: [{ urls: STUN_SERVER }] };

// --- links: the same codes, after the # of this page's address ----------------------------------
const pageAddress = () => location.origin + location.pathname;
export const inviteLink = (code) => `${pageAddress()}#join=${code}`;
export const answerLink = (code) => `${pageAddress()}#answer=${code}`;
export const watchLink = (code) => `${pageAddress()}#watch=${code}`;          // r232
// r232: whether what was pasted or opened is a watch link (a bare code never is).
export const isWatchLink = (text) => /#watch=[A-Za-z0-9_-]/.test(String(text || "").replace(/\s+/g, ""));
// What was pasted or opened: a bare code, or a link that carries one.
export function codeFromText(text) {
  const t = String(text || "").replace(/\s+/g, "");
  const m = /#(?:join|answer|watch)=([A-Za-z0-9_-]+)/.exec(t);
  return m ? m[1] : t;
}
// An answer link opens in a new tab, not in the tab that hosts: hand the code to the hosting tab of
// this browser. Resolves true when a host took it.
export function forwardAnswer(code, ms = 2500) {
  return new Promise((resolve) => {
    const bc = new BroadcastChannel(SAME_DEVICE);
    const done = (ok) => { clearTimeout(timer); clearInterval(again); bc.close(); resolve(ok); };
    const timer = setTimeout(() => done(false), ms);
    bc.onmessage = (e) => { if (e.data && e.data.t === "answer-link-ok" && e.data.code === code) done(true); };
    const post = () => bc.postMessage({ t: "answer-link", code });
    const again = setInterval(post, 400);
    post();
  });
}
const b64 = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

// r245: a code's bytes, for signed invites (game/signed.js): the text after "CDC?1-", and back.
export const codeText = (bytes) => b64(bytes);
export const codeBytes = (text) => unb64(text);
export const codeOf = (kind, bytes) => CODE_PREFIX[kind] + "-" + b64(bytes);

// --- the codes: an SDP reduced to what a data channel on a LAN needs --------------------------
export function encodeDescription(kind, sdp) {
  const line = (k) => { const m = sdp.match(new RegExp(`^a=${k}:(.*)$`, "m")); return m ? m[1].trim() : null; };
  const ufrag = line("ice-ufrag"), pwd = line("ice-pwd"), fp = line("fingerprint");
  if (!ufrag || !pwd || !fp || !/^sha-256 /i.test(fp)) throw new Error(say(P.this_browser_s_offer_has));
  const bytes = [kind === "offer" ? 1 : 2];
  const text = (s) => { if (s.length > 255) throw new Error(say(P.ice_field_too_long)); bytes.push(s.length, ...[...s].map((c) => c.charCodeAt(0))); };
  text(ufrag); text(pwd);
  const hexes = fp.split(" ")[1].split(":");
  if (hexes.length !== 32) throw new Error(say(P.fingerprint_length));
  for (const h of hexes) bytes.push(parseInt(h, 16));
  const cands = [];
  for (const m of sdp.matchAll(/^a=candidate:(\S+) (\d) (\S+) (\d+) (\S+) (\d+) typ (\S+)/gm)) {
    const [, , component, proto, priority, address, port, type] = m;
    if (component !== "1" || proto.toLowerCase() !== "udp" || (type !== "host" && type !== "srflx")) continue;
    let kindByte, addr;
    // kind 0: this machine's IPv4; kind 2 (r209): its public IPv4 as the STUN server saw it.
    if (/^\d+\.\d+\.\d+\.\d+$/.test(address)) { kindByte = type === "srflx" ? 2 : 0; addr = address.split(".").map(Number); }
    else if (type !== "host") continue;
    else if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.local$/i.test(address)) {
      kindByte = 1; addr = address.slice(0, 36).replace(/-/g, "").match(/../g).map((h) => parseInt(h, 16));
    } else continue;                         // IPv6 and others: a LAN link does not need them
    cands.push([kindByte, ...addr, Number(port) & 255, Number(port) >> 8, ...[0, 8, 16, 24].map((s) => (Number(priority) >>> s) & 255)]);
  }
  if (!cands.length) throw new Error(say(P.no_local_network_address_was));
  cands.sort((a, b) => (b[0] === 2) - (a[0] === 2));   // the public address is never the one cut off
  bytes.push(Math.min(cands.length, 8));
  for (const c of cands.slice(0, 8)) bytes.push(...c);
  return CODE_PREFIX[kind] + "-" + b64(Uint8Array.from(bytes));
}
export function decodeDescription(code) {
  const text = codeFromText(code);
  const kind = text.startsWith(CODE_PREFIX.offer + "-") ? "offer" : text.startsWith(CODE_PREFIX.answer + "-") ? "answer" : null;
  if (!kind) throw new Error(say(P.that_is_not_an_invite));
  const b = unb64(text.slice(CODE_PREFIX[kind].length + 1));
  let at = 0;
  if (b[at++] !== (kind === "offer" ? 1 : 2)) throw new Error(say(P.the_code_is_damaged));
  const text8 = () => { const n = b[at++]; const s = String.fromCharCode(...b.subarray(at, at + n)); at += n; return s; };
  const ufrag = text8(), pwd = text8();
  const fp = [...b.subarray(at, at + 32)].map((x) => x.toString(16).toUpperCase().padStart(2, "0")).join(":"); at += 32;
  const n = b[at++];
  const lines = [];
  for (let i = 0; i < n; ++i) {
    const k = b[at++];
    let address;
    if (k === 0 || k === 2) { address = [...b.subarray(at, at + 4)].join("."); at += 4; }
    else if (k === 1) {
      const h = [...b.subarray(at, at + 16)].map((x) => x.toString(16).padStart(2, "0")).join("");
      address = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}.local`; at += 16;
    } else throw new Error(say(P.the_code_is_damaged));
    const port = b[at] | (b[at + 1] << 8); at += 2;
    const priority = (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0; at += 4;
    lines.push(k === 2 ? `a=candidate:${i + 1} 1 udp ${priority} ${address} ${port} typ srflx raddr 0.0.0.0 rport 0 generation 0`
                       : `a=candidate:${i + 1} 1 udp ${priority} ${address} ${port} typ host generation 0`);
  }
  if (at !== b.length || !n) throw new Error(say(P.the_code_is_damaged));
  const sdp = ["v=0", `o=- ${Date.now()} 2 IN IP4 127.0.0.1`, "s=-", "t=0 0", "a=group:BUNDLE 0", "a=msid-semantic: WMS",
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "c=IN IP4 0.0.0.0", ...lines,
    `a=ice-ufrag:${ufrag}`, `a=ice-pwd:${pwd}`, "a=ice-options:trickle", `a=fingerprint:sha-256 ${fp}`,
    `a=setup:${kind === "offer" ? "actpass" : "active"}`, "a=mid:0", "a=sctp-port:5000", "a=max-message-size:262144", ""].join("\r\n");
  return { type: kind, sdp };
}

function gathered(pc, ms = 2500) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === "complete") return resolve();
    const t = setTimeout(resolve, ms);
    pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") { clearTimeout(t); resolve(); } });
  });
}

// --- r210: the connection test ------------------------------------------------------------------
// The same lookup an invite makes, with no other player: gather this browser's addresses and see
// whether the STUN server answered with a public one.
//   "internet": the STUN server answered (address: the public IPv4 it saw)
//   "local":    only this machine's own addresses: same-network play only
//   "offline":  no address at all
export function candidateSummary(sdp) {
  let host = false, address = null;
  for (const m of String(sdp || "").matchAll(/^a=candidate:(\S+) (\d) (\S+) (\d+) (\S+) (\d+) typ (\S+)/gm)) {
    if (m[2] !== "1" || m[3].toLowerCase() !== "udp") continue;
    if (m[7] === "host") host = true;
    else if (m[7] === "srflx" && !address && /^\d+\.\d+\.\d+\.\d+$/.test(m[5])) address = m[5];
  }
  return address ? { state: "internet", address } : host ? { state: "local", address: null } : { state: "offline", address: null };
}
export function connectionText(r) {
  return r.state === "internet" ? say(P.ready_for_internet_play_your, r.address)
    : r.state === "local" ? say(P.same_network_play_only_the)
    : say(P.no_network_address_found_offline);
}
export async function testConnection(ms = 4000) {
  let pc;
  try {
    pc = new RTCPeerConnection(ICE);
    pc.createDataChannel("test");
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc, ms);
    return candidateSummary(pc.localDescription.sdp);
  } catch { return { state: "offline", address: null }; }
  finally { try { pc && pc.close(); } catch { /* gone */ } }
}

// --- a link: the one connection to one player (or to the host) -------------------------------
export class Link {
  constructor(kind) {
    this.kind = kind;                   // "webrtc" | "same-device"
    this.onmessage = null; this.onclose = null; this.onopen = null;
    this.open = false; this.closed = false; this.sent = 0; this.received = 0;
  }
  get buffered() { return this.channel ? this.channel.bufferedAmount : 0; }
  attachChannel(channel, pc) {
    this.channel = channel; this.pc = pc; channel.binaryType = "arraybuffer";
    const opened = () => { if (this.open) return; this.open = true; this.onopen && this.onopen(); };   // r212: once
    channel.onopen = opened;
    channel.onmessage = (e) => { this.received += e.data.byteLength || e.data.length || 0; this.onmessage && this.onmessage(e.data); };
    channel.onclose = () => this.end();
    if (pc) pc.addEventListener("connectionstatechange", () => {
      if (pc === this.ignorePc || (pc.connectionState !== "failed" && pc.connectionState !== "closed")) return;
      if (pc.connectionState === "failed" && !this.open) this.failed = true;     // r212: never connected
      this.end();
    });
    if (channel.readyState === "open") queueMicrotask(opened);
  }
  dropWebRtc() {                      // before the same-device fallback takes over
    const ch = this.channel, pc = this.pc;
    this.channel = null; this.pc = null;
    if (ch) { ch.onopen = ch.onmessage = ch.onclose = null; try { ch.close(); } catch { /* gone */ } }
    if (pc) { this.ignorePc = pc; try { pc.close(); } catch { /* gone */ } }
  }
  attachBroadcast(name, side) {       // the same-device fallback
    this.dropWebRtc();
    this.kind = "same-device";
    this.bc = new BroadcastChannel(name); this.side = side;
    this.bc.onmessage = (e) => {
      const m = e.data;
      if (!m || m.from === side) return;
      if (m.bye) return this.end();
      this.received += m.data.byteLength || m.data.length || 0;
      this.onmessage && this.onmessage(m.data);
    };
    this.open = true;
    queueMicrotask(() => this.onopen && this.onopen());
  }
  send(data) {
    if (this.closed) return false;
    try {
      if (this.bc) this.bc.postMessage({ from: this.side, data });
      else if (this.channel && this.channel.readyState === "open") this.channel.send(data);
      else return false;
      this.sent += data.byteLength || data.length || 0;
      return true;
    } catch { this.end(); return false; }
  }
  end() {
    if (this.closed) return;
    this.closed = true; this.open = false;
    try { if (this.bc) { this.bc.postMessage({ from: this.side, bye: true }); this.bc.close(); } } catch { /* gone */ }
    try { this.channel && this.channel.close(); } catch { /* gone */ }
    try { this.pc && this.pc.close(); } catch { /* gone */ }
    this.onclose && this.onclose();
  }
}

// --- a Windows host: the r207 bridge (ws://<host>:<game port + 1>) -------------------------------
// The Windows game's host also listens for WebSocket on its game port + 1 and carries the TCP
// link's own messages, one per WebSocket message: frames (0xC7, kind, len16, payload) to the
// browser, control lines to the host. The same Link interface as WebRTC, so the client code is
// unchanged.
export const WINDOWS_BRIDGE_PORT = 55006;
export function windowsAddress(text) {    // "192.168.1.5", "192.168.1.5:55006", "ws://..." or null
  const t = String(text || "").trim();
  if (/^wss?:\/\/[^\s]+$/i.test(t)) return t;
  const m = /^((?:\d{1,3}\.){3}\d{1,3}|localhost|\[[0-9a-f:]+\])(?::(\d{1,5}))?$/i.exec(t);
  if (!m) return null;
  if (/^\d/.test(m[1]) && m[1].split(".").some((n) => Number(n) > 255)) return null;
  const port = m[2] ? Number(m[2]) : WINDOWS_BRIDGE_PORT;
  if (port < 1 || port > 65535) return null;
  return `ws://${m[1]}:${port}`;
}
// r233: the same address, to watch: the bridge's /watch path (a watcher takes no seat).
export function windowsWatchAddress(url) {
  try {
    const u = new URL(url);
    if (u.pathname === "/" || u.pathname === "") u.pathname = "/watch";
    return u.href;
  } catch { return null; }
}
export class WindowsLink extends Link {
  constructor(url) {
    super("windows");
    this.url = url;
    let ws;
    try { ws = new WebSocket(url, "cgpn-ffa-13"); }
    catch (e) { throw new Error(location.protocol === "https:" ? say(P.this_page_is_on_https) : say(P.cannot_reach, url)); }
    this.ws = ws; ws.binaryType = "arraybuffer";
    ws.onopen = () => { this.open = true; this.onopen && this.onopen(); };
    ws.onmessage = (e) => { this.received += e.data.byteLength || e.data.length || 0; this.onmessage && this.onmessage(e.data); };
    ws.onerror = () => { this.failed = true; };
    ws.onclose = () => this.end();
  }
  get buffered() { return this.ws ? this.ws.bufferedAmount : 0; }
  send(data) {
    if (this.closed || !this.ws || this.ws.readyState !== 1) return false;
    try { this.ws.send(data); this.sent += data.byteLength || data.length || 0; return true; }
    catch { this.end(); return false; }
  }
  end() {
    if (this.closed) return;
    this.closed = true; this.open = false;
    try { this.ws && this.ws.close(1000); } catch { /* gone */ }
    this.onclose && this.onclose();
  }
}

// --- the host's side: one invite per joining player -----------------------------------------
let inviteCounter = 0;
export class Invite {
  constructor() { this.id = `${Date.now().toString(36)}-${(++inviteCounter).toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`; this.link = new Link("webrtc"); this.state = "making"; this.watch = false;   // r232: watch: a watcher's invite
    // r245: check(text): the host's door (signed.js checkAnswer): the ordinary answer code, or it
    // throws why not. signed: this invite's two signed codes, or null for an ordinary one.
    this.check = null; this.signed = null; this.asking = false; }
  async make() {
    const pc = new RTCPeerConnection(ICE);
    const channel = pc.createDataChannel("cgpn-ffa-13", { ordered: true });
    this.link.attachChannel(channel, pc);
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc);
    this.code = encodeDescription("offer", pc.localDescription.sdp);
    this.state = "waiting";
    return this.code;
  }
  async accept(answerText) {
    if (this.asking) throw new Error(say(P.signed_asking));
    let answerCode;
    this.asking = true;
    try { answerCode = this.check ? await this.check(answerText) : answerText; } finally { this.asking = false; }
    const d = decodeDescription(answerCode);
    if (d.type !== "answer") throw new Error(say(P.that_is_an_invite_code));
    await this.link.pc.setRemoteDescription(d);
    this.state = "connecting";
  }
  // Same device: post the invite until a tab of this browser answers it.
  offerSameDevice(onAnswer) {
    const bc = new BroadcastChannel(SAME_DEVICE);
    this.bc = bc;
    // r232: a watch invite says so, and a joining tab leaves it alone (Joiner.sameDevice).
    const announce = () => bc.postMessage(this.watch ? { t: "invite", id: this.id, code: this.code, watch: true } : { t: "invite", id: this.id, code: this.code });
    // r245: a signed invite is not announced: it is for one person, who is asked first
    if (!this.signed) { announce(); this.announcer = setInterval(announce, 800); }
    bc.onmessage = async (e) => {
      const m = e.data;
      if (m && m.t === "answer-link" && this.state === "waiting") {
        // r209: an answer link opened in another tab of this browser hands its code over.
        clearInterval(this.announcer);
        bc.postMessage({ t: "answer-link-ok", code: m.code });
        try { await this.accept(m.code); onAnswer && onAnswer(null, "link"); } catch (err) { onAnswer && onAnswer(err); }
        return;
      }
      if (!m || m.id !== this.id || this.signed) return;
      if (m.t === "answer" && this.state === "waiting") {
        clearInterval(this.announcer);
        this.watch = false;             // r232: a tab that answers by itself joins to play
        try { await this.accept(m.code); onAnswer && onAnswer(); } catch (err) { onAnswer && onAnswer(err); }
      } else if (m.t === "fallback" && !this.link.open) {
        // WebRTC did not connect between these tabs: the same messages over the channel.
        this.link.attachBroadcast(`${SAME_DEVICE}.${this.id}`, "host");
        bc.postMessage({ t: "fallback-ok", id: this.id });
      }
    };
  }
  cancel() { clearInterval(this.announcer); if (this.bc) this.bc.close(); if (!this.link.open) this.link.end(); }
  closeSignal() { clearInterval(this.announcer); if (this.bc) { this.bc.close(); this.bc = null; } }
}

// --- r232: the host's watchers ----------------------------------------------------------------
// People who opened a watch link: they get the snapshots the players get and send their heartbeat
// lines, but they are no part of the match. This holds them apart from the players: the page
// (main.js) never tells the match's worker about a watcher (no join, no line, no drop), so seats,
// state hashes and replays are the same with and without them. No DOM and no wire code here:
// tools/check_lan.js drives it in Node.
export const WATCH_CAP = 6;               // each watcher is one more full stream of the host's upload
export const WATCH_SILENCE_MS = 8000;     // as a player: dropped after 8 s without a line
export class Watchers {
  constructor() { this.map = new Map(); this.names = 0; }
  get size() { return this.map.size; }
  get full() { return this.map.size >= WATCH_CAP; }
  values() { return this.map.values(); }
  get(id) { return this.map.get(id) || null; }
  // A watch link's connection opened. Returns the watcher's record, or null when the cap is reached.
  add(id, link, now) {
    if (this.full || this.map.has(id)) return null;
    const w = { id, link, sent: null, seq: 0, held: 0, lines: 0, heard: now, number: ++this.names };
    this.map.set(id, w);
    return w;
  }
  // A line arrived from a watcher: it is not read, only the time is kept.
  heard(id, now) { const w = this.map.get(id); if (w) { w.heard = now; ++w.lines; } return !!w; }
  remove(id) { const w = this.map.get(id) || null; this.map.delete(id); return w; }
  // One tick's snapshot to every watcher. sections(): the snapshot's canonical sections (asked once,
  // and only when someone is there to send to; null: no valid snapshot this tick); code(sections,
  // sent): the framed bytes against what that watcher was last sent, or null when too large.
  // Returns {sent, silent, failed}: silent and failed watchers are still held; the caller ends them.
  send(now, sections, code) {
    const out = { sent: 0, silent: [], failed: [] };
    let s;
    for (const w of this.map.values()) {
      if (now - w.heard > WATCH_SILENCE_MS) { out.silent.push(w); continue; }
      if (!w.link.open) continue;
      if (w.link.buffered > 1 << 20) { ++w.held; continue; }
      if (s === undefined) s = sections() || null;
      if (!s) continue;
      const bytes = code(s, w.sent);
      if (!bytes) { out.failed.push(w); continue; }
      w.link.send(bytes);
      w.sent = s; ++w.seq; ++out.sent;
    }
    return out;
  }
  closeAll() {
    for (const w of this.map.values()) { w.link.onclose = null; w.link.end(); }
    this.map.clear();
  }
}

// --- the joining side -------------------------------------------------------------------------
export class Joiner {
  constructor() { this.link = new Link("webrtc"); this.state = "idle"; this.attempts = 0; this.onretry = null; }
  // r212: a browser gives up on a connection about 15 s after its checks get no reply, and on most
  // home routers the host cannot reply until it has taken this player's answer, which a person
  // sends by chat. So until the link has opened, giving up is not the end: the host's addresses
  // are given to the browser again, which starts its checks anew (and keeps this side's router
  // open to the host), for as long as the player waits: at the first give-up, then every 8 s (the
  // browser ignores addresses it is still trying, and takes them again once it has dropped them).
  async retry(pc) {
    if (this.link.open || this.link.closed || pc.connectionState === "closed") { clearInterval(this.retryTimer); return; }
    if (!this.retryTimer) this.retryTimer = setInterval(() => this.retry(pc), 8000);
    ++this.attempts;
    for (const line of this.hostCandidates) {
      try { await pc.addIceCandidate({ candidate: line.slice(2), sdpMid: "0", sdpMLineIndex: 0 }); } catch { /* the next try may take it */ }
    }
    this.onretry && this.onretry(this.attempts);
  }
  async answer(inviteCode) {
    const d = decodeDescription(inviteCode);
    if (d.type !== "offer") throw new Error(say(P.that_is_an_answer_code));
    const pc = new RTCPeerConnection(ICE);
    pc.ondatachannel = (e) => this.link.attachChannel(e.channel, pc);
    this.link.pc = pc;
    this.hostCandidates = d.sdp.split("\r\n").filter((l) => l.startsWith("a=candidate:"));
    pc.addEventListener("connectionstatechange", () => {
      if (pc === this.link.ignorePc || pc.connectionState !== "failed" || this.link.closed) return;
      if (this.link.open || this.link.received) this.link.end(); else if (!this.retryTimer) this.retry(pc);
    });
    await pc.setRemoteDescription(d);
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc);
    this.code = encodeDescription("answer", pc.localDescription.sdp);
    this.state = "answered";
    return this.code;
  }
  // Same device: take the first invite a host tab of this browser posts, answer it, and fall back
  // to the channel if WebRTC does not open in 6 s.
  sameDevice(onStatus) {
    const bc = new BroadcastChannel(SAME_DEVICE);
    this.bc = bc;
    let taken = null;
    bc.onmessage = async (e) => {
      const m = e.data;
      if (!m) return;
      if (m.t === "invite" && !taken && !m.watch) {   // r232: a watch invite is for a watch link
        taken = m.id;
        try {
          const code = await this.answer(m.code);
          bc.postMessage({ t: "answer", id: m.id, code });
          onStatus && onStatus("answered");
          setTimeout(() => {
            if (!this.link.open && !this.link.closed) { bc.postMessage({ t: "fallback", id: m.id }); onStatus && onStatus("fallback-asked"); }
          }, 6000);
        } catch (err) { onStatus && onStatus("error", err); }
      } else if (m.t === "fallback-ok" && m.id === taken && !this.link.open) {
        this.link.attachBroadcast(`${SAME_DEVICE}.${taken}`, "player");
        bc.close();
      }
    };
  }
  cancel() { clearInterval(this.retryTimer); if (this.bc) this.bc.close(); this.link.end(); }
}
