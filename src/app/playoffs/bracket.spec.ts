import { describe, expect, it } from 'vitest';
import {
  GAMES,
  bracketSlots,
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

describe('score', () => {
  it('adds up to 30 for a perfect bracket', () => {
    expect(MAX_TOTAL_POINTS).toBe(6 * 1 + 4 * 2 + 2 * 4 + 8);
    expect(score(chalkBracket, chalkBracket)).toEqual({ points: 30, maxPoints: 30, correct: 13 });
  });

  it('starts everyone at 0 with the full 30 in reach', () => {
    expect(score(chalkBracket, {})).toEqual({ points: 0, maxPoints: 30, correct: 0 });
  });

  it('scores by team, not by bracket slot', () => {
    // You had the 3 seed beating the 2 seed; after a 7-seed upset the 3 actually plays the 4 —
    // in the other Divisional game — and wins. Still a correct Divisional pick.
    const picks = { ...chalkWildCard, 'AFC-DIV-2': 'AFC-3' };
    const results = { ...chalkWildCard, 'AFC-WC-1': 'AFC-7', 'AFC-DIV-2': 'AFC-3' };
    expect(score(picks, results).points).toBe(5 * 1 + 2);
  });

  it("doesn't count two picks that can no longer both happen", () => {
    // You have the 5 and the 6 both winning in the Divisional round (in your bracket they play
    // different opponents). Then the 7, 6, and 5 all win: the 5 and 6 meet, so only one can.
    const picks: Winners = {
      'AFC-WC-1': 'AFC-2',
      'AFC-WC-2': 'AFC-6',
      'AFC-WC-3': 'AFC-5',
      'AFC-DIV-1': 'AFC-6',
      'AFC-DIV-2': 'AFC-5',
    };
    expect(participants('AFC-DIV-1', picks)).toEqual(['AFC-1', 'AFC-6']);
    expect(participants('AFC-DIV-2', picks)).toEqual(['AFC-2', 'AFC-5']);

    const results = { 'AFC-WC-1': 'AFC-7', 'AFC-WC-2': 'AFC-6', 'AFC-WC-3': 'AFC-5' };
    expect(participants('AFC-DIV-2', results)).toEqual(['AFC-5', 'AFC-6']);
    const s = score(picks, results);
    expect(s.points).toBe(2);
    expect(s.maxPoints).toBe(2 + 2); // one of the two Divisional picks, not both
  });

  it('marks losers as eliminated', () => {
    expect(eliminatedTeams({ 'AFC-WC-1': 'AFC-7' })).toEqual(new Set(['AFC-2']));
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
