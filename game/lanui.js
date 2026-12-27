// The code-exchange screens, drawn as the native title's modal (chads-title-window.cpp draw_modal:
// the veil, the 680 x 565 panel with its amber border, the heading, the amber subtitle, the rows,
// the hint) in HTML over the canvas, so codes can be selected, copied and pasted.
//   JOIN GAME (native: the address entry): paste the host's invite code, Connect, then give the
//     answer code shown back to the host. With the box empty, Connect joins a host in another tab
//     of this browser (same-device test).
//   HOST GAME (the LAN host's "Invite players"): the invite code for the next player, the box for
//     their answer code, the players in the match.
import { inviteLink, answerLink, watchLink, codeFromText } from "./lan.js";
import { say, P } from "./uitext.js";
const $ = (id) => document.getElementById(id);

// r232: the watch links' words are page phrases 142 to 154 (build/ui-phrases.json).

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
      try { await navigator.clipboard.writeText(area.value); b.textContent = say(P.copied); } catch { document.execCommand && document.execCommand("copy"); b.textContent = say(P.copied); }
      setTimeout(() => { b.textContent = say(P.copy); }, 1500);
    } }, say(P.copy));
    return b;
  }

  // r209: copies the code as a link the other player only has to open.
  // r232: before (optional) runs first with the code; when it answers false nothing is copied.
  linkButton(area, toLink, label, before = null) {
    const b = el("button", { class: "row-button", type: "button", onclick: async () => {
      const code = codeFromText(area.value);
      if (!/^CDC[IA]1-/.test(code)) return;
      if (before && before(code) === false) return;
      const link = toLink(code);
      try { await navigator.clipboard.writeText(link); } catch { const t = area.value; area.value = link; area.select(); document.execCommand && document.execCommand("copy"); area.value = t; }
      b.textContent = say(P.copied); setTimeout(() => { b.textContent = label; }, 1500);
    } }, label);
    return b;
  }
  // A plain message with one button (the tab an answer link opened).
  notice(heading, text, onclose) {
    this.show("notice");
    const ok = el("button", { class: "primary", type: "button" }, say(P.ok));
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
    const hint = el("p", { class: "hint", id: "lanHint" }, say(P.paste_the_invite_link_or));
    const code = el("textarea", { id: "joinCode", class: "code", rows: "2", spellcheck: "false", autocomplete: "off", "aria-label": say(P.the_host_s_invite_code), placeholder: say(P.cdci1_or_192_168_1) });
    const answer = el("textarea", { id: "joinAnswer", class: "code", rows: "3", readonly: "", "aria-label": say(P.your_answer_code_for_the) });
    const answerRow = el("div", { class: "answer", hidden: "" },
      el("div", { class: "label" }, say(P.your_answer_send_it_back)),
      el("div", { class: "pair" }, answer, this.linkButton(answer, answerLink, say(P.copy_link))));
    const connect = el("button", { class: "primary", type: "button" }, say(P.connect));
    // r233: Watch: a Windows host's address, as a watcher (its bridge's /watch: no seat).
    const watch = el("button", { class: "plain", type: "button", id: "joinWatch" }, say(P.watch_button));
    const back = el("button", { class: "plain", type: "button" }, say(P.back));
    let busy = false;
    const start = async (watching) => {
      if (busy) return;
      busy = true; connect.disabled = watch.disabled = true; code.readOnly = true;
      hint.textContent = code.value.trim() ? (/^(wss?:|[\d\[]|localhost)/i.test(code.value.trim()) ? say(P.connecting) : say(P.making_your_answer_code)) : say(P.looking_for_a_host_in);
      try {
        const reply = await actions.connect(code.value.trim(), (status) => { hint.textContent = status; }, watching);
        if (reply) { answer.value = reply; answerRow.hidden = false; hint.textContent = say(P.send_your_answer_back_to); answer.focus(); answer.select(); }
      } catch (e) {
        hint.textContent = String(e && e.message || e); busy = false; connect.disabled = watch.disabled = false; code.readOnly = false;
      }
    };
    connect.addEventListener("click", () => start(false));
    watch.addEventListener("click", () => start(true));
    back.addEventListener("click", () => { actions.cancel(); this.close(); });
    this.panel.replaceChildren(
      el("h2", { id: "lanHeading" }, say(P.join_game)),
      el("div", { class: "label" }, say(P.host_s_invite_link_or)),
      code,
      el("div", { class: "buttons" }, connect, watch, back),
      answerRow, hint,
      el("p", { class: "keys" }, say(P.enter_connects_watch_esc)));
    code.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); connect.click(); } });
    this.panel.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); back.click(); } });
    this.status = (text) => { hint.textContent = text; };
    code.focus();
    if (prefill) { code.value = prefill; connect.click(); }
  }

  // --- HOST GAME (invite players) ------------------------------------------------------------
  // actions: newInvite() -> Promise<code>, accept(code) -> Promise, players() -> [{name, state}], done()
  // r232: and watch(on) -> "" or why not (the invite shown is a watcher's, or a player's again),
  // watchers() -> how many are watching.
  host(actions) {
    this.show("host");
    const hint = el("p", { class: "hint" }, "");
    const invite = el("textarea", { id: "inviteCode", class: "code", rows: "3", readonly: "", "aria-label": say(P.invite_code_for_the_next) });
    const answer = el("textarea", { id: "answerCode", class: "code", rows: "2", spellcheck: "false", autocomplete: "off", "aria-label": say(P.the_player_s_answer_code), placeholder: "CDCA1-\u2026" });
    const add = el("button", { class: "row-button", type: "button" }, say(P.add_player));
    const list = el("div", { class: "players", id: "lanPlayers", "aria-live": "polite" });
    const fresh = el("button", { class: "plain", type: "button" }, say(P.new_invite));
    const back = el("button", { class: "primary", type: "button" }, say(P.back_to_the_match));
    // r210: the connection test's result, so a host sees "same-network only" before sending a link.
    const net = el("div", { class: "players", id: "lanNet", "aria-live": "polite" }, actions.test ? say(P.testing_your_connection) : "");
    if (actions.test) actions.test().then((text) => { net.textContent = text; }, () => { net.textContent = say(P.the_connection_test_could_not); });
    const makeInvite = async () => {
      invite.value = say(P.making_an_invite_code); answer.value = "";
      hint.textContent = "";
      try { invite.value = await actions.newInvite(); hint.textContent = say(P.copy_link_gives_one_player); }
      catch (e) { invite.value = ""; hint.textContent = String(e && e.message || e); }
    };
    add.addEventListener("click", async () => {
      if (!answer.value.trim()) { hint.textContent = say(P.paste_the_player_s_answer); return; }
      try { await actions.accept(answer.value.trim()); hint.textContent = say(P.connecting); }
      catch (e) { hint.textContent = String(e && e.message || e); }
    });
    fresh.addEventListener("click", makeInvite);
    back.addEventListener("click", () => { actions.done(); this.close(); });
    // r232: the same invite as a watch link (#watch=): whoever opens it watches and takes no seat.
    // The invite is a watcher's from this press, and a player's again when "Copy link" is pressed.
    const playLink = this.linkButton(invite, inviteLink, say(P.copy_link), () => {
      if (actions.watch) actions.watch(false);
      if (hint.textContent === say(P.watch_link_copied)) hint.textContent = say(P.copy_link_gives_one_player);
    });
    const watchButton = this.linkButton(invite, watchLink, say(P.copy_watch_link), () => {
      const why = actions.watch ? actions.watch(true) : say(P.watch_not_ready);
      if (why) { hint.textContent = why; return false; }
      hint.textContent = say(P.watch_link_copied);
    });
    watchButton.id = "watchLink";
    this.panel.replaceChildren(
      el("h2", { id: "lanHeading" }, say(P.host_game)),
      el("div", { class: "sub" }, say(P.one_invite_per_player_over)),
      el("div", { class: "label" }, say(P.t_1_invite_for_the_next)),
      el("div", { class: "pair" }, invite, playLink, watchButton),
      el("div", { class: "label" }, say(P.t_2_the_player_s_answer)),
      el("div", { class: "pair" }, answer, add),
      list,
      net,
      el("div", { class: "buttons" }, back, fresh),
      hint);
    answer.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); add.click(); } });
    this.panel.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); back.click(); } });
    this.refresh = () => {
      const players = actions.players();
      list.textContent = players.length ? say(P.in_the_match) + players.map((p) => say(P.player_state, p.name, p.state)).join(say(P.between_players)) : say(P.no_one_has_joined_yet);
      const watching = actions.watchers ? actions.watchers() : 0;       // r232: nothing added while no one watches
      if (watching) list.textContent += (players.length ? say(P.between_players) : " ") + say(P.watching_count) + watching;
    };
    this.status = (text) => { hint.textContent = text; };
    this.reinvite = makeInvite;
    this.refresh();
    makeInvite();
    back.focus();
  }
}
