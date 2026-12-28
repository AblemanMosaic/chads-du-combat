// The page's header (r226): the logo opens About, "How to play" opens the controls. Both are
// ordinary dialogs outside the game; while one is open its keys do not reach the game.
(() => {
  // r238: the match's keys as the player bound them (game/controls.js keeps them, the Windows
  // virtual keys of chads-binds.hlir's ten actions); r237's nine get alt fire's default as the
  // module does (G, or the first of Q Z X V T B left free)
  const NAMES = { 8: "Backspace", 16: "Shift", 17: "Ctrl", 18: "Alt", 20: "Caps Lock", 32: "Space", 33: "Page Up",
                  34: "Page Down", 35: "End", 36: "Home", 37: "Left", 38: "Up", 39: "Right", 40: "Down", 45: "Insert",
                  46: "Delete", 186: ";", 187: "=", 188: ",", 189: "-", 190: ".", 191: "/", 219: "[", 220: "\\", 221: "]", 222: "'" };
  const keyName = (vk) => (vk >= 48 && vk <= 57) || (vk >= 65 && vk <= 90) ? String.fromCharCode(vk)
    : vk >= 96 && vk <= 105 ? `Num ${vk - 96}` : vk >= 112 && vk <= 123 ? `F${vk - 111}` : NAMES[vk] || `Key ${vk}`;
  const helpKeys = (box) => {
    let keys = [87, 83, 65, 68, 32, 16, 70, 69, 82, 71];
    try {
      const saved = JSON.parse(localStorage.getItem("chads.keys.v1") || "null");
      if (Array.isArray(saved) && (saved.length === 9 || saved.length === 10)
          && saved.every((k) => Number.isInteger(k) && k > 0 && k < 256)) {
        keys = saved.slice();
        if (keys.length === 9) keys.push([71, 81, 90, 88, 86, 84, 66].find((k) => !keys.includes(k)) || 71);
      }
    } catch { /* the defaults */ }
    for (const dt of box.querySelectorAll("dt[data-keys]"))
      dt.textContent = dt.dataset.keys.replace(/\{(\d)\}/g, (_, i) => keyName(keys[Number(i)]));
  };
  const open = (id) => {
    const box = document.getElementById(id);
    if (!box || box.open) return;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (id === "help") helpKeys(box);
    if (id === "about") {
      const b = window.__build, line = document.getElementById("about-build");
      if (line) line.textContent = b ? `Build ${b.label} \u00b7 ${b.id}` : "";
    }
    box.showModal();
    box.scrollTop = 0;
  };
  for (const [button, id] of [["logo", "about"], ["howto", "help"]]) {
    const b = document.getElementById(button);
    if (b) b.addEventListener("click", () => { open(id); b.blur(); });
  }
  for (const box of document.querySelectorAll("dialog.sheet")) {
    for (const type of ["keydown", "keyup", "keypress"]) box.addEventListener(type, (e) => e.stopPropagation());
    box.addEventListener("click", (e) => { if (e.target === box || e.target.closest("[data-close]")) box.close(); });
  }
})();
