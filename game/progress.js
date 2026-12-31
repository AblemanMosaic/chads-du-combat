// r232: what the player's own matches add to their progress. The rules (totals, history, the
// looks earned) are the sealed Mosaic module chads-profile (game/profile.js runs it); this file
// only watches a live match the page plays in and, when a round is won, hands the module the
// player's own numbers for that round: only what happened while the seat was the player's counts
// (in a Bot Battle a bot plays the seat while the player watches after a death, and a watched
// Bot Battle is all bots: a round the player never held the seat in is not recorded). Replays
// and watch links never reach here. Nothing here can disturb a match: every failure is swallowed.
import { load, save, addMatch, loadWeapons, saveWeapons, weaponsAnswer, weaponAt, WEAPON_WORDS } from "./profile.js";

export class Progress {
  constructor() { this.round = -1; this.recorded = 0; this.last = null; this.reset(0, 0); }
  reset(t, score) {
    this.done = false; this.start = t; this.captures = 0; this.carrying = false; this.score = score;
    this.human = false;            // the seat was the player's on the last snapshot
    this.played = false;           // the player held the seat at some time this round
    this.seen = 0;                 // the round's kills already counted
    this.base = null;              // the seat's counters on the last snapshot
    this.sum = { kills: 0, deaths: 0, shots: 0, hits: 0, damage: 0, streak: 0, best: 0, longest: 0, weapons: [0, 0, 0, 0, 0, 0] };
    // r240: kills, shots and hits by weapon slot (0..8; weaponAt says where): shots and hits go to what the seat held when they rose
    this.byWeapon = new Array(WEAPON_WORDS).fill(0);
  }
  // wire: the snapshot's bytes; snap: snapOf(wire); t: seconds; tracker: the round's numbers.
  observe(wire, snap, t, tracker) {
    try {
      const w = new DataView(wire), own = snap.slot, team = (own & 3) < 2 ? 0 : 1, rules = w.getUint8(10228);
      const score = w.getInt32(56 + 4 * team, true);
      if (snap.round !== this.round) { this.round = snap.round; this.reset(t, score); }
      const human = !((snap.bots >>> own) & 1), was = this.human, s = this.sum, p = tracker.players[own];
      // what happened since the last snapshot is the player's when the seat was theirs then
      if (tracker.kills.length < this.seen) this.seen = 0;
      for (; this.seen < tracker.kills.length; ++this.seen) {
        const k = tracker.kills[this.seen];
        if (!was) continue;
        if (k.victim === own) { ++s.deaths; s.streak = 0; }
        else if (k.killer === own) {
          ++s.kills; s.best = Math.max(s.best, ++s.streak); s.longest = Math.max(s.longest, k.distance || 0);
          if (k.weapon >= 0 && k.weapon < 6) ++s.weapons[k.weapon];
          if (k.weapon >= 0 && k.weapon < 9) ++this.byWeapon[weaponAt(0, k.weapon)];
        }
      }
      if (p && p.seen) {
        const now = [p.shots, p.hits, p.dealt];
        if (was && this.base) {
          s.shots += Math.max(0, now[0] - this.base[0]); s.hits += Math.max(0, now[1] - this.base[1]); s.damage += Math.max(0, now[2] - this.base[2]);
          const row = 64 + 128 * own, weapon = w.getInt32(row + 20, true), vehicle = w.getInt32(row + 28, true);
          const slot = vehicle >= 0 ? 5 : weapon >= 0 && weapon < 5 ? weapon : weapon >= 5 && weapon <= 7 ? weapon + 1 : -1;
          if (slot >= 0) { this.byWeapon[weaponAt(1, slot)] += Math.max(0, now[0] - this.base[0]); this.byWeapon[weaponAt(2, slot)] += Math.max(0, now[1] - this.base[1]); }
        }
        this.base = now;
      }
      if (rules & 2) {
        // a capture of the player's: they carried the other team's flag and their team's count rose
        const word = w.getUint32(64 + 128 * (1 - team) + 44, true);
        const carrying = human && (word & 3) === 1 && ((word >>> 2) & 31) === own;
        if (this.carrying && score === this.score + 1) ++this.captures;
        this.carrying = carrying; this.score = score;
      }
      this.human = human;
      if (human) this.played = true;
      if (tracker.winner < 0 || this.done) return false;
      this.done = true;
      if (!this.played) return false;
      const teams = (snap.mode & 1) === 1;
      const match = { when: Math.floor(Date.now() / 1000), map: w.getUint32(0, true), rules: (rules & 64 ? 3 : rules & 2 ? 2 : teams ? 1 : 0) + (rules & 1 ? 4 : 0) + (rules & 8 ? 8 : 0),
                      kills: s.kills, deaths: s.deaths, shots: s.shots, hits: Math.min(s.hits, s.shots), damage: Math.round(s.damage), streak: s.best,
                      longestCm: Math.round(s.longest * 100), weapons: s.weapons, captures: this.captures, seconds: Math.max(0, Math.round(t - this.start)),
                      ended: (teams ? tracker.winner === team : human && tracker.winner === own) ? 1 : 0 };
      save(addMatch(load(), match));
      try { saveWeapons(weaponsAnswer(loadWeapons(), this.byWeapon)); } catch (e) { console.warn("weapons not recorded", e); }   // r240
      this.last = match; ++this.recorded;
      return true;
    } catch (e) { console.warn("progress not recorded", e); return false; }
  }
}
