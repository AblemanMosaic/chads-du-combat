// The page's header (r226): the logo opens About, "How to play" opens the controls. Both are
// ordinary dialogs outside the game; while one is open its keys do not reach the game.
(() => {
  const open = (id) => {
    const box = document.getElementById(id);
    if (!box || box.open) return;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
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
