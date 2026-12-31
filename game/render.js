// WebGL2 arena renderer: draws one ArenaViewFrame (arena-view-native.h, byte layout unchanged),
// its ArenaSpriteBatch rows (arena-fx-native.h) and HUD spans, with the renderer state of
// d3d11_renderer.cpp / arena-present-native.cpp:
//   clear sky (.49, .64, .79), depth test LESS with writes, no culling, linear sampling without
//   mips, wrap addressing; each command one draw group (clip rows + cosine/sine/blend);
//   effects after the opaque pass with depth test LEQUAL and no depth writes: the first
//   alpha_count sprites premultiplied-alpha blended, the rest additive; HUD spans last.
// r251: the new look (this.look 0 New, 1 Simple; 2 Classic is the above, unchanged): a sky, the
// sun's shadows, ground and walls that are not one flat colour, haze; New also smooths the edges
// (four samples) before the HUD. chads-light.hlir works out its numbers.
import { OPAQUE_VS, OPAQUE_FS, EFFECT_VS, EFFECT_FS, HUD_VS, HUD_FS, SCENE_VS, SCENE_FS, SHADOW_VS, SHADOW_FS, SKY_VS, SKY_FS } from "./shaders.js";
import { lightFrame } from "./light.js";
import { tintTexture, CAST_POSES, COSTUMES } from "./packs.js";

export const FRAME = { HEADER: 48, COMMAND: 84, MAX_COMMANDS: 192, CAST_BASE: 1000 };
export const NO_ASSET = 0xffffffff;
const SKY = [0.49, 0.64, 0.79, 1];

function compile(gl, vs, fs) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
      throw new Error("shader: " + gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("link: " + gl.getProgramInfoLog(program));
  return program;
}

// Reads one ArenaViewFrame from bytes laid out as the C struct (little-endian, 48-byte header,
// 84-byte commands). Only `count` commands need to be present.
export function parseFrame(bytes, offset = 0) {
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset);
  const count = view.getUint32(0, true);
  if (count < 1 || count > FRAME.MAX_COMMANDS) throw new Error("frame command count outside 1..192");
  const frame = {
    count, mapId: view.getUint32(4, true), slot: view.getUint32(8, true),
    eye: [view.getFloat64(16, true), view.getFloat64(24, true), view.getFloat64(32, true)],
    distance: view.getFloat64(40, true), commands: new Array(count),
  };
  for (let i = 0; i < count; ++i) {
    const at = FRAME.HEADER + i * FRAME.COMMAND;
    const matrix = new Float32Array(16);
    for (let k = 0; k < 16; ++k) matrix[k] = view.getFloat32(at + 8 + 4 * k, true);
    frame.commands[i] = {
      asset: view.getUint32(at, true), next: view.getUint32(at + 4, true), matrix,
      cosine: view.getFloat32(at + 72, true), sine: view.getFloat32(at + 76, true),
      blend: view.getFloat32(at + 80, true),
    };
  }
  return frame;
}

