"use strict";
(async () => {
  const verdict = document.getElementById("verdict"), rows = document.getElementById("rows");
  document.getElementById("device").textContent = navigator.userAgent;
  const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
  const data = await (await fetch("vectors.json")).json();
  let bad = 0, done = 0;
  for (const v of data.vectors) {
    const input = Uint8Array.from(atob(v.input), c => c.charCodeAt(0));
    let result;
    try {
      const compiled = Sh2WasmF64.compile(v.source);
      const run = Sh2WasmF64.instantiate(compiled).run(input);
      const sha = hex(await crypto.subtle.digest("SHA-256", run.output));
      const same = run.halt === v.native_exit && sha === v.native_sha256;
      result = same ? "equal" : `differs (halt ${run.halt} vs ${v.native_exit})`;
      if (!same) bad++;
    } catch (e) { result = "error: " + e.message; bad++; }
    done++;
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${v.name}</td><td>${v.group}</td><td>${input.length}</td><td class="${result === "equal" ? "pass" : "fail"}">${result}</td>`;
    rows.appendChild(tr);
    verdict.textContent = `Running… ${done} of ${data.vectors.length}`;
  }
  verdict.className = bad ? "fail" : "pass";
  verdict.textContent = bad ? `${bad} of ${done} programs differ from x64 on this device.`
    : `All ${done} programs give exactly the x64 bytes on this device (target ${Sh2WasmF64.VERSION}).`;
  window.checkResult = { done, bad };
})();
