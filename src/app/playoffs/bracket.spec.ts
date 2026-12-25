import { describe, expect, it } from 'vitest';
import {
  GAMES,
  bracketSlots,
  laterBracket,
  nextLocks,
  pickFor,
  wildCardDone,
  MAX_TOTAL_POINTS,
  eliminatedTeams,
  isConsistent,
  lockAtMillis,
  participants,
  prune,
  score,
  type Winners,
} from './bracket';

/** Higher seeds win every Wild Card game in both conferences. */
const chalkWildCard: Winners = {
  'AFC-WC-1': 'AFC-2',
  'AFC-WC-2': 'AFC-3',
  'AFC-WC-3': 'AFC-4',
  'NFC-WC-1': 'NFC-2',
  'NFC-WC-2': 'NFC-3',
  'NFC-WC-3': 'NFC-4',
};

const chalkBracket: Winners = {
  ...chalkWildCard,
  'AFC-DIV-1': 'AFC-1',
  'AFC-DIV-2': 'AFC-2',
  'NFC-DIV-1': 'NFC-1',
  'NFC-DIV-2': 'NFC-2',
  'AFC-CONF': 'AFC-1',
  'NFC-CONF': 'NFC-1',
  SB: 'AFC-1',
};

describe('participants', () => {
  it('pairs the Wild Card round 2v7, 3v6, 4v5', () => {
    expect(participants('AFC-WC-1', {})).toEqual(['AFC-2', 'AFC-7']);
    expect(participants('NFC-WC-2', {})).toEqual(['NFC-3', 'NFC-6']);
    expect(participants('AFC-WC-3', {})).toEqual(['AFC-4', 'AFC-5']);
  });

  it('gives the 1 seed the lowest seed left, and pairs the other two', () => {
    expect(participants('AFC-DIV-1', chalkWildCard)).toEqual(['AFC-1', 'AFC-4']);
    expect(participants('AFC-DIV-2', chalkWildCard)).toEqual(['AFC-2', 'AFC-3']);
  });

  it('reseeds after an upset', () => {
    // The 7 seed wins: the 1 seed hosts them, and 3 plays 4.
    const upset = { ...chalkWildCard, 'AFC-WC-1': 'AFC-7' };
    expect(participants('AFC-DIV-1', upset)).toEqual(['AFC-1', 'AFC-7']);
    expect(participants('AFC-DIV-2', upset)).toEqual(['AFC-3', 'AFC-4']);
  });

  it('leaves the Divisional opponents unknown until every Wild Card game in the conference is in', () => {
    const partial = { 'AFC-WC-1': 'AFC-2', 'AFC-WC-2': 'AFC-6' };
    expect(participants('AFC-DIV-1', partial)).toEqual(['AFC-1', null]);
    expect(participants('AFC-DIV-2', partial)).toEqual([null, null]);
  });

  it('puts the higher seed first in the conference final, AFC first in the Super Bowl', () => {
    const w = { 'AFC-DIV-1': 'AFC-5', 'AFC-DIV-2': 'AFC-2', 'AFC-CONF': 'AFC-5', 'NFC-CONF': 'NFC-1' };
    expect(participants('AFC-CONF', w)).toEqual(['AFC-2', 'AFC-5']);
    expect(participants('SB', w)).toEqual(['AFC-5', 'NFC-1']);
  });
});

describe('prune', () => {
  it('keeps a consistent bracket whole', () => {
    expect(prune(chalkBracket)).toEqual(chalkBracket);
    expect(isConsistent(chalkBracket)).toBe(true);
  });

  it('drops later picks that no longer fit after a Wild Card pick changes', () => {
    // Switching WC-3 to the 5 seed moves the 5 into the 1 seed's game; the AFC-4-related pick goes.
    const picks = { ...chalkBracket, 'AFC-DIV-1': 'AFC-4', 'AFC-CONF': 'AFC-4', SB: 'AFC-4' };
    const out = prune({ ...picks, 'AFC-WC-3': 'AFC-5' });
    expect(out['AFC-DIV-1']).toBeUndefined();
    expect(out['AFC-CONF']).toBeUndefined();
    expect(out['SB']).toBeUndefined();
    expect(out['AFC-DIV-2']).toBe('AFC-2'); // still 2 v 3
    expect(out['NFC-CONF']).toBe('NFC-1');
  });

  it('rejects unknown games and impossible winners', () => {
    expect(isConsistent({ 'AFC-WC-9': 'AFC-2' })).toBe(false);
    expect(isConsistent({ 'AFC-WC-1': 'AFC-3' })).toBe(false);
  });
});

