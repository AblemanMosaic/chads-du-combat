// r242: the browser map editor (editor.html). A map is a world record (mapfile.js): it starts as
// one of the game's maps, its blocks and spawns are moved, drawn, resized and recoloured here on a
// plan seen from above (x east to the right, z south downwards), and it is played as a Bot Battle
// in the game (index.html?map=custom: the game's Mosaic modules build its sight tiles and run the
// match on it, and refuse it if it is not a map they can play), saved in this browser, or
// exported as a .chadsmap file. Terrain, roads, trees, water and vehicles come from the map it
// started from and are drawn but not edited.
import { worldRecords, MAP_TITLES } from "../engine/world.js";
import * as M from "./mapfile.js";

const $ = (id) => document.getElementById(id);
const canvas = $("plan"), g = canvas.getContext("2d");
const SAVED_KEY = "chads-du-combat.maps", PLAY_KEY = "chads-du-combat.custom-map";
let records = [], base = 0, map = null, selected = null, tool = "select";
const cam = { x: 0, z: 0, scale: 4 };                  // pixels per metre, the view's centre
const undo = [], redo = [];

const status = (s) => { $("status").textContent = s; };
const snap = (v) => { const s = Number($("snap").value); return s ? Math.round(v / s) * s : Math.round(v * 100) / 100; };
const hex = (c) => "#" + (c >>> 0).toString(16).padStart(6, "0").slice(-6);
const toScreen = (x, z) => [canvas.width / 2 + (x - cam.x) * cam.scale, canvas.height / 2 + (z - cam.z) * cam.scale];
const toWorld = (sx, sy) => [cam.x + (sx - canvas.width / 2) / cam.scale, cam.z + (sy - canvas.height / 2) / cam.scale];

// --- the map's history: a copy of its record before each change -----------------------------
function remember() { undo.push(M.encodeRecord(map)); if (undo.length > 200) undo.shift(); redo.length = 0; }
function restore(from, to) {
  if (!from.length) return;
  const index = selected ? map.blocks.indexOf(selected) : -1;
  to.push(M.encodeRecord(map));
  map = M.parseRecord(from.pop());
  selected = index >= 0 && index < map.blocks.length ? map.blocks[index] : null;
  changed();
}

function open(record, from) {
  base = from; map = M.parseRecord(record); selected = null; undo.length = 0; redo.length = 0;
  $("base").value = String(base);
  cam.x = 0; cam.z = 0; fit();
  changed();
}
function fit() { cam.scale = Math.max(0.2, Math.min(canvas.width, canvas.height) / (2 * map.half + 8)); }

