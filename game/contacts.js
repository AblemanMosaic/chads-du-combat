// The people to talk to: the Market Annex's contacts (arena-annex-contacts.h, maps 2 and 5, with
// their after-Chapter-1 lines on map 5) and Town's (arena-town-contacts.h, map 6). The view draws
// them; E beside one (within 3 m, on foot, seats 1-4) opens their line, as in the native loop.
// r220: their names, roles and lines are in the Mosaic module chads-ui-text (game/uitext.js
// contactWords); this file keeps where they stand.
export const TALK_RANGE = 3.0;
export const ANNEX = [[-10.4, -1.8], [-31.0, 10.0], [45.5, -27.5], [21.2, -3.6], [-33.4, -43.0], [30.29, 19.31]];
export const TOWN = [[3.0, -49.6], [-26.4, -30.0], [26.4, -38.0], [11.6, -17.4]];

export function people(map) { return map === 2 || map === 5 ? ANNEX : map === 6 ? TOWN : []; }
// The module's set of words for a map's contacts: 0 the Annex, 1 the Annex after Chapter 1, 2 Town.
export const wordSet = (map) => (map === 6 ? 2 : map === 5 ? 1 : 0);

// The nearest contact within range of a player on foot (seat below 4), or -1.
export function nearest(map, slot, p) {
  const list = people(map);
  if (!list.length || slot >= 4 || !(p.health > 0 && p.vehicle < 0)) return -1;
  let best = TALK_RANGE, near = -1;
  list.forEach((c, i) => { const d = Math.hypot(p.x - c[0], p.z - c[1]); if (d <= best) { best = d; near = i; } });
  return near;
}