describe('laterBracket', () => {
  it("builds stage 2 on the real Wild Card results, not the player's Wild Card picks", () => {
    // Picked chalk in the Wild Card round, but the 7 seed won: the 1 seed really hosts the 7.
    const results = { ...chalkWildCard, 'AFC-WC-1': 'AFC-7' };
    const picks = { ...chalkWildCard, 'AFC-DIV-1': 'AFC-7', 'AFC-DIV-2': 'AFC-4' };
    const later = laterBracket(picks, results);
    expect(later['AFC-WC-1']).toBe('AFC-7');
    expect(later['AFC-DIV-1']).toBe('AFC-7');
    expect(later['AFC-DIV-2']).toBe('AFC-4');
    expect(pickFor('AFC-WC-1', picks, results)).toBe('AFC-2'); // the Wild Card pick as made
  });

  it('drops a stage-2 pick that no longer fits the real matchups', () => {
    expect(laterBracket({ 'AFC-DIV-1': 'AFC-4' }, { ...chalkWildCard, 'AFC-WC-1': 'AFC-7' })).not.toHaveProperty(
      'AFC-DIV-1',
    );
  });

  it('knows when every Wild Card game is final', () => {
    expect(wildCardDone(chalkWildCard)).toBe(true);
    expect(wildCardDone({ 'AFC-WC-1': 'AFC-2' })).toBe(false);
  });
});

describe('score', () => {
  it('adds up to 30 for a perfect run', () => {
    expect(MAX_TOTAL_POINTS).toBe(6 * 1 + 4 * 2 + 2 * 4 + 8);
    expect(score(chalkBracket, chalkBracket)).toEqual({ points: 30, maxPoints: 30, correct: 13 });
  });

  it('counts the whole bracket as still in reach while stage 2 is open', () => {
    expect(score(chalkWildCard, {}, { wildCard: false, bracket: true })).toEqual({ points: 0, maxPoints: 30, correct: 0 });
  });

  it('scores the Wild Card picks game by game', () => {
    const results = { ...chalkWildCard, 'AFC-WC-1': 'AFC-7' };
    expect(score(chalkWildCard, results, { wildCard: false, bracket: true })).toEqual({
      points: 5,
      maxPoints: 5 + 24,
      correct: 5,
    });
  });

  it('scores stage 2 on the real matchups, whatever the Wild Card picks were', () => {
    const results = { ...chalkWildCard, 'AFC-WC-1': 'AFC-7', 'AFC-DIV-1': 'AFC-7' };
    const picks = { ...chalkWildCard, 'AFC-DIV-1': 'AFC-7' };
    expect(score(picks, results).points).toBe(5 + 2);
  });

  it('drops later picks of a team that has been knocked out, and unpicked games once locked', () => {
    const picks = { ...chalkBracket };
    const results = { ...chalkWildCard, 'AFC-DIV-1': 'AFC-4' }; // the 1 seed loses
    const s = score(picks, results); // stage 2 locked
    expect(s.points).toBe(6);
    // Alive: AFC-DIV-2 (2), NFC-DIV-1 (2), NFC-DIV-2 (2), NFC-CONF (4). Out: AFC-CONF, SB (AFC-1).
    expect(s.maxPoints).toBe(6 + 2 + 2 + 2 + 4);
    expect(score({ ...chalkWildCard }, chalkWildCard).maxPoints).toBe(6);
  });

  it('marks losers as eliminated', () => {
    expect(eliminatedTeams({ 'AFC-WC-1': 'AFC-7' })).toEqual(new Set(['AFC-2']));
  });
});