// --- what the panel shows ----------------------------------------------------------------------
function changed() {
  $("name").value = map.name;
  const solids = map.blocks.filter((b) => b.listedSolid).length;
  $("counts").textContent = `${map.blocks.length} blocks (${solids} solid), ${M.LIMITS.blocks} at most; ${(2 * map.half).toFixed(0)} m across; started from ${MAP_TITLES[base]}.`;
  const has = !!selected;
  $("block").hidden = !has; $("noBlock").hidden = has;
  if (has) {
    for (const k of ["x0", "x1", "z0", "z1", "bottom"]) $(k).value = selected[k];
    $("top").value = selected.height; $("color").value = hex(selected.color);
    $("solid").checked = selected.listedSolid; $("overview").checked = selected.overview;
  }
  const list = M.problems(map);
  $("problems").replaceChildren(...list.slice(0, 12).map((p) => Object.assign(document.createElement("li"), { textContent: p })));
  $("play").disabled = list.length > 0;
  $("undo").disabled = !undo.length; $("redo").disabled = !redo.length;
  draw();
}
function savedMaps() { try { return JSON.parse(localStorage.getItem(SAVED_KEY) || "[]"); } catch { return []; } }
const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode(...u8.subarray(i, i + 32768)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
function listSaved() {
  const items = savedMaps().map((m, i) => {
    const li = document.createElement("li");
    const name = Object.assign(document.createElement("span"), { textContent: m.name, title: m.name });
    const load = Object.assign(document.createElement("button"), { type: "button", textContent: "Open" });
    const drop = Object.assign(document.createElement("button"), { type: "button", textContent: "Remove" });
    load.onclick = () => { try { open(unb64(m.record), m.base); status(`Opened ${m.name}.`); } catch (e) { status("That saved map could not be read."); } };
    drop.onclick = () => { const all = savedMaps(); all.splice(i, 1); localStorage.setItem(SAVED_KEY, JSON.stringify(all)); listSaved(); status(`Removed ${m.name}.`); };
    li.append(name, load, drop);
    return li;
  });
  $("saved").replaceChildren(...items);
}

// --- the plan -----------------------------------------------------------------------------------
function draw() {
  const w = canvas.width, h = canvas.height;
  g.fillStyle = "#06090c"; g.fillRect(0, 0, w, h);
  if (!map) return;
  const [ax, ay] = toScreen(-map.half, -map.half), side = 2 * map.half * cam.scale;
  g.fillStyle = "#1b2a22"; g.fillRect(ax, ay, side, side);
  if (map.terrain) {        // the ground's height as shade
    const n = map.resolution, cell = side / n;
    let lo = Infinity, hi = -Infinity;
    for (const v of map.terrain) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    for (let j = 0; j < n; ++j) for (let i = 0; i < n; ++i) {
      const v = (map.terrain[j * (n + 1) + i] - lo) / (hi - lo || 1);
      g.fillStyle = `rgb(${24 + 40 * v | 0},${40 + 50 * v | 0},${30 + 30 * v | 0})`;
      g.fillRect(ax + i * cell, ay + j * cell, cell + 1, cell + 1);
    }
  }
  // the grid: 10 m (and 1 m when near)
  g.lineWidth = 1;
  for (const [step, colour] of [[1, "rgba(255,255,255,.04)"], [10, "rgba(255,255,255,.10)"]]) {
    if (step * cam.scale < 6) continue;
    g.strokeStyle = colour; g.beginPath();
    for (let v = -Math.floor(map.half / step) * step; v <= map.half; v += step) {
      const [x] = toScreen(v, 0), [, y] = toScreen(0, v);
      g.moveTo(x, ay); g.lineTo(x, ay + side); g.moveTo(ax, y); g.lineTo(ax + side, y);
    }
    g.stroke();
  }
  for (const wtr of map.water) {          // x, z, surface, radius
    const [x, y] = toScreen(wtr[0], wtr[1]); g.fillStyle = "rgba(60,120,190,.55)"; g.beginPath(); g.arc(x, y, wtr[3] * cam.scale, 0, 7); g.fill();
  }
  for (const r of map.ribbons) {
    const [x0, y0] = toScreen(r.start[0], r.start[2]), [x1, y1] = toScreen(r.end[0], r.end[2]);
    g.strokeStyle = hex(r.color); g.lineWidth = Math.max(1, r.width * cam.scale); g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
  }
  g.lineWidth = 1;
  // the blocks, lowest top first, so what stands highest is seen
  const order = map.blocks.map((b, i) => i).sort((a, b) => map.blocks[a].height - map.blocks[b].height || a - b);
  for (const i of order) {
    const b = map.blocks[i], [x0, y0] = toScreen(b.x0, b.z0), [x1, y1] = toScreen(b.x1, b.z1);
    g.globalAlpha = b.listedSolid ? 1 : 0.55;
    g.fillStyle = hex(b.color); g.fillRect(x0, y0, x1 - x0, y1 - y0);
    g.globalAlpha = 1;
    g.strokeStyle = b.listedSolid ? "rgba(0,0,0,.55)" : "rgba(255,255,255,.18)"; g.strokeRect(x0 + .5, y0 + .5, x1 - x0 - 1, y1 - y0 - 1);
  }
  for (const p of map.pines) { const [x, y] = toScreen(p[0], p[1]); g.fillStyle = "#2f6b3a"; g.beginPath(); g.arc(x, y, Math.max(2, p[3] * cam.scale), 0, 7); g.fill(); }   // x, z, bottom, radius
  for (const v of map.vehicles) { const [x, y] = toScreen(v.at[0], v.at[1]); g.fillStyle = "#c9c27a"; g.fillRect(x - 5, y - 3, 10, 6); }       // kind; x, z, yaw
  if (selected) {
    const [x0, y0] = toScreen(selected.x0, selected.z0), [x1, y1] = toScreen(selected.x1, selected.z1);
    g.strokeStyle = "#5bd9de"; g.lineWidth = 2; g.strokeRect(x0, y0, x1 - x0, y1 - y0); g.lineWidth = 1;
    g.fillStyle = "#5bd9de";
    for (const [hx, hy] of handles(selected)) { const [sx, sy] = toScreen(hx, hy); g.fillRect(sx - 4, sy - 4, 8, 8); }
  }
  map.spawns.forEach((s, i) => {
    const [x, y] = toScreen(s[0], s[1]);
    g.fillStyle = "#ffb455"; g.beginPath(); g.arc(x, y, 9, 0, 7); g.fill();
    // facing: yaw 0 looks to -z (up the plan); the yaw turns to the right
    g.strokeStyle = "#ffb455"; g.lineWidth = 2; g.beginPath(); g.moveTo(x, y); g.lineTo(x + 18 * Math.sin(s[2]), y - 18 * Math.cos(s[2])); g.stroke(); g.lineWidth = 1;
    g.fillStyle = "#0a1116"; g.font = "bold 12px Segoe UI, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(String(i + 1), x, y + 1);
  });
  if (drag && drag.kind === "draw") {
    const [x0, y0] = toScreen(drag.x0, drag.z0), [x1, y1] = toScreen(drag.x, drag.z);
    g.setLineDash([5, 4]); g.strokeStyle = "#ffb455"; g.strokeRect(x0, y0, x1 - x0, y1 - y0); g.setLineDash([]);
  }
}
// the eight resize handles: corners and edge middles, as (x, z)
function handles(b) {
  const mx = (b.x0 + b.x1) / 2, mz = (b.z0 + b.z1) / 2;
  return [[b.x0, b.z0], [mx, b.z0], [b.x1, b.z0], [b.x1, mz], [b.x1, b.z1], [mx, b.z1], [b.x0, b.z1], [b.x0, mz]];
}

// --- the pointer ---------------------------------------------------------------------------------
let drag = null;
function pick(x, z) {        // the block seen at (x, z): the highest top
  let best = null;
  for (const b of map.blocks)
    if (x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1 && (!best || b.height > best.height)) best = b;
  return best;
}
canvas.addEventListener("contextmenu", (e) => e.preventDefault());
canvas.addEventListener("pointerdown", (e) => {
  if (!map) return;
  canvas.setPointerCapture(e.pointerId); canvas.focus();
  const [x, z] = toWorld(e.offsetX * devicePixelRatio, e.offsetY * devicePixelRatio);
  if (e.button === 2 || e.button === 1) { drag = { kind: "pan", sx: e.offsetX, sy: e.offsetY, cx: cam.x, cz: cam.z }; return; }
  const spawn = map.spawns.findIndex((s) => Math.hypot(s[0] - x, s[1] - z) * cam.scale < 11);
  if (spawn >= 0) { remember(); drag = { kind: e.shiftKey ? "turn" : "spawn", spawn }; return; }
  if (tool === "block") { drag = { kind: "draw", x0: snap(x), z0: snap(z), x: snap(x), z: snap(z) }; return; }
  if (selected) {
    const k = handles(selected).findIndex(([hx, hz]) => Math.abs(hx - x) * cam.scale < 7 && Math.abs(hz - z) * cam.scale < 7);
    if (k >= 0) { remember(); drag = { kind: "resize", handle: k }; return; }
  }
  selected = pick(x, z);
  if (selected) { remember(); drag = { kind: "move", dx: x - selected.x0, dz: z - selected.z0, moved: false }; }
  changed();
});
canvas.addEventListener("pointermove", (e) => {
  if (!map) return;
  const [x, z] = toWorld(e.offsetX * devicePixelRatio, e.offsetY * devicePixelRatio);
  $("where").textContent = `x ${x.toFixed(1)}  z ${z.toFixed(1)}  ground ${M.groundAt(map, x, z).toFixed(2)}`;
  if (!drag) return;
  if (drag.kind === "pan") { cam.x = drag.cx - (e.offsetX - drag.sx) * devicePixelRatio / cam.scale; cam.z = drag.cz - (e.offsetY - drag.sy) * devicePixelRatio / cam.scale; draw(); return; }
  if (drag.kind === "spawn") { const s = map.spawns[drag.spawn]; s[0] = snap(x); s[1] = snap(z); }
  else if (drag.kind === "turn") { const s = map.spawns[drag.spawn]; s[2] = Math.atan2(x - s[0], -(z - s[1])); }
  else if (drag.kind === "draw") { drag.x = snap(x); drag.z = snap(z); }
  else if (drag.kind === "move") {
    const wdt = selected.x1 - selected.x0, dpt = selected.z1 - selected.z0;
    selected.x0 = snap(x - drag.dx); selected.z0 = snap(z - drag.dz); selected.x1 = selected.x0 + wdt; selected.z1 = selected.z0 + dpt; drag.moved = true;
  } else if (drag.kind === "resize") {
    const k = drag.handle, sx = snap(x), sz = snap(z);
    if (k === 0 || k === 6 || k === 7) selected.x0 = Math.min(sx, selected.x1 - 0.25);
    if (k === 2 || k === 3 || k === 4) selected.x1 = Math.max(sx, selected.x0 + 0.25);
    if (k === 0 || k === 1 || k === 2) selected.z0 = Math.min(sz, selected.z1 - 0.25);
    if (k === 4 || k === 5 || k === 6) selected.z1 = Math.max(sz, selected.z0 + 0.25);
  }
  changed();
});
canvas.addEventListener("pointerup", () => {
  if (drag && drag.kind === "draw") {
    const x0 = Math.min(drag.x0, drag.x), x1 = Math.max(drag.x0, drag.x), z0 = Math.min(drag.z0, drag.z), z1 = Math.max(drag.z0, drag.z);
    if (x1 - x0 >= 0.25 && z1 - z0 >= 0.25) {
      remember();
      const ground = M.groundAt(map, (x0 + x1) / 2, (z0 + z1) / 2), like = selected;
      const b = { x0, z0, x1, z1, bottom: ground, height: ground + (like ? like.height - like.bottom : 3), color: like ? like.color : 0x8a8f86,
                  solid: true, listedSolid: true, overview: (x1 - x0) * (z1 - z0) >= 4 };
      map.blocks.push(b); selected = b;
    }
  } else if (drag && drag.kind === "move" && !drag.moved) undo.pop();
  drag = null;
  changed();
});
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  const [x, z] = toWorld(e.offsetX * devicePixelRatio, e.offsetY * devicePixelRatio);
  cam.scale = Math.max(0.2, Math.min(80, cam.scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
  const [nx, nz] = toWorld(e.offsetX * devicePixelRatio, e.offsetY * devicePixelRatio);
  cam.x += x - nx; cam.z += z - nz;
  draw();
}, { passive: false });
addEventListener("keydown", (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); restore(undo, redo); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); restore(redo, undo); }
  else if ((e.key === "Delete" || e.key === "Backspace") && selected) { e.preventDefault(); removeSelected(); }
  else if (e.key === "v" || e.key === "V") setTool("select");
  else if (e.key === "b" || e.key === "B") setTool("block");
  else if (e.key === "Escape") { selected = null; changed(); }
});
function setTool(t) { tool = t; $("toolSelect").setAttribute("aria-pressed", String(t === "select")); $("toolBlock").setAttribute("aria-pressed", String(t === "block")); }
function removeSelected() { remember(); map.blocks.splice(map.blocks.indexOf(selected), 1); selected = null; changed(); }