export class ArenaRenderer {
  constructor(canvas, visualMeshes, cast) {
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, depth: true,
                                             preserveDrawingBuffer: true, powerPreference: "high-performance" });
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    this.canvas = canvas;
    this.opaque = compile(gl, OPAQUE_VS, OPAQUE_FS);
    this.effect = compile(gl, EFFECT_VS, EFFECT_FS);
    this.hud = compile(gl, HUD_VS, HUD_FS);
    this.uClip = gl.getUniformLocation(this.opaque, "clip");
    this.uActor = gl.getUniformLocation(this.opaque, "actorYaw");
    this.uAlbedo = gl.getUniformLocation(this.opaque, "albedo");
    this.uEffectClip = gl.getUniformLocation(this.effect, "clip");
    this.timer = gl.getExtension("EXT_disjoint_timer_query_webgl2");
    this.queries = [];
    this.gpuMs = [];
    this.white = this.texture(1, new Uint8Array([255, 255, 255, 255]));
    this.meshes = [];
    this.textureCount = 1;
    this.visual = visualMeshes.map((m) => this.mesh(m));
    // Cast: textures by key (key % 4 == 0 shared, else tinted per costume, made on first use).
    this.cast = cast;
    this.castTextures = new Map();
    for (const t of cast.textures) this.castTextures.set(t.key, { record: t, base: null, tints: new Array(COSTUMES + 2) });      // r241: and the two colour-blind tints
    this.castPoses = cast.poses.map((draws) => draws.map((d) => ({ mesh: this.mesh(d), key: d.textureKey })));
    // Effects and HUD instance buffers.
    this.spriteBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, 768 * 64, gl.DYNAMIC_DRAW);
    this.spriteVao = gl.createVertexArray();
    this.hudBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.hudBuffer);
    this.hudCapacity = 32768 * 20;
    gl.bufferData(gl.ARRAY_BUFFER, this.hudCapacity, gl.DYNAMIC_DRAW);
    this.hudVao = gl.createVertexArray();
    gl.bindVertexArray(this.hudVao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 20, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 20, 16);
    gl.vertexAttribDivisor(1, 1);
    this.blendVao = gl.createVertexArray();
    gl.bindVertexArray(null);
    this.stats = { commands: 0, draws: 0, triangles: 0, sprites: 0, spans: 0 };
    this.look = 2;
  }

  // r251: the new look's shaders and its shadow map of side x side texels (made on first use)
  sceneParts(side) {
    const gl = this.gl;
    if (!this.scene) {
      const parts = (vs, fs, names) => {
        const program = compile(gl, vs, fs), out = { program };
        for (const name of names) out[name] = gl.getUniformLocation(program, name);
        return out;
      };
      this.scene = parts(SCENE_VS, SCENE_FS, ["clip", "actorYaw", "model", "albedo", "shadowMap", "sun", "look", "part"]);
      this.shadow = parts(SHADOW_VS, SHADOW_FS, ["actorYaw", "model", "sun"]);
      this.sky = parts(SKY_VS, SKY_FS, ["sky", "look"]);
      this.skyVao = gl.createVertexArray();
      this.shadowSide = 0;
    }
    if (this.shadowSide !== side) {
      if (this.shadowMap) { gl.deleteTexture(this.shadowMap); gl.deleteFramebuffer(this.shadowTarget); }
      this.shadowMap = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.shadowMap);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT32F, side, side);
      for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
        [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL]])
        gl.texParameteri(gl.TEXTURE_2D, name, value);
      this.shadowTarget = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowTarget);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowMap, 0);
      gl.drawBuffers([gl.NONE]);
      gl.readBuffer(gl.NONE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.shadowSide = side;
    }
  }

  // r251: a target of four samples, the size of the canvas (the effects go to it too), and one of a
  // single sample between it and the canvas, whose own format is the browser's choice
  smoothTarget() {
    const gl = this.gl, w = this.canvas.width, h = this.canvas.height;
    if (this.smooth && this.smooth.w === w && this.smooth.h === h) return this.smooth.target;
    if (this.smooth) { gl.deleteFramebuffer(this.smooth.target); gl.deleteRenderbuffer(this.smooth.color); gl.deleteRenderbuffer(this.smooth.depth); gl.deleteFramebuffer(this.smooth.plain); gl.deleteRenderbuffer(this.smooth.one); }
    const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES)), target = gl.createFramebuffer(), color = gl.createRenderbuffer(), depth = gl.createRenderbuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    for (const [buffer, format, place] of [[color, gl.RGBA8, gl.COLOR_ATTACHMENT0], [depth, gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT]]) {
      gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, place, gl.RENDERBUFFER, buffer);
    }
    const plain = gl.createFramebuffer(), one = gl.createRenderbuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, plain);
    gl.bindRenderbuffer(gl.RENDERBUFFER, one);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, one);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    this.smooth = { target, color, depth, plain, one, w, h };
    return target;
  }

  // r251: the frame's commands in the new look; false when the light module refuses (then Classic)
  drawScene(frame, count) {
    const gl = this.gl, full = this.look === 0, side = full ? 2048 : 1024, light = lightFrame(frame, side);
    if (!light) return false;
    this.sceneParts(side);
    const sun = light.scene.subarray(0, 12), look = light.scene.subarray(24, 48);
    gl.useProgram(this.shadow.program);
    gl.uniform4fv(this.shadow.sun, sun);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowTarget);
    gl.viewport(0, 0, side, side);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(2, 4);
    this.each(frame, light, this.shadow, null);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.bindFramebuffer(gl.FRAMEBUFFER, full ? this.smoothTarget() : null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(this.sky.program);
    gl.uniform4fv(this.sky.sky, light.scene.subarray(12, 24));
    gl.uniform4fv(this.sky.look, look);
    gl.bindVertexArray(this.skyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.DEPTH_TEST);
    gl.useProgram(this.scene.program);
    gl.uniform1i(this.scene.albedo, 0);
    gl.uniform1i(this.scene.shadowMap, 1);
    gl.uniform4fv(this.scene.sun, sun);
    gl.uniform4fv(this.scene.look, look);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowMap);
    gl.activeTexture(gl.TEXTURE0);
    this.each(frame, light, this.scene, count);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    return true;
  }

  each(frame, light, to, count) {
    const gl = this.gl;
    frame.commands.forEach((command, k) => {
      if (!count && !light.models[13 * k + 12]) return;
      gl.uniform4f(to.actorYaw, command.cosine, command.sine, command.blend, 0);
      gl.uniform4fv(to.model, light.models.subarray(13 * k, 13 * k + 12));
      if (count) {
        gl.uniform4fv(to.clip, command.matrix);
        gl.uniform4f(to.part, k === 0 ? 1 : 0, this.look === 0 ? 1 : 0, 1 / this.shadowSide, 0);
      }
      const list = this.resolve(command.asset), nextList = command.next !== NO_ASSET ? this.resolve(command.next) : null;
      if (nextList && (nextList.length !== list.length || command.asset < FRAME.CAST_BASE)) throw new Error("pose blend between different draw lists");
      for (let i = 0; i < list.length; ++i) {
        const { mesh, texture } = list[i];
        if (nextList) {
          gl.bindVertexArray(this.blendVao);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.ibo);
          this.attributes(mesh.vbo, nextList[i].mesh.vbo);
        } else gl.bindVertexArray(mesh.vao);
        if (count) { gl.bindTexture(gl.TEXTURE_2D, texture); ++count.draws; count.triangles += mesh.indexCount / 3; }
        gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_INT, 0);
      }
    });
  }

  texture(side, rgba) {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, side, side, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    // D3D11_FILTER_MIN_MAG_LINEAR_MIP_POINT on a single-level texture; WRAP addressing.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    return texture;
  }

  // r241: palette 1 dresses the teams (costumes 15 and 16) in tints 17 and 18
  castTexture(key, costume) {
    if (this.palette && costume >= 15 && costume < 17) costume += 2;
    const entry = this.castTextures.get(key);
    if (entry.record.key % 4 === 0) {
      if (!entry.base) { entry.base = this.texture(entry.record.side, entry.record.rgba); ++this.textureCount; }
      return entry.base;
    }
    if (!entry.tints[costume]) {
      entry.tints[costume] = this.texture(entry.record.side, tintTexture(entry.record, costume));
      ++this.textureCount;
    }
    return entry.tints[costume];
  }

  mesh(record) {
    const gl = this.gl;
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, record.vertices, gl.STATIC_DRAW);
    const ibo = gl.createBuffer();
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, record.indices, gl.STATIC_DRAW);
    this.attributes(vbo, vbo);
    gl.bindVertexArray(null);
    const mesh = { vbo, ibo, vao, indexCount: record.indexCount, vertexCount: record.vertexCount };
    this.meshes.push(mesh);
    return mesh;
  }

  // r244: the mesh at `index` with other vertices and corners (a map put on or taken off)
  replaceMesh(index, record) {
    const gl = this.gl, old = this.meshes[index];
    gl.deleteVertexArray(old.vao); gl.deleteBuffer(old.vbo); gl.deleteBuffer(old.ibo);
    this.mesh(record);
    Object.assign(old, this.meshes.pop());
  }

  attributes(vbo, nextVbo) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    for (const [location, size, offset] of [[0, 3, 0], [1, 3, 12], [2, 2, 24], [3, 4, 32]]) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, 48, offset);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, nextVbo);
    for (const [location, offset] of [[4, 0], [5, 12]]) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 3, gl.FLOAT, false, 48, offset);
    }
  }

  // The draws of one asset: a visual-pack mesh (white texture) or a cast pose in a costume.
  resolve(asset) {
    if (asset < this.visual.length) return [{ mesh: this.visual[asset], texture: this.white }];
    const key = asset - FRAME.CAST_BASE;
    if (asset >= FRAME.CAST_BASE && key < CAST_POSES * COSTUMES) {
      const pose = this.castPoses[Math.floor(key / COSTUMES)], costume = key % COSTUMES;
      return pose.map((d) => ({ mesh: d.mesh, texture: this.castTexture(d.key, costume) }));
    }
    throw new Error(`asset ${asset} outside the packs`);
  }

  resize(width, height) {
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  // frame: parseFrame(); transform: optional 4x4 (row-major, Float64Array) applied to every
  // command's clip rows (free camera); sprites: Float32Array rows (16 floats), alphaCount;
  // hud: Float32/Uint8 interleaved spans buffer and count.
  draw(frame, transform, sprites, spriteCount, alphaCount, hud, hudCount) {
    const gl = this.gl;
    const t0 = performance.now();
    let query = null;
    if (this.timer && this.queries.length < 4) {
      query = gl.createQuery();
      gl.beginQuery(this.timer.TIME_ELAPSED_EXT, query);
    }
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.clearColor(...SKY);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const seen = { draws: 0, triangles: 0 }, newLook = this.look < 2 && !transform && this.drawScene(frame, seen);      // r251
    gl.useProgram(this.opaque);
    gl.uniform1i(this.uAlbedo, 0);
    gl.activeTexture(gl.TEXTURE0);
    let draws = seen.draws, triangles = seen.triangles;
    const clip = new Float32Array(16);
    if (!newLook) for (const command of frame.commands) {
      const m = transform ? multiply(transform, command.matrix, clip) : command.matrix;
      gl.uniform4fv(this.uClip, m);
      gl.uniform4f(this.uActor, command.cosine, command.sine, command.blend, 0);
      const list = this.resolve(command.asset);
      const nextList = command.next !== NO_ASSET ? this.resolve(command.next) : null;
      if (nextList && (nextList.length !== list.length || command.asset < FRAME.CAST_BASE))
        throw new Error("pose blend between different draw lists");
      for (let i = 0; i < list.length; ++i) {
        const { mesh, texture } = list[i];
        if (nextList) {
          gl.bindVertexArray(this.blendVao);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.ibo);
          this.attributes(mesh.vbo, nextList[i].mesh.vbo);
        } else gl.bindVertexArray(mesh.vao);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_INT, 0);
        ++draws;
        triangles += mesh.indexCount / 3;
      }
    }
    if (spriteCount) {
      const view = transform ? multiply(transform, frame.commands[0].matrix, new Float32Array(16))
                             : frame.commands[0].matrix;
      gl.useProgram(this.effect);
      gl.uniform4fv(this.uEffectClip, view);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteBuffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, sprites, 0, spriteCount * 16);
      gl.bindVertexArray(this.spriteVao);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.FUNC_ADD);
      const pass = (first, count) => {
        for (let k = 0; k < 4; ++k) {
          gl.enableVertexAttribArray(k);
          gl.vertexAttribPointer(k, 4, gl.FLOAT, false, 64, first * 64 + k * 16);
          gl.vertexAttribDivisor(k, 1);
        }
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
      };
      if (alphaCount) {
        gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        pass(0, alphaCount);
      }
      if (spriteCount > alphaCount) {
        gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        pass(alphaCount, spriteCount - alphaCount);
      }
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      gl.depthFunc(gl.LESS);
    }
    if (newLook && this.look === 0) {      // r251: the four samples of each point become one
      const { target, plain, w, h } = this.smooth;
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, plain);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, plain);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    if (hudCount) {
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(this.hud);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.hudBuffer);
      if (hudCount * 20 > this.hudCapacity) {
        this.hudCapacity = hudCount * 20;
        gl.bufferData(gl.ARRAY_BUFFER, this.hudCapacity, gl.DYNAMIC_DRAW);
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, hud, 0, hudCount * 5);   // 5 words a span
      gl.bindVertexArray(this.hudVao);
      // Spans whose alpha is below 255 blend (SRC_ALPHA, INV_SRC_ALPHA; alpha MAX); others are
      // opaque, which the same blend gives for alpha 255.
      gl.enable(gl.BLEND);
      gl.blendEquationSeparate(gl.FUNC_ADD, gl.MAX);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, hudCount);
      gl.disable(gl.BLEND);
      gl.blendEquation(gl.FUNC_ADD);
      gl.enable(gl.DEPTH_TEST);
    }
    gl.bindVertexArray(null);
    if (query) {
      gl.endQuery(this.timer.TIME_ELAPSED_EXT);
      this.queries.push(query);
    }
    this.pollQueries();
    this.stats = { commands: frame.count, draws, triangles, sprites: spriteCount, spans: hudCount,
                   cpuMs: performance.now() - t0, textures: this.textureCount };
    return this.stats;
  }

  pollQueries() {
    const gl = this.gl;
    while (this.queries.length) {
      const q = this.queries[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      const disjoint = gl.getParameter(this.timer.GPU_DISJOINT_EXT);
      const ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
      if (!disjoint) { this.gpuMs.push(ns / 1e6); if (this.gpuMs.length > 300) this.gpuMs.shift(); }
      gl.deleteQuery(q);
      this.queries.shift();
    }
  }
}

