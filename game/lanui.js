// The code-exchange screens, drawn as the native title's modal (chads-title-window.cpp draw_modal:
// the veil, the 680 x 565 panel with its amber border, the heading, the amber subtitle, the rows,
// the hint) in HTML over the canvas, so codes can be selected, copied and pasted.
//   JOIN GAME (native: the address entry): paste the host's invite code, Connect, then give the
//     answer code shown back to the host. With the box empty, Connect joins a host in another tab
//     of this browser (same-device test).
//   HOST GAME (the LAN host's "Invite players"): the invite code for the next player, the box for
//     their answer code, the players in the match.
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

  // --- JOIN GAME -------------------------------------------------------------------------------
  // actions: connect(code) -> Promise<answerCode> (code "" = same device), cancel()
  join(actions) {
    this.show("join");
    const hint = el("p", { class: "hint", id: "lanHint" }, "Join a host on the same network: paste the invite code a browser host gives you, or type a Windows host's browser address (shown on its Multiplayer screen, e.g. 192.168.1.5). Leave the box empty to join a host in another tab of this browser.");
    const code = el("textarea", { id: "joinCode", class: "code", rows: "2", spellcheck: "false", autocomplete: "off", "aria-label": "The host's invite code or Windows address", placeholder: "CDCI1-\u2026  or  192.168.1.5" });
    const answer = el("textarea", { id: "joinAnswer", class: "code", rows: "3", readonly: "", "aria-label": "Your answer code for the host" });
    const answerRow = el("div", { class: "answer", hidden: "" },
      el("div", { class: "label" }, "Your answer code \u00b7 give it to the host"),
      el("div", { class: "pair" }, answer, this.copyButton(answer)));
    const connect = el("button", { class: "primary", type: "button" }, "Connect");
    const back = el("button", { class: "plain", type: "button" }, "Back");
    let busy = false;
    connect.addEventListener("click", async () => {
      if (busy) return;
      busy = true; connect.disabled = true; code.readOnly = true;
      hint.textContent = code.value.trim() ? (/^(wss?:|[\d\[]|localhost)/i.test(code.value.trim()) ? "Connecting\u2026" : "Making your answer code\u2026") : "Looking for a host in another tab of this browser\u2026";
      try {
        const reply = await actions.connect(code.value.trim(), (status) => { hint.textContent = status; });
        if (reply) { answer.value = reply; answerRow.hidden = false; hint.textContent = "Waiting for the host to paste your answer code\u2026"; answer.focus(); answer.select(); }
      } catch (e) {
        hint.textContent = String(e && e.message || e); busy = false; connect.disabled = false; code.readOnly = false;
      }
    });
    back.addEventListener("click", () => { actions.cancel(); this.close(); });
    this.panel.replaceChildren(
      el("h2", { id: "lanHeading" }, "JOIN GAME"),
      el("div", { class: "label" }, "Host's invite code, or a Windows host's address"),
      code,
      el("div", { class: "buttons" }, connect, back),
      answerRow, hint,
      el("p", { class: "keys" }, "Enter connects \u00b7 Esc returns"));
    code.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); connect.click(); } });
    this.panel.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); back.click(); } });
    this.status = (text) => { hint.textContent = text; };
    code.focus();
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
    const makeInvite = async () => {
      invite.value = "Making an invite code\u2026"; answer.value = "";
      hint.textContent = "";
      try { invite.value = await actions.newInvite(); hint.textContent = "Give the invite code to one player; paste their answer code below. A tab of this browser on its Join Game screen takes the code by itself."; }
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
      el("div", { class: "sub" }, "Players on this network join with Join Game"),
      el("div", { class: "label" }, "1  Invite code for the next player"),
      el("div", { class: "pair" }, invite, this.copyButton(invite)),
      el("div", { class: "label" }, "2  The player's answer code"),
      el("div", { class: "pair" }, answer, add),
      list,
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