// --- the panel ------------------------------------------------------------------------------------
$("toolSelect").onclick = () => setTool("select");
$("toolBlock").onclick = () => setTool("block");
$("base").replaceChildren(...MAP_TITLES.map((t, i) => Object.assign(document.createElement("option"), { value: String(i), textContent: t })));
$("fresh").onclick = () => { open(records[Number($("base").value)], Number($("base").value)); status(`Opened ${MAP_TITLES[base]}.`); };
$("clear").onclick = () => {
  remember();
  // keep what the ground needs: the blocks at or below the ground (plates), none of the rest
  map.blocks = map.blocks.filter((b) => !b.listedSolid && b.height <= M.groundAt(map, (b.x0 + b.x1) / 2, (b.z0 + b.z1) / 2) + 0.05);
  selected = null; changed(); status("Emptied: the ground stays; draw new blocks with the Block tool.");
};
$("name").oninput = () => { map.name = $("name").value; changed(); };
$("name").onfocus = () => remember();
const field = (id, apply) => {
  $(id).onfocus = () => remember();
  $(id).onchange = () => { const v = Number($(id).value); if (selected && Number.isFinite(v)) apply(v); changed(); };
};
for (const k of ["x0", "x1", "z0", "z1", "bottom"]) field(k, (v) => { selected[k] = v; });
field("top", (v) => { selected.height = v; });
$("color").onfocus = () => remember();
$("color").oninput = () => { if (selected) { selected.color = parseInt($("color").value.slice(1), 16); draw(); } };
$("solid").onchange = () => { if (selected) { remember(); selected.listedSolid = selected.solid = $("solid").checked; changed(); } };
$("overview").onchange = () => { if (selected) { remember(); selected.overview = $("overview").checked; changed(); } };
$("duplicate").onclick = () => {
  if (!selected) return;
  remember();
  const b = { ...selected, x0: selected.x0 + 2, x1: selected.x1 + 2, z0: selected.z0 + 2, z1: selected.z1 + 2 };
  map.blocks.push(b); selected = b; changed();
};
$("remove").onclick = () => { if (selected) removeSelected(); };
$("undo").onclick = () => restore(undo, redo);
$("redo").onclick = () => restore(redo, undo);
$("save").onclick = () => {
  const all = savedMaps().filter((m) => m.name !== map.name);
  all.unshift({ name: map.name, base, record: b64(M.encodeRecord(map)) });
  try { localStorage.setItem(SAVED_KEY, JSON.stringify(all.slice(0, 20))); status(`Saved ${map.name} in this browser.`); }
  catch { status("This browser would not keep it (no room): export a file instead."); }
  listSaved();
};
$("export").onclick = () => {
  const bytes = M.fileBytes(base, M.encodeRecord(map));
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" })),
    download: (map.name.replace(/[^A-Za-z0-9 _-]+/g, "").trim() || "map") + ".chadsmap" });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  status("Exported.");
};
$("import").onclick = () => $("file").click();
$("file").onchange = async () => {
  const f = $("file").files[0]; $("file").value = "";
  if (!f) return;
  try { const { base: b, record } = M.readFile(await f.arrayBuffer()); open(record, b); status(`Imported ${map.name}.`); }
  catch (e) { status("That file is not a map this editor can read."); }
};
$("play").onclick = () => {
  if (M.problems(map).length) return;
  try { sessionStorage.setItem(PLAY_KEY, JSON.stringify({ base, name: map.name, record: b64(M.encodeRecord(map)) })); }
  catch { status("This browser would not hand the map to the game."); return; }
  location.href = "index.html?custom=1";
};

function resize() {
  const r = canvas.getBoundingClientRect();
  canvas.width = Math.max(1, Math.round(r.width * devicePixelRatio)); canvas.height = Math.max(1, Math.round(r.height * devicePixelRatio));
  draw();
}
new ResizeObserver(resize).observe(canvas);

const pack = await fetch("data/arena-worlds.pack").then((r) => { if (!r.ok) throw new Error("the maps could not be loaded"); return r.arrayBuffer(); });
records = worldRecords(pack);
listSaved();
let start = null;
try { start = JSON.parse(sessionStorage.getItem(PLAY_KEY) || "null"); } catch { start = null; }
if (start) { try { open(unb64(start.record), start.base); status(`Back from playing ${start.name}.`); } catch { open(records[0], 0); } }
else open(records[0], 0);
resize(); fit(); draw();
