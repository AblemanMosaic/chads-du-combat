// GDI's DrawTextW, FillRect and AlphaBlend on a 2D canvas, for the title window's drawing
// (chads-title-window.cpp): the same rectangles, colours, flags and fonts (Segoe UI at GDI's
// character heights). Glyph pixels are the browser's, not ClearType's.
export const DT = { CENTER: 1, RIGHT: 2, VCENTER: 4, BOTTOM: 8, WORDBREAK: 0x10, SINGLELINE: 0x20, NOCLIP: 0x100,
                    NOPREFIX: 0x800, END_ELLIPSIS: 0x8000 };
// CreateFontW(-height, ..., weight, ..., L"Segoe UI").
export const font = (height, weight) => `${weight} ${height}px "Segoe UI", "Segoe UI Variable", system-ui, sans-serif`;
export const css = (rgb) => "#" + (rgb >>> 0).toString(16).padStart(6, "0");

function metrics(ctx, height) {
  const m = ctx.measureText("Hg");
  const ascent = m.fontBoundingBoxAscent ?? height * 1.08, descent = m.fontBoundingBoxDescent ?? height * 0.25;
  return { ascent, descent, line: ascent + descent };
}

function ellipsize(ctx, text, width) {
  if (ctx.measureText(text).width <= width) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid) + "...").width <= width) lo = mid; else hi = mid - 1;
  }
  return text.slice(0, lo) + "...";
}

function wrap(ctx, text, width) {
  const words = text.split(" "), lines = [];
  let line = "";
  for (const w of words) {
    const next = line ? line + " " + w : w;
    if (line && ctx.measureText(next).width > width) { lines.push(line); line = w; } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

// DrawTextW(dc, text, -1, &rect, flags) with the font set (height for the line metrics).
export function drawText(ctx, text, [left, top, right, bottom], rgb, flags, fontSpec, height) {
  ctx.save();
  ctx.font = fontSpec;
  ctx.fillStyle = css(rgb);
  ctx.textBaseline = "alphabetic";
  const width = right - left, m = metrics(ctx, height);
  if (!(flags & DT.NOCLIP)) { ctx.beginPath(); ctx.rect(left, top, width, bottom - top); ctx.clip(); }
  let lines = flags & DT.SINGLELINE ? [flags & DT.END_ELLIPSIS ? ellipsize(ctx, text, width) : text]
    : flags & DT.WORDBREAK ? wrap(ctx, text, width) : [text];
  let y = top;
  if (flags & DT.SINGLELINE && flags & DT.VCENTER) y = top + Math.floor((bottom - top - m.line) / 2);
  else if (flags & DT.SINGLELINE && flags & DT.BOTTOM) y = bottom - m.line;
  for (const line of lines) {
    const w = ctx.measureText(line).width;
    const x = flags & DT.CENTER ? left + (width - w) / 2 : flags & DT.RIGHT ? right - w : left;
    ctx.fillText(line, Math.round(x), Math.round(y + m.ascent));
    y += m.line;
  }
  ctx.restore();
}

export function fillRect(ctx, [left, top, right, bottom], rgb) {
  ctx.fillStyle = css(rgb);
  ctx.fillRect(left, top, right - left, bottom - top);
}
// AlphaBlend of one pixel of `rgb` stretched over the box at `opacity` (0..255).
export function veil(ctx, [left, top, right, bottom], rgb, opacity) {
  ctx.save();
  ctx.globalAlpha = opacity / 255;
  fillRect(ctx, [left, top, right, bottom], rgb);
  ctx.restore();
}
