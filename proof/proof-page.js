import { MAP_KEYS, MAP_TITLES } from "../engine/world.js";
const $ = (id) => document.getElementById(id);
const get = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(u); return r.arrayBuffer(); };
const json = async (u) => JSON.parse(new TextDecoder().decode(await get(u)));
const rows = {};
for (const [i, key] of MAP_KEYS.entries()) {
  const tr = document.createElement("tr");
  tr.innerHTML = `<td>${MAP_TITLES[i]}</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td>`;
  $("table").appendChild(tr); rows[key] = tr.children;
}
async function run() {
  $("run").disabled = true;
  const [match, matchMeta, tiles, tilesMeta, worlds, ref] = await Promise.all([get("../modules/world-match-web.wasm"), json("../modules/world-match-web.json"),
    get("../modules/world-match-tiles.wasm"), json("../modules/world-match-tiles.json"), get("../data/arena-worlds.pack"), json("native-hashes.json")]);
  const started = performance.now();
  const results = {};
  const worker = new Worker(new URL("./proof-worker.js", import.meta.url), { type: "module" });
  const maps = new URLSearchParams(location.search).get("maps")?.split(",") || MAP_KEYS;
  window.__proof = { results, done: false };
  worker.onmessage = (e) => {
    const m = e.data, c = rows[m.key];
    if (m.type === "tiles") c[1].textContent = `building ${(100 * m.fraction).toFixed(0)}%`;
    else if (m.type === "battle") { c[3].textContent = m.tick; c[4].textContent = m.differ; c[5].textContent = m.botsDiffer; }
    else if (m.type === "result") {
      results[m.key] = { tiles: m.tiles, battle: m.battle };
      const ok = (b) => `<span class="${b ? "ok" : "bad"}">${b ? "yes" : "NO"}</span>`;
      c[1].textContent = `${m.tiles.build_ms} ms`; c[2].innerHTML = ok(m.tiles.sha256_equal && m.tiles.stream_equal);
      c[3].textContent = m.battle.ticks;
      c[4].innerHTML = ok(m.battle.state_hash_differences === 0).replace(/yes|NO/, m.battle.state_hash_differences);
      c[5].innerHTML = ok(m.battle.bots_hash_differences === 0).replace(/yes|NO/, m.battle.bots_hash_differences);
      c[6].innerHTML = ok(m.battle.stream_equal); c[7].textContent = m.battle.ms_per_tick;
    } else if (m.type === "done" || m.type === "error") {
      const all = Object.values(results);
      const pass = m.type === "done" && all.length === maps.length && all.every((r) => r.tiles.sha256_equal && r.tiles.stream_equal
        && r.battle.state_hash_differences === 0 && r.battle.bots_hash_differences === 0 && r.battle.stream_equal && r.battle.ticks >= 1800);
      const report = { schema: "chads.web-game.browser-proof.v1", pass, error: m.message || null, userAgent: navigator.userAgent,
                       seconds: +((performance.now() - started) / 1000).toFixed(1), seed: ref.seed, ticks: ref.ticks,
                       match_wasm_sha256: ref.match_wasm_sha256, results };
      $("verdict").innerHTML = pass ? `<h2 class="ok">PASS: identical on every tick of every map</h2>` : `<h2 class="bad">FAIL</h2>`;
      $("json").textContent = JSON.stringify(report, null, 1);
      window.__proof = { results, done: true, report };
    }
  };
  worker.postMessage({ match, matchMeta, tiles, tilesMeta, worlds, ref, maps }, [match, tiles, worlds]);
}
$("run").onclick = run;
if (new URLSearchParams(location.search).get("run")) run();
