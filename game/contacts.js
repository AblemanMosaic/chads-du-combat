// The people to talk to: the Market Annex's contacts (arena-annex-contacts.h, maps 2 and 5, with
// their after-Chapter-1 lines on map 5) and Town's (arena-town-contacts.h, map 6). The view draws
// them; E beside one (within 3 m, on foot, seats 1-4) opens their line, as in the native loop.
export const TALK_RANGE = 3.0;
export const ANNEX = [
  ["Ivo", "Courier", -10.4, -1.8, "Jobs go up on the board when the road is quiet enough to take them. Nothing posted yet."],
  ["Ren", "Quartermaster", -31.0, 10.0, "Sign for what you take. Rifles are on the rack; the rest comes out when there is a job."],
  ["Lena", "Bridge contact", 45.5, -27.5, "Three cars run. Bring them back with fuel in them and we will stay friends."],
  ["Mara", "Organizer", 21.2, -3.6, "The wall keeps the count. Every name on it came through that gate."],
  ["Sable", "Radio technician", -33.4, -43.0, "The Signal Yard went quiet in spring. Quiet is not the same as empty."],
  ["Eli", "Neighbor", 30.29, 19.31, "New face. Ivo is at the job board, if you are looking for work."],
];
export const ANNEX_AFTER = [
  "That's the chapter. Town's next, when they're ready for us.",
  "Town paid in fuel and ammunition. The rack's full for once; sign for it anyway.",
  "The road's open, so the cars go somewhere now. Bring them back.",
  "Three on the wall: Range day, the Signal run, the road to Town. Good start.",
  "The mast at the yard answers again. Town comes on the air every evening at six.",
  "Traders from Town, in our plaza. I'd forgotten what new cloth looks like.",
];
export const TOWN = [
  ["Hale", "Council clerk", 3.0, -49.6, "The council sits on the first of the month. Until then you talk to me, and I write it down."],
  ["Odile", "Innkeeper", -26.4, -30.0, "Rooms are for paying guests. The courtyard is for everyone else, and so is the soup."],
  ["Tam", "Radio operator", 26.4, -38.0, "I hear your Sable every evening at six. Tell her the static is on her end."],
  ["Vera", "Trader", 11.6, -17.4, "We took the first truck out to your post. The second goes when the road stays quiet."],
];

export function people(map) { return map === 2 || map === 5 ? ANNEX : map === 6 ? TOWN : []; }

// The nearest contact within range of a player on foot (seat below 4), or -1.
export function nearest(map, slot, p) {
  const list = people(map);
  if (!list.length || slot >= 4 || !(p.health > 0 && p.vehicle < 0)) return -1;
  let best = TALK_RANGE, near = -1;
  list.forEach((c, i) => { const d = Math.hypot(p.x - c[2], p.z - c[3]); if (d <= best) { best = d; near = i; } });
  return near;
}
export function line(map, index) { return map === 5 ? ANNEX_AFTER[index] : people(map)[index][4]; }
