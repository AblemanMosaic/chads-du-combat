/* Mosaic SH2 f64 -> WebAssembly target (stage W1, local candidate, not installed).

   Derived from Mosaic Polyglot R027 web/sh2-wasm.js (the integer bounded-stream SH2 target,
   sha256 2d11ee6d290db810a93b0332e96cf082451057a7e2ec022e98820c53812bc2ac). This target takes
   the language of the Chads f64 r002 compiler (mosaic.sh2.win64.f64.r002) and keeps the
   observable rules of its Win64 code:

   - fuel: 1 per executed statement, and 1 per while-loop test (the failing test included);
     running out halts with code 8;
   - guards halt with the native codes: 4 index out of range, 5 float conversion or maths
     domain, 6 division by zero, 7 shift count >= the type's width, 8 fuel, 9 loop limit,
     10 or the given code for require;
   - u8 and u32 arithmetic wraps to its width; `and`/`or` evaluate both sides, `andthen`/
     `orelse` short-circuit;
   - fsin/fcos are Mosaic's own (source/mosaic_libm.py model, same operations in the same
     order); ffma is exact (a port of musl's integer fma, MIT licence) because WebAssembly has
     no fused multiply-add.

   The source must already be accepted by the r002 compiler: this target re-derives types but
   does not repeat every front-end refusal. A halt sets the exported global `halt` and traps.

   Memory: input bytes at 0, output bytes at the input capacity, then each arena with one
   8-byte slot per field per record. Exports: run (the entry), memory, inputLength, fuel, halt. */
"use strict";

