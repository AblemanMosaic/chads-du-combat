// The code-exchange screens, drawn as the native title's modal (chads-title-window.cpp draw_modal:
// the veil, the 680 x 565 panel with its amber border, the heading, the amber subtitle, the rows,
// the hint) in HTML over the canvas, so codes can be selected, copied and pasted.
//   JOIN GAME (native: the address entry): paste the host's invite code, Connect, then give the
//     answer code shown back to the host. With the box empty, Connect joins a host in another tab
//     of this browser (same-device test).
//   HOST GAME (the LAN host's "Invite players"): the invite code for the next player, the box for
//     their answer code, the players in the match.
import { inviteLink, answerLink, codeFromText } from "./lan.js";
const $ = (id) => document.getElementById(id);

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const c of children) e.append(c);
  return e;
}

export class LanScreens {
  constructor(root) {
    this.root = root;
    this.veil = el("div", { class: "veil", hidden: "" });
    this.panel = el("div", { class: "modal", role: "dialog", "aria-modal": "true", "aria-labelledby": "lanHeading" });
    this.veil.append(this.panel);
    root.append(this.veil);
    this.mode = null;
    this.onclose = null;
  }
  get open() { return !this.veil.hidden; }
  show(mode) { this.mode = mode; this.veil.hidden = false; }
  close() {
    if (!this.open) return;
    this.veil.hidden = true; this.panel.replaceChildren();
    const f = this.onclose; this.onclose = null; this.mode = null;
    if (f) f();
  }
  copyButton(area) {
    const b = el("button", { class: "row-button", type: "button", onclick: async () => {
      area.select();
      try { await navigator.clipboard.writeText(area.value); b.textContent = "Copied"; } catch { document.execCommand && document.execCommand("copy"); b.textContent = "Copied"; }
      setTimeout(() => { b.textContent = "Copy"; }, 1500);
    } }, "Copy");
    return b;
  }

  // r209: copies the code as a link the other player only has to open.
  linkButton(area, toLink, label) {
    const b = el("button", { class: "row-button", type: "button", onclick: async () => {
      const code = codeFromText(area.value);
      if (!/^CDC[IA]1-/.test(code)) return;
      const link = toLink(code);
      try { await navigator.clipboard.writeText(link); } catch { const t = area.value; area.value = link; area.select(); document.execCommand && document.execCommand("copy"); area.value = t; }
      b.textContent = "Copied"; setTimeout(() => { b.textContent = label; }, 1500);
    } }, label);
    return b;
  }
  // A plain message with one button (the tab an answer link opened).
  notice(heading, text, onclose) {
    this.show("notice");
    const ok = el("button", { class: "primary", type: "button" }, "OK");
    const body = el("p", { class: "hint", id: "lanHint" }, text);
    ok.addEventListener("click", () => { this.close(); onclose && onclose(); });
    this.panel.replaceChildren(el("h2", { id: "lanHeading" }, heading), body, el("div", { class: "buttons" }, ok));
    this.status = (t) => { body.textContent = t; };
    ok.focus();
  }

