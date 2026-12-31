// The game's settings: chads-video-settings.h in JS. The same fields, defaults, steps and limits;
// stored in localStorage (the native game keeps video.json under LOCALAPPDATA) as the same JSON
// keys, read back with the same range checks (a bad or missing value keeps its default).
export const CAPS = [30, 45, 60, 90, 120, 144];
export const MOUSE_RATES = [25, 35, 50, 75, 100, 125, 150, 175, 200, 250, 300];
export const VOLUME_RATES = [0, 10, 20, 28, 40, 50, 60, 75, 90, 100];
export const SCOPE_FOVS = [8, 12, 16, 20, 24, 28, 32];
export const SCOPE_RATES = [25, 50, 75, 100, 125, 150];
export const VIEW_FOVS = [60, 65, 70, 75, 80, 85, 90];      // r241: the field of view (degrees)
const KEY = "chads-du-combat.video";

export function defaults() {
  return { fps: 144, camera: 3, mouse_x: 100, mouse_y: 100, invert_x: false, invert_y: false, fullscreen: false,
           master_volume: 100, music_volume: 28, effects_volume: 100, scope_fov: 24, scope_sensitivity: 100,
           view_fov: 65, colour_blind: false, sound_indicator: false,      // r241: accessibility
           // r251: the graphics: 0 New, 1 Simple (a phone's or tablet's choice until its player picks another), 2 Classic
           graphics: globalThis.matchMedia?.("(pointer: coarse)").matches ? 1 : 0 };
}
export const nextMouseRate = (v) => MOUSE_RATES.find((r) => r > v) ?? MOUSE_RATES[0];
export const nextScopeRate = (v) => SCOPE_RATES.find((r) => r > v) ?? SCOPE_RATES[0];
export const nextVolume = (v) => VOLUME_RATES.find((r) => r > v) ?? 0;
export const nextIn = (list, v) => list[(list.indexOf(v) + 1) % list.length];   // std::find: not found -> end -> 0

// chads_video::append_sensitivity_digit / sensitivity_value: up to three digits, at most 400.
export function appendDigit(digits, ch) {
  if (ch < "0" || ch > "9" || digits.length >= 3) return digits;
  return Number(digits + ch) > 400 ? digits : digits + ch;
}
export function sensitivityValue(digits) {
  if (!digits || !/^[0-9]+$/.test(digits)) return null;
  const v = Number(digits);
  return v >= 1 && v <= 400 ? v : null;
}

export function load() {
  const s = defaults();
  let body = null;
  try { body = JSON.parse(localStorage.getItem(KEY) || "null"); } catch { body = null; }
  if (!body || typeof body !== "object") return s;
  const num = (k) => (Number.isInteger(body[k]) && body[k] >= 0 && body[k] <= 9999 ? body[k] : null);
  const bool = (k, d) => (typeof body[k] === "boolean" ? body[k] : d);
  let v;
  if ((v = num("fps")) !== null && CAPS.includes(v)) s.fps = v;
  if ((v = num("camera")) !== null && v <= 4) s.camera = v;
  if ((v = num("mouse")) !== null && v >= 1 && v <= 400) s.mouse_x = s.mouse_y = v;
  if ((v = num("mouse_x")) !== null && v >= 1 && v <= 400) s.mouse_x = v;
  if ((v = num("mouse_y")) !== null && v >= 1 && v <= 400) s.mouse_y = v;
  s.invert_x = bool("invert_x", s.invert_x);
  s.invert_y = bool("invert_y", s.invert_y);
  s.fullscreen = bool("fullscreen", s.fullscreen);
  if ((v = num("master_volume")) !== null && v <= 100) s.master_volume = v;
  if ((v = num("music_volume")) !== null && v <= 100) s.music_volume = v;
  if ((v = num("effects_volume")) !== null && v <= 100) s.effects_volume = v;
  if ((v = num("scope_fov")) !== null && SCOPE_FOVS.includes(v)) s.scope_fov = v;
  if ((v = num("scope_sensitivity")) !== null && v >= 1 && v <= 400) s.scope_sensitivity = v;
  if ((v = num("view_fov")) !== null && VIEW_FOVS.includes(v)) s.view_fov = v;      // r241
  s.colour_blind = bool("colour_blind", s.colour_blind);
  s.sound_indicator = bool("sound_indicator", s.sound_indicator);
  if ((v = num("graphics")) !== null && v <= 2) s.graphics = v;      // r251
  return s;
}

export function save(s) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ fps: s.fps, camera: s.camera, mouse: s.mouse_x, mouse_x: s.mouse_x,
      mouse_y: s.mouse_y, invert_x: s.invert_x, invert_y: s.invert_y, fullscreen: s.fullscreen,
      master_volume: s.master_volume, music_volume: s.music_volume, effects_volume: s.effects_volume,
      scope_fov: s.scope_fov, scope_sensitivity: s.scope_sensitivity,
      view_fov: s.view_fov, colour_blind: s.colour_blind, sound_indicator: s.sound_indicator, graphics: s.graphics }));
    return true;
  } catch { return false; }
}