const Sh2WasmF64 = (() => {
  const VERSION = "mosaic.sh2.wasm.f64.w4.local-candidate";
  const I32 = 0x7f, I64 = 0x7e, F64 = 0x7c, VOID = 0x40;
  const MAGIC = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
  const G_INPUT = 0, G_FUEL = 1, G_HALT = 2;
  const encoder = new TextEncoder();

  function refuse(detail) { throw new Error("SH2 f64 WASM target refused " + detail); }
  function invariant(condition, detail) { if (!condition) refuse(detail); }

  // ---- encoding ------------------------------------------------------------------------------
  function uleb(n) {
    n = BigInt(n);
    invariant(n >= 0n, "negative unsigned LEB");
    const out = [];
    do { let b = Number(n & 127n); n >>= 7n; if (n) b |= 128; out.push(b); } while (n);
    return out;
  }
  function sleb(n) {
    n = BigInt.asIntN(64, BigInt(n));
    const out = [];
    for (;;) {
      const b = Number(n & 127n);
      n >>= 7n;
      if ((n === 0n && !(b & 64)) || (n === -1n && (b & 64))) { out.push(b); return out; }
      out.push(b | 128);
    }
  }
  const vec = items => uleb(items.length).concat(items.flat());
  const section = (id, bytes) => [id, ...uleb(bytes.length), ...bytes];
  const str = s => vec(Array.from(encoder.encode(s)));
  const le64 = bits => {
    bits = BigInt.asUintN(64, BigInt(bits));
    const out = [];
    for (let k = 0n; k < 8n; k++) out.push(Number((bits >> (8n * k)) & 255n));
    return out;
  };
  const scratch = new DataView(new ArrayBuffer(8));
  const bitsOfNumber = x => { scratch.setFloat64(0, x, true); return scratch.getBigUint64(0, true); };

  // ---- byte combinators (shared by the program compiler and the library) ---------------------
  const X = i => [0x20, ...uleb(i)];
  const SET = (i, e) => [...e, 0x21, ...uleb(i)];
  const TEE = i => [0x22, ...uleb(i)];
  const K = v => [0x42, ...sleb(v)];
  const C = bits => [0x44, ...le64(bits)];
  const Cn = x => C(bitsOfNumber(x));
  const GG = i => [0x23, ...uleb(i)];
  const GS = i => [0x24, ...uleb(i)];
  const bin = code => (a, b) => [...a, ...b, code];
  const F = {add: bin(0xa0), sub: bin(0xa1), mul: bin(0xa2), div: bin(0xa3),
             eq: bin(0x61), lt: bin(0x63), ge: bin(0x66)};
  const N = {add: bin(0x7c), sub: bin(0x7d), mul: bin(0x7e), and: bin(0x83), or: bin(0x84),
             xor: bin(0x85), shl: bin(0x86), shr: bin(0x88), eq: bin(0x51), ne: bin(0x52),
             ltS: bin(0x53), ltU: bin(0x54), gtS: bin(0x55), gtU: bin(0x56), geS: bin(0x59),
             geU: bin(0x5a)};
  const OR32 = bin(0x72);
  const IF = (cond, then, otherwise = []) =>
    [...cond, 0x04, VOID, ...then.flat(Infinity), ...(otherwise.length ? [0x05, ...otherwise.flat(Infinity)] : []), 0x0b];
  const RET = e => [...e, 0x0f];
  const EQZ = e => [...e, 0x50];                // i64 == 0, as i32
  const NZ = e => [...e, 0x50, 0x45];           // i64 != 0, as i32
  const B2I = e => [...e, 0xad];                // i32 -> i64 (0 or 1)
  const NE0 = e => B2I(NZ(e));                  // C's !!e, as i64
  const BITS = e => [...e, 0xbd];
  const FLT = e => [...e, 0xbf];
  const CLZ = e => [...e, 0x79];
  const CVT = e => [...e, 0xb9];
  const HALT = code => [0x41, ...sleb(code), ...GS(G_HALT), 0x00];

  // ---- Mosaic sin/cos (source/mosaic_libm.py model) -----------------------------------------
  const HW = (hi, lo) => (BigInt(hi) << 32n) | BigInt(lo);
  const INVPIO2 = HW(0x3FE45F30, 0x6DC9C883);
  const PIO2_1 = HW(0x3FF921FB, 0x54400000), PIO2_1T = HW(0x3DD0B461, 0x1A626331);
  const PIO2_2 = HW(0x3DD0B461, 0x1A600000), PIO2_2T = HW(0x3BA3198A, 0x2E037073);
  const PIO2_3 = HW(0x3BA3198A, 0x2E000000), PIO2_3T = HW(0x397B839A, 0x252049C1);
  const S = [HW(0xBFC55555, 0x55555549), HW(0x3F811111, 0x1110F8A6), HW(0xBF2A01A0, 0x19C161D5),
             HW(0x3EC71DE3, 0x57B1FE7D), HW(0xBE5AE5E6, 0x8A2B9CEB), HW(0x3DE5D93A, 0x5ACFD57C)];
  const CC = [HW(0x3FA55555, 0x5555554C), HW(0xBF56C16C, 0x16C15177), HW(0x3EFA01A0, 0x19CB1590),
              HW(0xBE927E4F, 0x809C52AD), HW(0x3E21EE9E, 0xBDB4B1C4), HW(0xBDA8FAE9, 0xBE8838D4)];
  const HALF = bitsOfNumber(0.5), ONE = bitsOfNumber(1.0), QX_BIG = bitsOfNumber(0.28125);
  const DOMAIN = 0x413921FC00000000n;
  const ABS = 0x7FFFFFFFFFFFFFFFn;

  function libFunction(params, result, build) {
    const locals = [];
    const local = type => { locals.push(type); return params.length + locals.length - 1; };
    const code = build(local).flat(Infinity);
    return {params, result, locals, code: [...code, 0x00]};
  }

  // trig(x, cosine) -> f64: Mosaic's fsin (cosine = 0) and fcos (cosine = 1)
  const trig = () => libFunction([F64, I64], F64, local => {
    const x = 0, cos = 1;
    const fn = local(F64), n = local(I64), r = local(F64), w = local(F64), y0 = local(F64),
          y1 = local(F64), t = local(F64), j = local(I64), q = local(I64), res = local(F64),
          z = local(F64), v = local(F64), rr = local(F64), high = local(I64), qx = local(F64);
    const expo = e => N.and(N.shr(BITS(e), K(52)), K(0x7ff));
    const step = (p, pt) => [
      SET(t, X(r)), SET(w, F.mul(X(fn), C(p))), SET(r, F.sub(X(t), X(w))),
      SET(w, F.sub(F.mul(X(fn), C(pt)), F.sub(F.sub(X(t), X(r)), X(w)))),
      SET(y0, F.sub(X(r), X(w)))];
    // Horner chains: horner([k1..kn]) = k1 + z*(k2 + z*(... + z*kn))
    const horner = ks => ks.length === 1 ? C(ks[0]) : F.add(C(ks[0]), F.mul(X(z), horner(ks.slice(1))));
    // ksin: x - ((z*(0.5*y - v*r) - y) - v*S1), r = S2 + z*(S3 + z*(S4 + z*(S5 + z*S6)))
    const sinInner = F.mul(X(z), F.sub(F.mul(C(HALF), X(y1)), F.mul(X(v), X(rr))));
    const ksin = [
      SET(z, F.mul(X(y0), X(y0))), SET(v, F.mul(X(z), X(y0))),
      SET(rr, horner(S.slice(1))),
      SET(res, F.sub(X(y0), F.sub(F.sub(sinInner, X(y1)), F.mul(X(v), C(S[0])))))];
    const zr_xy = F.sub(F.mul(X(z), X(rr)), F.mul(X(y0), X(y1)));
    // kcos: r = z*(C1 + z*(C2 + ... + z*C6))
    const kcos = [
      SET(z, F.mul(X(y0), X(y0))),
      SET(rr, F.mul(X(z), horner(CC))),
      SET(high, N.shr(N.and(BITS(X(y0)), K(ABS)), K(32))),
      IF(N.ltU(X(high), K(0x3FD33333)),
         [SET(res, F.sub(C(ONE), F.sub(F.mul(C(HALF), X(z)), zr_xy)))],
         [IF(N.gtU(X(high), K(0x3FE90000)),
             [SET(qx, C(QX_BIG))],
             [SET(qx, FLT(N.shl(N.sub(X(high), K(0x00200000)), K(32))))]),
          SET(res, F.sub(F.sub(C(ONE), X(qx)), F.sub(F.sub(F.mul(C(HALF), X(z)), X(qx)), zr_xy)))])];
    return [
      ...IF(N.geU(N.and(BITS(X(x)), K(ABS)), K(DOMAIN)), [HALT(5)]),
      ...SET(fn, F.add([...F.mul(X(x), C(INVPIO2)), 0x9e], C(0n))),
      ...SET(n, [...X(fn), 0xb0]),
      ...SET(r, F.sub(X(x), F.mul(X(fn), C(PIO2_1)))),
      ...SET(w, F.mul(X(fn), C(PIO2_1T))),
      ...SET(y0, F.sub(X(r), X(w))),
      ...SET(j, expo(X(x))),
      ...IF(N.gtS(N.sub(X(j), expo(X(y0))), K(16)), [
        ...step(PIO2_2, PIO2_2T),
        IF(N.gtS(N.sub(X(j), expo(X(y0))), K(49)), step(PIO2_3, PIO2_3T))]),
      ...SET(y1, F.sub(F.sub(X(r), X(y0)), X(w))),
      ...SET(q, N.and(N.add(X(n), X(cos)), K(3))),
      ...IF(EQZ(N.and(X(q), K(1))), ksin, kcos),
      ...IF(NZ(N.and(X(q), K(2))), [SET(res, [...X(res), 0x9a])]),
      ...RET(X(res))];
  });

  // fma(a, b, c) = a*b + c with one rounding: musl src/math/fma.c (generic), with one change:
  // a zero c with finite non-zero a and b returns a*b, so a product that rounds to -0 stays -0.
  // nan2(a, b) -> f64: the NaN an x64 SSE operation gives once its raw result is a NaN. Called only
  // then. The first NaN operand, quieted; with no NaN operand (an invalid operation such as 0/0,
  // inf-inf, sqrt(-1)) the x64 default NaN. A unary operation passes its operand twice. Every
  // instruction here is bit-exact in WebAssembly, so the result is the same on every platform.
  const DEFAULT_NAN = 0xFFF8000000000000n, QUIET = 1n << 51n;
  const nan2 = () => libFunction([F64, F64], F64, () => [
    IF([...X(0), ...X(0), 0x62], [RET(FLT(N.or(BITS(X(0)), K(QUIET))))]),
    IF([...X(1), ...X(1), 0x62], [RET(FLT(N.or(BITS(X(1)), K(QUIET))))]),
    RET(C(DEFAULT_NAN))]);
  // An f64 operation, then the x64 NaN rule when its result is a NaN: f(a, b) with a and b already
  // evaluated into the locals A and B.
  const CANON = (op, A, B, R, nanIndex) => [...X(A), ...X(B), op, 0x21, ...uleb(R), ...X(R), ...X(R), 0x62,
    0x04, F64, ...X(A), ...X(B), 0x10, ...uleb(nanIndex), 0x05, ...X(R), 0x0b];
  const CANON1 = (op, A, R, nanIndex) => [...X(A), op, 0x21, ...uleb(R), ...X(R), ...X(R), 0x62,
    0x04, F64, ...X(A), ...X(A), 0x10, ...uleb(nanIndex), 0x05, ...X(R), 0x0b];

  const fma = nanIndex => libFunction([F64, F64, F64], F64, local => {
    const a = 0, b = 1, c = 2;
    const L = () => local(I64);
    const ix = L(), mx = L(), ex = L(), sx = L(), my = L(), ey = L(), sy = L(), mz = L(), ez = L(),
          sz = L(), rhi = L(), rlo = L(), zhi = L(), zlo = L(), e = L(), d = L(), sign = L(), t = L(),
          nonzero = L(), i = L(), xlo = L(), xhi = L(), ylo = L(), yhi = L(), t1 = L(), t2 = L(),
          t3 = L(), n = L();
    const r = local(F64), cc = local(F64), y = local(F64);
    const pa = local(F64), pb = local(F64), pr = local(F64);
    // a*b + c on the zero, infinite and NaN operand paths with x64 vfmadd231sd's NaN rule: the
    // first NaN of a, b, c, quieted; with none, an invalid product or sum (inf*0, inf-inf) gives
    // the default NaN. (Checked against the native instruction by diff_native's nan_ffma.)
    const product = [...SET(pa, X(a)), ...SET(pb, X(b)), ...CANON(0xa2, pa, pb, pr, nanIndex)];
    const quietIf = v => IF([...X(v), ...X(v), 0x62], [RET(FLT(N.or(BITS(X(v)), K(QUIET))))]);
    const productPlusC = [quietIf(a), quietIf(b), quietIf(c),
      ...SET(pr, F.add(F.mul(X(a), X(b)), X(c))),
      IF([...X(pr), ...X(pr), 0x62], [RET(C(DEFAULT_NAN))]),
      ...X(pr)];
    const quietC = [...X(c), ...X(c), 0x62, 0x04, F64, ...FLT(N.or(BITS(X(c)), K(QUIET))), 0x05, ...X(c), 0x0b];
    const ZEROINFNAN = 0x7ff - 0x3ff - 52 - 1;
    const normalize = (p, m, ee, s) => [
      SET(ix, BITS(X(p))),
      SET(ee, N.shr(X(ix), K(52))),
      SET(s, N.and(X(ee), K(0x800))),
      SET(ee, N.and(X(ee), K(0x7ff))),
      IF(EQZ(X(ee)), [
        SET(ix, BITS(F.mul(X(p), Cn(2 ** 63)))),
        SET(ee, N.and(N.shr(X(ix), K(52)), K(0x7ff))),
        IF(EQZ(X(ee)), [SET(ee, K(0x800))], [SET(ee, N.sub(X(ee), K(63)))])]),
      SET(m, N.shl(N.or(N.and(X(ix), K((1n << 52n) - 1n)), K(1n << 52n)), K(1))),
      SET(ee, N.sub(X(ee), K(0x3ff + 52 + 1)))];
    const neg = v => [SET(v, N.sub(K(0), X(v)))];
    return [
      ...normalize(a, mx, ex, sx), ...normalize(b, my, ey, sy), ...normalize(c, mz, ez, sz),
      ...IF(OR32(N.geS(X(ex), K(ZEROINFNAN)), N.geS(X(ey), K(ZEROINFNAN))),
            [productPlusC, 0x0f]),
      ...IF(N.geS(X(ez), K(ZEROINFNAN)),
            [IF(N.gtS(X(ez), K(ZEROINFNAN)), [RET(product)], [RET(quietC)])]),
      // mul: (rhi, rlo) = mx * my
      ...SET(xlo, N.and(X(mx), K(0xffffffffn))), ...SET(xhi, N.shr(X(mx), K(32))),
      ...SET(ylo, N.and(X(my), K(0xffffffffn))), ...SET(yhi, N.shr(X(my), K(32))),
      ...SET(t1, N.mul(X(xlo), X(ylo))),
      ...SET(t2, N.add(N.mul(X(xlo), X(yhi)), N.mul(X(xhi), X(ylo)))),
      ...SET(t3, N.mul(X(xhi), X(yhi))),
      ...SET(rlo, N.add(X(t1), N.shl(X(t2), K(32)))),
      ...SET(rhi, N.add(N.add(X(t3), N.shr(X(t2), K(32))), B2I(N.gtU(X(t1), X(rlo))))),
      // align exponents
      ...SET(e, N.add(X(ex), X(ey))),
      ...SET(d, N.sub(X(ez), X(e))),
      ...IF(N.gtS(X(d), K(0)), [
        IF(N.ltS(X(d), K(64)), [
          SET(zlo, N.shl(X(mz), X(d))),
          SET(zhi, N.shr(X(mz), N.sub(K(64), X(d))))], [
          SET(zlo, K(0)), SET(zhi, X(mz)), SET(e, N.sub(X(ez), K(64))), SET(d, N.sub(X(d), K(64))),
          IF(NZ(X(d)), [
            IF(N.ltS(X(d), K(64)), [
              SET(rlo, N.or(N.or(N.shl(X(rhi), N.sub(K(64), X(d))), N.shr(X(rlo), X(d))),
                            NE0(N.shl(X(rlo), N.sub(K(64), X(d)))))),
              SET(rhi, N.shr(X(rhi), X(d)))], [
              SET(rlo, K(1)), SET(rhi, K(0))])])])], [
        SET(zhi, K(0)), SET(d, N.sub(K(0), X(d))),
        IF(EQZ(X(d)), [SET(zlo, X(mz))], [
          IF(N.ltS(X(d), K(64)), [
            SET(zlo, N.or(N.shr(X(mz), X(d)), NE0(N.shl(X(mz), N.sub(K(64), X(d))))))], [
            SET(zlo, K(1))])])]),
      // add
      ...SET(sign, N.xor(X(sx), X(sy))),
      ...SET(nonzero, K(1)),
      ...IF(EQZ(N.xor(X(sign), X(sz))), [
        SET(rlo, N.add(X(rlo), X(zlo))),
        SET(rhi, N.add(X(rhi), N.add(X(zhi), B2I(N.ltU(X(rlo), X(zlo))))))], [
        SET(t, X(rlo)),
        SET(rlo, N.sub(X(rlo), X(zlo))),
        SET(rhi, N.sub(N.sub(X(rhi), X(zhi)), B2I(N.ltU(X(t), X(rlo))))),
        IF(NZ(N.shr(X(rhi), K(63))), [
          ...neg(rlo),
          SET(rhi, N.sub(N.sub(K(0), X(rhi)), NE0(X(rlo)))),
          SET(sign, B2I(EQZ(X(sign))))]),
        SET(nonzero, NE0(X(rhi)))]),
      // top 63 bits of the result, the last one sticky
      ...IF(NZ(X(nonzero)), [
        SET(e, N.add(X(e), K(64))),
        SET(d, N.sub(CLZ(X(rhi)), K(1))),
        SET(rhi, N.or(N.or(N.shl(X(rhi), X(d)), N.shr(X(rlo), N.sub(K(64), X(d)))),
                      NE0(N.shl(X(rlo), X(d)))))], [
        IF(NZ(X(rlo)), [
          SET(d, N.sub(CLZ(X(rlo)), K(1))),
          IF(N.ltS(X(d), K(0)),
             [SET(rhi, N.or(N.shr(X(rlo), K(1)), N.and(X(rlo), K(1))))],
             [SET(rhi, N.shl(X(rlo), X(d)))])], [
          productPlusC, 0x0f])]),
      ...SET(e, N.sub(X(e), X(d))),
      // to double
      ...SET(i, X(rhi)),
      ...IF(NZ(X(sign)), [neg(i)]),
      ...SET(r, CVT(X(i))),
      ...IF(N.ltS(X(e), K(-1022 - 62)), [
        IF(N.eq(X(e), K(-1022 - 63)), [
          IF(NZ(X(sign)), [SET(cc, Cn(-(2 ** 63)))], [SET(cc, Cn(2 ** 63))]),
          IF(F.eq(X(r), X(cc)), [
            // minimum normal after rounding: DBL_MIN/FLT_MIN * (float)(0x0.ffffff8p-63*FLT_MIN*r)
            RET(F.mul(Cn(2 ** -896), [...F.mul(Cn((1 - 2 ** -25) * 2 ** -63 * 2 ** -126), X(r)), 0xb6, 0xbb]))]),
          IF(NZ(N.shl(X(rhi), K(53))), [
            SET(i, N.or(N.or(N.shr(X(rhi), K(1)), N.and(X(rhi), K(1))), K(1n << 62n))),
            IF(NZ(X(sign)), [neg(i)]),
            SET(r, CVT(X(i))),
            SET(r, F.sub(F.mul(Cn(2), X(r)), X(cc)))])], [
          SET(i, N.shl(N.or(N.shr(X(rhi), K(10)), NE0(N.shl(X(rhi), K(54)))), K(10))),
          IF(NZ(X(sign)), [neg(i)]),
          SET(r, CVT(X(i)))])]),
      // scalbn(r, e)
      ...SET(y, X(r)), ...SET(n, X(e)),
      ...IF(N.gtS(X(n), K(1023)), [
        SET(y, F.mul(X(y), Cn(2 ** 1023))), SET(n, N.sub(X(n), K(1023))),
        IF(N.gtS(X(n), K(1023)), [
          SET(y, F.mul(X(y), Cn(2 ** 1023))), SET(n, N.sub(X(n), K(1023))),
          IF(N.gtS(X(n), K(1023)), [SET(n, K(1023))])])], [
        IF(N.ltS(X(n), K(-1022)), [
          SET(y, F.mul(X(y), Cn(2 ** -969))), SET(n, N.add(X(n), K(969))),
          IF(N.ltS(X(n), K(-1022)), [
            SET(y, F.mul(X(y), Cn(2 ** -969))), SET(n, N.add(X(n), K(969))),
            IF(N.ltS(X(n), K(-1022)), [SET(n, K(-1022))])])])]),
      ...RET(F.mul(X(y), FLT(N.shl(N.add(K(0x3ff), X(n)), K(52)))))];
  });

  // ---- reading ---------------------------------------------------------------------------------
  function parse(source) {
    invariant(typeof source === "string", "source text");
    const text = source.replace(/;[^\n]*/g, "");
    const tokens = text.match(/[^\s()]+|[()]/g) || [];
    const stack = [[]];
    for (const token of tokens) {
      if (token === ")") {
        invariant(stack.length > 1, "unexpected close");
        const list = stack.pop();
        stack.at(-1).push(list);
      } else if (token === "(") {
        invariant(stack.length < 4096, "nesting limit");
        stack.push([]);
      } else {
        stack.at(-1).push(token);
      }
    }
    invariant(stack.length === 1 && stack[0].length === 1, "unclosed or multiple modules");
    return stack[0][0];
  }

  // nearest binary64 (ties to even) of [-]digits[.digits][e[+-]digits], normal range only
  function decimalBits(text) {
    const m = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(text);
    invariant(m, "float literal " + text);
    const sign = m[1] === "-" ? 1n << 63n : 0n;
    const digits = (m[2] + (m[3] || "")).replace(/^0+/, "");
    if (!digits) return sign;
    const exp10 = (m[4] ? Number(m[4]) : 0) - (m[3] ? m[3].length : 0);
    let num = BigInt(digits), den = 1n;
    if (exp10 >= 0) num *= 10n ** BigInt(exp10); else den = 10n ** BigInt(-exp10);
    let e2 = num.toString(2).length - den.toString(2).length - 52;
    const scaled = () => e2 >= 0 ? [num, den << BigInt(e2)] : [num << BigInt(-e2), den];
    let [p, q] = scaled();
    while (p / q >= (1n << 53n)) { e2++; [p, q] = scaled(); }
    while (p / q < (1n << 52n)) { e2--; [p, q] = scaled(); }
    let mant = p / q;
    const rem = p % q;
    if (2n * rem > q || (2n * rem === q && (mant & 1n))) mant++;
    if (mant === 1n << 53n) { mant >>= 1n; e2++; }
    const biased = BigInt(e2 + 52 + 1023);
    invariant(biased >= 1n && biased <= 2046n, "float literal outside the normal range " + text);
    return sign | (biased << 52n) | (mant - (1n << 52n));
  }

  const INT = new Set(["u8", "u32", "u64"]);
  const WIDTH = {u8: 8n, u32: 32n, u64: 64n};
  const MASK = {u8: 255n, u32: 0xffffffffn};
  const vt = type => type === "f64" ? F64 : I64;

  function uses(tree, names) {
    const seen = new Set();
    const walk = node => {
      if (typeof node === "string") { if (names.has(node)) seen.add(node); }
      else node.forEach(walk);
    };
    walk(tree);
    return seen;
  }

  // ---- compiling -------------------------------------------------------------------------------
  // options.nan: "x64" (default) gives every NaN the bits native x64 code gives it, on any
  // platform; "raw" leaves NaN bits to the platform, as WebAssembly allows (faster, x64 only).
  function compile(source, options_ = {}) {
    const nanMode = options_.nan || "x64";
    invariant(nanMode === "x64" || nanMode === "raw", "nan option " + nanMode);
    const tree = parse(source);
    const [keyword, moduleName, ...forms] = tree;
    invariant(keyword === "module" && typeof moduleName === "string", "module header");
    const options = new Map(), functions = [], calls = new Map(), arenas = new Map(), defines = new Map();
    for (const form of forms) {
      invariant(Array.isArray(form) && form.length > 0, "module form");
      const [kind, id] = form;
      if (kind === "fn") {
        invariant(!calls.has(id), "duplicate function " + id);
        calls.set(id, functions.length);
        functions.push(form);
      } else if (kind === "arena") {
        invariant(!arenas.has(id), "duplicate arena " + id);
        invariant(Array.isArray(form[3]) && form[3][0] === "record", "arena record " + id);
        const fields = form[3].slice(1).map(([field, type]) => {
          invariant(INT.has(type) || type === "f64" || type === "bool", "arena field type " + type);
          return {name: field, type};
        });
        invariant(fields.length > 0, "empty arena " + id);
        arenas.set(id, {size: Number(form[2]), fields});
      } else if (kind === "define") {
        invariant(!defines.has(id), "duplicate define " + id);
        defines.set(id, form[2]);
      } else {
        invariant(!options.has(kind), "duplicate option " + kind);
        options.set(kind, id);
      }
    }
    invariant(options.get("profile") === "sh2" && options.get("effects") === "bounded_stream",
              "profile or effects");
    const inputCap = Number(options.get("input")), outputCap = Number(options.get("output"));
    const fuel = BigInt(options.get("fuel"));
    invariant([inputCap, outputCap].every(n => Number.isInteger(n) && n > 0 && n <= 1 << 28),
              "stream capacities");
    invariant(fuel > 0n && fuel < 1n << 62n, "fuel");
    const outputBase = inputCap;
    let cursor = Math.ceil((outputBase + outputCap) / 8) * 8;
    const arenaBase = cursor;
    for (const arena of arenas.values()) {
      invariant(Number.isInteger(arena.size) && arena.size > 0, "arena extent");
      arena.base = cursor;
      cursor += arena.size * arena.fields.length * 8;
      invariant(cursor <= 1 << 30, "arena memory");
    }
    const entry = calls.get(options.get("entry"));
    invariant(entry !== undefined && functions[entry][2].length === 1, "entry signature");
    const signature = new Map(functions.map(form => {
      invariant(form[2][0] === "params" && form[3][0] === "locals" && form[4][0] === "returns",
                "function signature " + form[1]);
      return [form[1], {params: form[2].slice(1).map(([, t]) => t), returns: form[4][1]}];
    }));
    const used = uses(tree, new Set(["fsin", "fcos", "ffma"]));
    const library = [];
    const libIndex = {};
    libIndex.nan = functions.length + library.length; library.push(nan2());
    if (used.has("fsin") || used.has("fcos")) { libIndex.trig = functions.length + library.length; library.push(trig()); }
    if (used.has("ffma")) { libIndex.fma = functions.length + library.length; library.push(fma(libIndex.nan)); }

    function bodyFor([, id, params, locals, , block]) {
      const vars = new Map();
      for (const [n, t] of params.slice(1)) vars.set(n, {index: vars.size, type: t});
      const paramCount = vars.size;
      const localTypes = [];
      for (const [n, t] of locals.slice(1)) {
        invariant(!vars.has(n), "duplicate local " + n + " in " + id);
        vars.set(n, {index: paramCount + localTypes.length, type: t});
        localTypes.push(vt(t));
      }
      const temp = type => { localTypes.push(type); return paramCount + localTypes.length - 1; };
      const code = [];
      const emit = bytes => { for (const b of bytes) code.push(b); };
      const checkIf = (cond, haltCode) => emit(IF(cond, [HALT(haltCode)]));
      let scratch = null;    // A, B, R for the NaN rule: an operation's operands are already values
      const scr = () => scratch || (scratch = [temp(F64), temp(F64), temp(F64)]);
      const floatOp = (code, arity) => {
        if (nanMode === "raw") { emit([code]); return; }
        const [A, B, R] = scr();
        if (arity === 2) { emit([0x21, ...uleb(B), 0x21, ...uleb(A)]); emit(CANON(code, A, B, R, libIndex.nan)); }
        else { emit([0x21, ...uleb(A)]); emit(CANON1(code, A, R, libIndex.nan)); }
      };

      function region(r, f) {
        if (r === "input" || r === "output") {
          invariant(f === "byte", "stream field " + r + "." + f);
          return {stream: true, name: r, type: "u8", base: r === "input" ? 0 : outputBase};
        }
        const arena = arenas.get(r);
        invariant(arena, "unknown region " + r);
        const field = arena.fields.findIndex(x => x.name === f);
        invariant(field >= 0, "unknown field " + r + "." + f);
        return {stream: false, name: r, arena, field, type: arena.fields[field].type};
      }
      const bound = reg => reg.name === "input" ? GG(G_INPUT) : K(reg.stream ? outputCap : reg.arena.size);
      // i32 byte address of cell `index` (an i64 already in range)
      const cellAddress = (reg, index) => reg.stream
        ? [...index, 0xa7, ...(reg.base ? [0x41, ...sleb(reg.base), 0x6a] : [])]
        : [...index, 0xa7, 0x41, ...sleb(reg.arena.fields.length * 8), 0x6c,
           0x41, ...sleb(reg.arena.base + reg.field * 8), 0x6a];
      // index expression -> checked, in a temp; returns the temp
      function checkedIndex(reg, at, word) {
        invariant(expr(at) === "u64", "index type in " + reg.name);
        const first = temp(I64);
        emit(SET(first, []));
        if (word) {
          const last = temp(I64);
          emit(SET(last, N.add(X(first), K(7))));
          checkIf(N.ltU(X(last), X(first)), 4);
          checkIf(N.geU(X(last), bound(reg)), 4);
        } else {
          checkIf(N.geU(X(first), bound(reg)), 4);
        }
        return first;
      }

      function expr(e) {
        if (typeof e === "string") {
          if (e === "true" || e === "false") { emit(K(e === "true" ? 1 : 0)); return "bool"; }
          if (vars.has(e)) { const v = vars.get(e); emit(X(v.index)); return v.type; }
          invariant(defines.has(e), "unknown name " + e);
          return expr(defines.get(e));
        }
        const [op, a, b, c] = e;
        switch (op) {
          case "u8": case "u32": case "u64": {
            const v = BigInt(a);
            invariant(v >= 0n && (op === "u64" ? v < 1n << 64n : v <= MASK[op]), "literal " + a);
            emit(K(v)); return op;
          }
          case "f64": emit(C(decimalBits(a))); return "f64";
          case "f64bits": {
            const v = BigInt(a);
            invariant(v >= 0n && v < 1n << 64n, "f64bits " + a);
            emit(C(v)); return "f64";
          }
          case "add": case "sub": case "mul": {
            const t = expr(a), u = expr(b);
            invariant(t === u && (INT.has(t) || t === "f64"), op + " types " + t + " " + u);
            if (t === "f64") floatOp({add: 0xa0, sub: 0xa1, mul: 0xa2}[op], 2);
            else { emit([{add: 0x7c, sub: 0x7d, mul: 0x7e}[op]]); if (MASK[t]) emit([...K(MASK[t]), 0x83]); }
            return t;
          }
          case "fdiv": {
            invariant(expr(a) === "f64" && expr(b) === "f64", "fdiv types");
            floatOp(0xa3, 2); return "f64";
          }
          case "udiv": case "urem": {
            const t = expr(a), u = expr(b);
            invariant(t === u && INT.has(t), op + " types");
            const divisor = temp(I64);
            emit(TEE(divisor));
            checkIf(EQZ([]), 6);
            emit([...X(divisor), op === "udiv" ? 0x80 : 0x82]);
            return t;
          }
          case "band": case "bor": case "bxor": {
            const t = expr(a), u = expr(b);
            invariant(t === u && t !== "f64", op + " types");
            emit([{band: 0x83, bor: 0x84, bxor: 0x85}[op]]);
            return t;
          }
          case "shl": case "lshr": {
            const t = expr(a);
            invariant(INT.has(t), op + " type " + t);
            invariant(INT.has(expr(b)), op + " count type");
            const count = temp(I64);
            emit(TEE(count));
            checkIf(N.geU([], K(WIDTH[t])), 7);
            emit([...X(count), op === "shl" ? 0x86 : 0x88]);
            if (op === "shl" && MASK[t]) emit([...K(MASK[t]), 0x83]);
            return t;
          }
          case "eq": case "lt": {
            const t = expr(a), u = expr(b);
            invariant(t === u, op + " types " + t + " " + u);
            emit(t === "f64" ? [op === "eq" ? 0x61 : 0x63, 0xad] : [op === "eq" ? 0x51 : 0x54, 0xad]);
            return "bool";
          }
          case "not": invariant(expr(a) === "bool", "not type"); emit([0x50, 0xad]); return "bool";
          case "and": case "or": {
            invariant(expr(a) === "bool" && expr(b) === "bool", op + " types");
            emit([op === "and" ? 0x83 : 0x84]);
            return "bool";
          }
          case "andthen": case "orelse": {
            invariant(expr(a) === "bool", op + " type");
            emit([0xa7, 0x04, I64]);
            if (op === "andthen") { invariant(expr(b) === "bool", op + " type"); emit([0x05, ...K(0)]); }
            else { emit([...K(1), 0x05]); invariant(expr(b) === "bool", op + " type"); }
            emit([0x0b]);
            return "bool";
          }
          case "cast": {
            const from = expr(b);
            if (a === "f64") { invariant(from === "u64", "cast f64 from " + from); emit([0xbf]); return "f64"; }
            invariant(INT.has(a), "cast to " + a);
            if (from === "f64") { invariant(a === "u64", "cast " + a + " from f64"); emit([0xbd]); return "u64"; }
            invariant(INT.has(from) || from === "bool", "cast from " + from);
            if (MASK[a] && (from === "u64" || (from === "u32" && a === "u8"))) emit([...K(MASK[a]), 0x83]);
            return a;
          }
          case "len": invariant(a === "input", "length of " + a); emit(GG(G_INPUT)); return "u64";
          case "get": {
            const reg = region(a, b);
            const at = checkedIndex(reg, c, false);
            emit(cellAddress(reg, X(at)));
            if (reg.stream) emit([0x31, 0, 0]);
            else emit(reg.type === "f64" ? [0x2b, 3, 0] : [0x29, 3, 0]);
            return reg.type;
          }
          case "getword": {
            const reg = region(a, b);
            invariant(reg.type === "u8", "getword field type");
            const at = checkedIndex(reg, c, true);
            if (reg.stream) { emit(cellAddress(reg, X(at))); emit([0x29, 0, 0]); return "u64"; }
            for (let k = 0; k < 8; k++) {
              emit(cellAddress(reg, N.add(X(at), K(k))));
              emit([0x29, 3, 0, ...K(255), 0x83]);
              if (k) emit([...K(8 * k), 0x86, 0x84]);
            }
            return "u64";
          }
          case "call": {
            invariant(calls.has(a), "unknown call " + a);
            const sig = signature.get(a);
            const args = e.slice(2);
            invariant(args.length === sig.params.length, "argument count for " + a);
            args.forEach((arg, k) => invariant(expr(arg) === sig.params[k], "argument " + k + " of " + a));
            emit([0x10, ...uleb(calls.get(a))]);
            return sig.returns;
          }
          case "fsqrt": case "ffloor": case "fceil": case "ftrunc": case "fround": case "fabs": case "fnegate": {
            invariant(expr(a) === "f64", op + " type");
            const code = {fsqrt: 0x9f, ffloor: 0x9c, fceil: 0x9b, ftrunc: 0x9d, fround: 0x9e, fabs: 0x99, fnegate: 0x9a}[op];
            if (op === "fabs" || op === "fnegate") emit([code]);     // sign-bit operations: exact by the spec
            else floatOp(code, 1);
            return "f64";
          }
          case "itof": case "utof":
            invariant(expr(a) === "u64", op + " type");
            emit([op === "itof" ? 0xb9 : 0xba]);
            return "f64";
          case "ftoi": {
            invariant(expr(a) === "f64", "ftoi type");
            const x = temp(F64);
            emit(SET(x, []));
            checkIf([...F.ge(X(x), Cn(-(2 ** 63))), ...F.lt(X(x), Cn(2 ** 63)), 0x71, 0x45], 5);
            emit([...X(x), 0xb0]);
            return "u64";
          }
          case "fsin": case "fcos":
            invariant(expr(a) === "f64", op + " type");
            emit([...K(op === "fcos" ? 1 : 0), 0x10, ...uleb(libIndex.trig)]);
            return "f64";
          case "ffma":
            invariant(expr(a) === "f64" && expr(b) === "f64" && expr(c) === "f64", "ffma types");
            emit([0x10, ...uleb(libIndex.fma)]);
            return "f64";
          default: refuse("expression " + op);
        }
      }

      const TICK = [...IF(EQZ(GG(G_FUEL)), [HALT(8)]), ...GG(G_FUEL), ...K(1), 0x7d, ...GS(G_FUEL)];

      function statement(s) {
        invariant(Array.isArray(s), "statement");
        const [op, a, b, c, d] = s;
        emit(TICK);
        switch (op) {
          case "assign": {
            invariant(vars.has(a), "unknown destination " + a);
            const t = expr(b);
            invariant(t === vars.get(a).type, "assign type " + a);
            emit([0x21, ...uleb(vars.get(a).index)]);
            break;
          }
          case "put": {
            const reg = region(a, b);
            invariant(reg.name !== "input", "put into input");
            const at = checkedIndex(reg, c, false);
            emit(cellAddress(reg, X(at)));
            invariant(expr(d) === reg.type, "put value type");
            if (reg.stream) emit([0x3c, 0, 0]);
            else emit(reg.type === "f64" ? [0x39, 3, 0] : [0x37, 3, 0]);
            break;
          }
          case "putword": {
            const reg = region(a, b);
            invariant(reg.name !== "input" && reg.type === "u8", "putword target");
            const at = checkedIndex(reg, c, true);
            if (reg.stream) {
              emit(cellAddress(reg, X(at)));
              invariant(expr(d) === "u64", "putword value type");
              emit([0x37, 0, 0]);
            } else {
              const v = temp(I64);
              invariant(expr(d) === "u64", "putword value type");
              emit(SET(v, []));
              for (let k = 0; k < 8; k++)
                emit([...cellAddress(reg, N.add(X(at), K(k))), ...N.and(N.shr(X(v), K(8 * k)), K(255)), 0x37, 3, 0]);
            }
            break;
          }
          case "if":
            invariant(expr(a) === "bool", "if condition type");
            emit([0xa7, 0x04, VOID]);
            statements(b);
            emit([0x05]);
            statements(c);
            emit([0x0b]);
            break;
          case "while": {
            const limit = BigInt(a);
            invariant(limit > 0n, "loop limit");
            const counter = temp(I64);
            emit(SET(counter, K(0)));
            emit([0x02, VOID, 0x03, VOID]);
            emit(TICK);
            invariant(expr(b) === "bool", "while condition type");
            emit([0x50, 0x0d, 1]);
            checkIf(N.geU(X(counter), K(limit)), 9);
            emit(SET(counter, N.add(X(counter), K(1))));
            statements(c);
            emit([0x0c, 0, 0x0b, 0x0b]);
            break;
          }
          case "return": expr(a); emit([0x0f]); break;
          case "require": {
            invariant(expr(a) === "bool", "require type");
            const code = b === undefined ? 10 : Number(b);
            invariant(Number.isInteger(code) && code >= 10 && code <= 255, "require code " + b);
            checkIf([0x50], code);
            break;
          }
          default: refuse("statement " + op);
        }
      }
      function statements(list) {
        invariant(Array.isArray(list) && list[0] === "block", "statement block");
        list.slice(1).forEach(statement);
      }

      statements(block);
      return {locals: localTypes, code: [...code, 0x00]};
    }

    const bodies = functions.map(bodyFor).concat(library);
    const types = functions.map(form => {
      const sig = signature.get(form[1]);
      return [0x60, ...vec(sig.params.map(t => [vt(t)])), 1, vt(sig.returns)];
    }).concat(library.map(fn => [0x60, ...vec(fn.params.map(t => [t])), 1, fn.result]));
    const encodeBody = ({locals, code}) => {
      const groups = [];
      for (const t of locals) {
        if (groups.length && groups.at(-1)[1] === t) groups.at(-1)[0]++;
        else groups.push([1, t]);
      }
      const content = [...vec(groups.map(([n, t]) => [...uleb(n), t])), ...code, 0x0b];
      return [...uleb(content.length), ...content];
    };
    const pages = Math.max(1, Math.ceil(cursor / 65536));
    const bytes = new Uint8Array([
      ...MAGIC,
      ...section(1, vec(types)),
      ...section(3, vec(bodies.map((_, k) => uleb(k)))),
      ...section(5, [1, 1, ...uleb(pages), ...uleb(pages)]),
      ...section(6, [3, I64, 1, ...K(0), 0x0b, I64, 1, ...K(fuel), 0x0b, I32, 1, 0x41, 0, 0x0b]),
      ...section(7, vec([
        [...str("run"), 0, ...uleb(entry)], [...str("memory"), 2, 0],
        [...str("inputLength"), 3, G_INPUT], [...str("fuel"), 3, G_FUEL], [...str("halt"), 3, G_HALT]])),
      ...section(10, vec(bodies.map(encodeBody))),
    ]);
    return {bytes, inputCap, outputCap, outputBase, arenaBase, fuel, memoryBytes: cursor,
            functions: functions.length, library: Object.keys(libIndex), nan: nanMode};
  }

  // One instance: memory (and arenas) persist from run to run, as the native cells do.
  function instantiate(compiled) {
    const module = compiled.module || (compiled.module = new WebAssembly.Module(compiled.bytes));
    const x = new WebAssembly.Instance(module).exports;
    const memory = () => new Uint8Array(x.memory.buffer);
    return {
      exports: x,
      memory,
      // input bytes already written by the caller at 0..length: returns {result, used}
      runLength(length) {
        invariant(length >= 0 && length <= compiled.inputCap, "input exceeds the declared bound");
        x.inputLength.value = BigInt(length);
        x.fuel.value = compiled.fuel;
        x.halt.value = 0;
        let result;
        try {
          result = x.run();
        } catch (error) {
          if (!x.halt.value) throw error;
          result = -BigInt(x.halt.value);
        }
        return {result, used: compiled.fuel - x.fuel.value};
      },
      run(input) {
        memory().set(input, 0);
        const {result, used} = this.runLength(input.length);
        if (result < 0n) return {halt: Number(-result), output: new Uint8Array(0), used};
        invariant(result <= BigInt(compiled.outputCap), "output exceeds the declared bound");
        const out = memory().slice(compiled.outputBase, compiled.outputBase + Number(result));
        return {halt: 0, output: out, used};
      },
    };
  }

  return {VERSION, compile, instantiate, decimalBits};
})();

if (typeof module !== "undefined") module.exports = Sh2WasmF64;