  // --- JOIN GAME -------------------------------------------------------------------------------
  // actions: connect(code) -> Promise<answerCode> (code "" = same device), cancel()
  join(actions, prefill = "") {
    this.show("join");
    const hint = el("p", { class: "hint", id: "lanHint" }, "Paste the invite link or code a browser host sends you, or type a Windows host's browser address (shown on its Multiplayer screen, e.g. 192.168.1.5). Leave the box empty to join a host in another tab of this browser.");
    const code = el("textarea", { id: "joinCode", class: "code", rows: "2", spellcheck: "false", autocomplete: "off", "aria-label": "The host's invite code or Windows address", placeholder: "CDCI1-\u2026  or  192.168.1.5" });
    const answer = el("textarea", { id: "joinAnswer", class: "code", rows: "3", readonly: "", "aria-label": "Your answer code for the host" });
    const answerRow = el("div", { class: "answer", hidden: "" },
      el("div", { class: "label" }, "Your answer \u00b7 send it back to the host"),
      el("div", { class: "pair" }, answer, this.linkButton(answer, answerLink, "Copy link"), this.copyButton(answer)));
    const connect = el("button", { class: "primary", type: "button" }, "Connect");
    const back = el("button", { class: "plain", type: "button" }, "Back");
    let busy = false;
    connect.addEventListener("click", async () => {
      if (busy) return;
      busy = true; connect.disabled = true; code.readOnly = true;
      hint.textContent = code.value.trim() ? (/^(wss?:|[\d\[]|localhost)/i.test(code.value.trim()) ? "Connecting\u2026" : "Making your answer code\u2026") : "Looking for a host in another tab of this browser\u2026";
      try {
        const reply = await actions.connect(code.value.trim(), (status) => { hint.textContent = status; });
        if (reply) { answer.value = reply; answerRow.hidden = false; hint.textContent = "Send your answer back to the host: Copy link gives a link the host only has to open; Copy gives the code to paste. Waiting for the host\u2026"; answer.focus(); answer.select(); }
      } catch (e) {
        hint.textContent = String(e && e.message || e); busy = false; connect.disabled = false; code.readOnly = false;
      }
    });
    back.addEventListener("click", () => { actions.cancel(); this.close(); });
    this.panel.replaceChildren(
      el("h2", { id: "lanHeading" }, "JOIN GAME"),
      el("div", { class: "label" }, "Host's invite link or code, or a Windows host's address"),
      code,
      el("div", { class: "buttons" }, connect, back),
      answerRow, hint,
      el("p", { class: "keys" }, "Enter connects \u00b7 Esc returns"));
    code.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); connect.click(); } });
    this.panel.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); back.click(); } });
    this.status = (text) => { hint.textContent = text; };
    code.focus();
    if (prefill) { code.value = prefill; connect.click(); }
  }

  // --- HOST GAME (invite players) ------------------------------------------------------------
  // actions: newInvite() -> Promise<code>, accept(code) -> Promise, players() -> [{name, state}], done()
  host(actions) {
    this.show("host");
    const hint = el("p", { class: "hint" }, "");
    const invite = el("textarea", { id: "inviteCode", class: "code", rows: "3", readonly: "", "aria-label": "Invite code for the next player" });
    const answer = el("textarea", { id: "answerCode", class: "code", rows: "2", spellcheck: "false", autocomplete: "off", "aria-label": "The player's answer code", placeholder: "CDCA1-\u2026" });
    const add = el("button", { class: "row-button", type: "button" }, "Add player");
    const list = el("div", { class: "players", id: "lanPlayers", "aria-live": "polite" });
    const fresh = el("button", { class: "plain", type: "button" }, "New invite");
    const back = el("button", { class: "primary", type: "button" }, "Back to the match");
    // r210: the connection test's result, so a host sees "same-network only" before sending a link.
    const net = el("div", { class: "players", id: "lanNet", "aria-live": "polite" }, actions.test ? "Testing your connection\u2026" : "");
    if (actions.test) actions.test().then((text) => { net.textContent = text; }, () => { net.textContent = "The connection test could not run."; });
    const makeInvite = async () => {
      invite.value = "Making an invite code\u2026"; answer.value = "";
      hint.textContent = "";
      try { invite.value = await actions.newInvite(); hint.textContent = "Copy link gives one player a link to open. Open the answer link they send back in this browser, or paste their answer code above."; }
      catch (e) { invite.value = ""; hint.textContent = String(e && e.message || e); }
    };
    add.addEventListener("click", async () => {
      if (!answer.value.trim()) { hint.textContent = "Paste the player's answer code first."; return; }
      try { await actions.accept(answer.value.trim()); hint.textContent = "Connecting\u2026"; }
      catch (e) { hint.textContent = String(e && e.message || e); }
    });
    fresh.addEventListener("click", makeInvite);
    back.addEventListener("click", () => { actions.done(); this.close(); });
    this.panel.replaceChildren(
      el("h2", { id: "lanHeading" }, "HOST GAME"),
      el("div", { class: "sub" }, "One invite per player \u00b7 over the internet or your network"),
      el("div", { class: "label" }, "1  Invite for the next player"),
      el("div", { class: "pair" }, invite, this.linkButton(invite, inviteLink, "Copy link"), this.copyButton(invite)),
      el("div", { class: "label" }, "2  The player's answer (link or code)"),
      el("div", { class: "pair" }, answer, add),
      list,
      net,
      el("div", { class: "buttons" }, back, fresh),
      hint);
    answer.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); add.click(); } });
    this.panel.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); back.click(); } });
    this.refresh = () => {
      const players = actions.players();
      list.textContent = players.length ? "In the match: " + players.map((p) => `${p.name} (${p.state})`).join(" \u00b7 ") : "No one has joined yet.";
    };
    this.status = (text) => { hint.textContent = text; };
    this.reinvite = makeInvite;
    this.refresh();
    makeInvite();
    back.focus();
  }
}