// out = a (4x4 row-major, Float64Array) x b (four clip rows, Float32Array) as clip rows.
export function multiply(a, b, out) {
  for (let r = 0; r < 4; ++r)
    for (let c = 0; c < 4; ++c)
      out[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + a[r * 4 + 3] * b[12 + c];
  return out;
}

export function invert(m) {
  // General 4x4 inverse (row-major), Float64Array.
  const inv = new Float64Array(16);
  const a = Array.from(m);
  inv[0] = a[5]*a[10]*a[15]-a[5]*a[11]*a[14]-a[9]*a[6]*a[15]+a[9]*a[7]*a[14]+a[13]*a[6]*a[11]-a[13]*a[7]*a[10];
  inv[4] = -a[4]*a[10]*a[15]+a[4]*a[11]*a[14]+a[8]*a[6]*a[15]-a[8]*a[7]*a[14]-a[12]*a[6]*a[11]+a[12]*a[7]*a[10];
  inv[8] = a[4]*a[9]*a[15]-a[4]*a[11]*a[13]-a[8]*a[5]*a[15]+a[8]*a[7]*a[13]+a[12]*a[5]*a[11]-a[12]*a[7]*a[9];
  inv[12] = -a[4]*a[9]*a[14]+a[4]*a[10]*a[13]+a[8]*a[5]*a[14]-a[8]*a[6]*a[13]-a[12]*a[5]*a[10]+a[12]*a[6]*a[9];
  inv[1] = -a[1]*a[10]*a[15]+a[1]*a[11]*a[14]+a[9]*a[2]*a[15]-a[9]*a[3]*a[14]-a[13]*a[2]*a[11]+a[13]*a[3]*a[10];
  inv[5] = a[0]*a[10]*a[15]-a[0]*a[11]*a[14]-a[8]*a[2]*a[15]+a[8]*a[3]*a[14]+a[12]*a[2]*a[11]-a[12]*a[3]*a[10];
  inv[9] = -a[0]*a[9]*a[15]+a[0]*a[11]*a[13]+a[8]*a[1]*a[15]-a[8]*a[3]*a[13]-a[12]*a[1]*a[11]+a[12]*a[3]*a[9];
  inv[13] = a[0]*a[9]*a[14]-a[0]*a[10]*a[13]-a[8]*a[1]*a[14]+a[8]*a[2]*a[13]+a[12]*a[1]*a[10]-a[12]*a[2]*a[9];
  inv[2] = a[1]*a[6]*a[15]-a[1]*a[7]*a[14]-a[5]*a[2]*a[15]+a[5]*a[3]*a[14]+a[13]*a[2]*a[7]-a[13]*a[3]*a[6];
  inv[6] = -a[0]*a[6]*a[15]+a[0]*a[7]*a[14]+a[4]*a[2]*a[15]-a[4]*a[3]*a[14]-a[12]*a[2]*a[7]+a[12]*a[3]*a[6];
  inv[10] = a[0]*a[5]*a[15]-a[0]*a[7]*a[13]-a[4]*a[1]*a[15]+a[4]*a[3]*a[13]+a[12]*a[1]*a[7]-a[12]*a[3]*a[5];
  inv[14] = -a[0]*a[5]*a[14]+a[0]*a[6]*a[13]+a[4]*a[1]*a[14]-a[4]*a[2]*a[13]-a[12]*a[1]*a[6]+a[12]*a[2]*a[5];
  inv[3] = -a[1]*a[6]*a[11]+a[1]*a[7]*a[10]+a[5]*a[2]*a[11]-a[5]*a[3]*a[10]-a[9]*a[2]*a[7]+a[9]*a[3]*a[6];
  inv[7] = a[0]*a[6]*a[11]-a[0]*a[7]*a[10]-a[4]*a[2]*a[11]+a[4]*a[3]*a[10]+a[8]*a[2]*a[7]-a[8]*a[3]*a[6];
  inv[11] = -a[0]*a[5]*a[11]+a[0]*a[7]*a[9]+a[4]*a[1]*a[11]-a[4]*a[3]*a[9]-a[8]*a[1]*a[7]+a[8]*a[3]*a[5];
  inv[15] = a[0]*a[5]*a[10]-a[0]*a[6]*a[9]-a[4]*a[1]*a[10]+a[4]*a[2]*a[9]+a[8]*a[1]*a[6]-a[8]*a[2]*a[5];
  const det = a[0] * inv[0] + a[1] * inv[4] + a[2] * inv[8] + a[3] * inv[12];
  if (!det) return null;
  for (let i = 0; i < 16; ++i) inv[i] /= det;
  return inv;
}

// The native view-projection (arena-view-native.cpp `matrix` with origin 0, facing 0, tilt 0,
// shape 1): clip rows for an eye, yaw, pitch, fov (degrees), aspect, far; near 0.24.
export function viewProjection(eye, yaw, pitch, fov, aspect, far) {
  const sy = Math.sin(yaw), cy = Math.cos(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch);
  const right = [cy, 0, -sy], up = [-sy * sp, cp, -cy * sp], forward = [sy * cp, sp, cy * cp];
  const near = 0.24, focus = 1 / Math.tan((fov * Math.PI) / 360), depth = far / (far - near);
  const out = new Float64Array(16);
  const row = (axis, scale, bias, index) => {
    out[index] = scale * axis[0]; out[index + 1] = scale * axis[1]; out[index + 2] = scale * axis[2];
    out[index + 3] = scale * -(axis[0] * eye[0] + axis[1] * eye[1] + axis[2] * eye[2]) + bias;
  };
  row(right, focus / aspect, 0, 0);
  row(up, focus, 0, 4);
  row(forward, depth, -near * depth, 8);
  row(forward, 1, 0, 12);
  return out;
}
