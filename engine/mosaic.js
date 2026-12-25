// A Mosaic module on WebAssembly: one instance whose memory (input, output, arenas) persists from
// run to run, as the native cells do. The .wasm files are the r003 compiler's output
// (`(target wasm)`), byte-identical to the JS target sh2-wasm-f64.js (build/BUILD-MODULES.json);
// the .json beside each holds its layout (input capacity, output base, fuel envelope).
// The run rules are sh2-wasm-f64.js instantiate()'s: fuel reset per run, a halt sets the
// exported `halt` global and traps; the result is the output length, or -halt.

export class MosaicInstance {
  // exports: for a platform module, the exports of the instance its binding layer made.
  constructor(module, meta, exports = null) {
    this.meta = meta;
    this.fuel = BigInt(meta.fuel);
    this.x = exports || new WebAssembly.Instance(module, {}).exports;
    this.inputCap = meta.inputCap;
    this.outputBase = meta.outputBase;
    this.outputCap = meta.outputCap;
    this.refresh();
  }
  refresh() { this.bytes = new Uint8Array(this.x.memory.buffer); this.data = new DataView(this.x.memory.buffer); }
  // Input bytes already at 0..length: {halt, length, used}; the output stays in memory at outputBase.
  runLength(length) {
    if (length < 0 || length > this.inputCap) throw new Error("input exceeds the module's bound");
    const x = this.x;
    x.inputLength.value = BigInt(length);
    x.fuel.value = this.fuel;
    x.halt.value = 0;
    let result;
    try {
      result = x.run();
    } catch (error) {
      if (!x.halt.value) throw error;
      result = -BigInt(x.halt.value);
    }
    if (this.bytes.buffer !== x.memory.buffer) this.refresh();
    const used = this.fuel - x.fuel.value;
    if (result < 0n) return { halt: Number(-result), length: 0, used };
    if (result > BigInt(this.outputCap)) throw new Error("output exceeds the declared bound");
    return { halt: 0, length: Number(result), used };
  }
  // Copies input in, runs, and returns a copy of the output (or throws on a halt).
  run(input) {
    this.bytes.set(input, 0);
    const r = this.runLength(input.length);
    if (r.halt) { const e = new Error(`Mosaic module halted ${r.halt}`); e.halt = r.halt; throw e; }
    return { output: this.bytes.slice(this.outputBase, this.outputBase + r.length), used: r.used };
  }
  // The output region as a view (valid until the next run).
  outputView(length) { return this.bytes.subarray(this.outputBase, this.outputBase + length); }
  memoryCopy() { return this.bytes.slice(); }
  memoryRestore(copy) { this.bytes.set(copy); }
}

export async function compileModule(source) {
  // source: ArrayBuffer/Uint8Array of the .wasm
  return WebAssembly.compile(source);
}

// Little helpers for command words (u64 little-endian).
export class Words {
  constructor(capacity) { this.buffer = new ArrayBuffer(capacity); this.view = new DataView(this.buffer); this.u8 = new Uint8Array(this.buffer); this.at = 0; }
  reset() { this.at = 0; return this; }
  w(value) { // a non-negative integer below 2^53, or a BigInt
    if (typeof value === "bigint") this.view.setBigUint64(this.at, BigInt.asUintN(64, value), true);
    else { this.view.setUint32(this.at, value >>> 0, true); this.view.setUint32(this.at + 4, Math.floor(value / 4294967296) >>> 0, true); }
    this.at += 8; return this;
  }
  i(value) { this.view.setBigInt64(this.at, BigInt(value), true); this.at += 8; return this; }
  f(value) { this.view.setFloat64(this.at, value, true); this.at += 8; return this; }
  bytes(data) { this.u8.set(data, this.at); this.at += data.length; const pad = (-data.length) & 7; this.u8.fill(0, this.at, this.at + pad); this.at += pad; return this; }
  view8() { return this.u8.subarray(0, this.at); }
}

// A shipped module by name, compiled, with its layout: site/modules/<name>.wasm and .json, read
// from disk under Node and fetched in the browser. For wrappers that must load their own module.
export async function loadModule(name) {
  const wasm = new URL(`../modules/${name}.wasm`, import.meta.url), json = new URL(`../modules/${name}.json`, import.meta.url);
  if (wasm.protocol === "file:") {
    const fs = await import("node:fs");
    return { module: new WebAssembly.Module(fs.readFileSync(wasm)), meta: JSON.parse(fs.readFileSync(json, "utf8")) };
  }
  const [bytes, meta] = await Promise.all([fetch(wasm).then((r) => r.arrayBuffer()), fetch(json).then((r) => r.json())]);
  return { module: await WebAssembly.compile(bytes), meta };
}