describe('nextLocks', () => {
  const games = (over: Record<string, { kickoff: number | null; winner: string | null }>) =>
    Object.fromEntries(GAMES.map((g) => [g.id, over[g.id] ?? { kickoff: null, winner: null }]));

  it('locks the Wild Card picks at the first Wild Card kickoff, the bracket at the first Divisional one', () => {
    const g = games({
      'AFC-WC-1': { kickoff: 1000, winner: null },
      'NFC-WC-2': { kickoff: 900, winner: null },
      'AFC-DIV-1': { kickoff: 5000, winner: null },
      'NFC-DIV-2': { kickoff: 4000, winner: null },
    });
    expect(nextLocks({}, g, 0)).toEqual({ lockAt: 900, divLockAt: 4000 });
  });

  it("doesn't lock the bracket when a Wild Card result goes in", () => {
    const g = games({ 'AFC-WC-1': { kickoff: null, winner: 'AFC-2' } });
    expect(nextLocks({}, g, 100)).toEqual({ lockAt: 100, divLockAt: null });
  });
});

describe('lockAtMillis', () => {
  it('locks at the first kickoff', () => {
    const games = GAMES.map((g, i) => ({ kickoff: 1000 + i, winner: null }));
    expect(lockAtMillis(games, 0)).toBe(1000);
  });

  it('locks now if a result is entered before the first kickoff', () => {
    expect(lockAtMillis([{ kickoff: 5000, winner: 'AFC-2' }], 100)).toBe(100);
  });

  it('is null with nothing scheduled', () => {
    expect(lockAtMillis([{ kickoff: null, winner: null }], 100)).toBeNull();
  });
});

describe('bracketSlots', () => {
  // The bracket: 1 seed and 3 seed through to the NFC Championship, 1 seed to win it.
  const picks: Winners = { ...chalkWildCard, 'NFC-DIV-1': 'NFC-1', 'NFC-DIV-2': 'NFC-3', 'NFC-CONF': 'NFC-1' };

  it("shows the bracket's own matchup while nothing is decided", () => {
    expect(bracketSlots('NFC-CONF', picks, chalkWildCard)).toEqual([
      { team: 'NFC-1', replaced: null },
      { team: 'NFC-3', replaced: null },
    ]);
  });

  it('puts the team that really advanced in place of the pick that lost, and keeps the live pick', () => {
    const results: Winners = { ...chalkWildCard, 'NFC-DIV-2': 'NFC-2' };
    expect(bracketSlots('NFC-CONF', picks, results)).toEqual([
      { team: 'NFC-1', replaced: null },
      { team: 'NFC-2', replaced: 'NFC-3' },
    ]);
  });

  it('matches replacements by the game that fed the slot, whatever the seed order', () => {
    const results: Winners = { ...chalkWildCard, 'NFC-DIV-1': 'NFC-4', 'NFC-DIV-2': 'NFC-2' };
    expect(bracketSlots('NFC-CONF', picks, results)).toEqual([
      { team: 'NFC-4', replaced: 'NFC-1' },
      { team: 'NFC-2', replaced: 'NFC-3' },
    ]);
  });

  it('fills a slot the bracket left empty', () => {
    const results: Winners = { ...chalkWildCard, 'NFC-DIV-2': 'NFC-2' };
    expect(bracketSlots('NFC-CONF', { ...chalkWildCard, 'NFC-DIV-1': 'NFC-1' }, results)).toEqual([
      { team: 'NFC-1', replaced: null },
      { team: 'NFC-2', replaced: null },
    ]);
  });

  it('replaces a reseeded Divisional opponent once every Wild Card game is in', () => {
    // Bracket: chalk Wild Card, so the 1 seed hosts the 4 seed. Really, the 7 seed won.
    const results: Winners = { ...chalkWildCard, 'NFC-WC-1': 'NFC-7' };
    expect(bracketSlots('NFC-DIV-1', chalkWildCard, results)).toEqual([
      { team: 'NFC-1', replaced: null },
      { team: 'NFC-7', replaced: 'NFC-4' },
    ]);
  });
});
