// The page's first script (r212): which build this is, and updates that arrive at once.
//
// The web server lets a browser keep every file for about ten minutes, so after an update a
// returning player could run a mix of old and new files. BUILD.json is therefore read fresh on
// every visit (never from the cache). When its build id differs from the one this browser last
// ran, the files whose sha256 changed are fetched again past the cache, and the page reloads once
// on the new build. Then the game starts. With no network answer the game starts as it is.
(async () => {
  const KEY = "chads.build";
  const status = document.getElementById("status"), tag = document.getElementById("build");
  let fresh = null;
  try { const r = await fetch("BUILD.json", { cache: "no-store" }); if (r.ok) fresh = await r.json(); } catch { /* offline: start as is */ }
  if (fresh && fresh.build && Array.isArray(fresh.files)) {
    const id = fresh.build.id, files = Object.fromEntries(fresh.files.map((f) => [f.file, f.sha256]));
    let known = null;
    try { known = JSON.parse(localStorage.getItem(KEY)); } catch { /* unreadable: treat as a first visit */ }
    const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ id, files })); } catch { /* storage off */ } };
    let reloaded = null;
    try { reloaded = sessionStorage.getItem(KEY); } catch { /* storage off */ }
    if (known && known.files && known.id !== id && reloaded !== id) {
      const changed = Object.keys(files).filter((f) => known.files[f] !== files[f]);
      if (status) status.textContent = `Updating to build ${fresh.build.label} (${changed.length} file${changed.length === 1 ? "" : "s"})\u2026`;
      await Promise.all(changed.map((f) => fetch(f, { cache: "reload" }).then((r) => r.arrayBuffer()).catch(() => null)));
      save();
      try { sessionStorage.setItem(KEY, id); } catch { /* storage off: no reload loop without it */ return void start(); }
      location.reload();
      return;
    }
    if (!known || known.id !== id) save();
    window.__build = { id, label: fresh.build.label, updated: reloaded === id };
    if (tag) { tag.textContent = `build ${fresh.build.label} \u00b7 ${id}`; tag.title = "This build of the game (BUILD.json lists every file)"; }
  }
  start();
  function start() { import("./main.js").catch((e) => { if (status) status.textContent = "Could not load: " + e.message; console.error(e); }); }
})();
