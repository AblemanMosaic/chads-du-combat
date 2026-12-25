// A shipped Mosaic module's files (modules/NAME.wasm and .json), for files that a worker imports
// as well as the page and the Node tools. Node reads the files; the page fetches them. A worker
// reads them with a synchronous request instead: a module worker that is still waiting at a
// top-level await when its first message arrives has no handler yet and loses it, so nothing may
// be awaited on that path. Returns { module, meta }.
export async function shipped(name) {
  const at = (ext) => new URL("../modules/" + name + "." + ext, import.meta.url);
  let wasm, meta;
  if (typeof process !== "undefined" && process.versions && process.versions.node) {
    const fs = await import("node:fs");
    wasm = fs.readFileSync(at("wasm")); meta = JSON.parse(fs.readFileSync(at("json"), "utf8"));
  } else if (typeof WorkerGlobalScope !== "undefined" && globalThis instanceof WorkerGlobalScope) {
    const grab = (ext, type) => {
      const x = new XMLHttpRequest();
      x.open("GET", at(ext), false); x.responseType = type; x.send();
      if (x.status !== 200 || !x.response) throw new Error(name + "." + ext + ": " + x.status);
      return x.response;
    };
    wasm = grab("wasm", "arraybuffer"); meta = grab("json", "json");
  } else {
    const grab = async (ext) => { const r = await fetch(at(ext)); if (!r.ok) throw new Error(name + "." + ext + ": " + r.status); return r; };
    wasm = await (await grab("wasm")).arrayBuffer(); meta = await (await grab("json")).json();
  }
  return { module: new WebAssembly.Module(wasm), meta };
}
