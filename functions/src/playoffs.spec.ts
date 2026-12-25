import { describe, expect, it } from 'vitest';
import * as app from '../../src/app/playoffs/bracket';
import {
  GAME_IDS,
  PlayoffDoc,
  PostGame,
  Seeds,
  gameIdFor,
  lockAtMillis,
  nextLockAt,
  nextLocks,
  parsePostseason,
  parseStandings,
  planSync,
  seedsToTeams,
  wildCardConfirms,
} from './playoffs';

// The real 2025 season (played January–February 2026), as ESPN reported it.
const SEEDS_2025: Seeds = {
  AFC: [
    'Denver Broncos',
    'New England Patriots',
    'Jacksonville Jaguars',
    'Pittsburgh Steelers',
    'Houston Texans',
    'Buffalo Bills',
    'Los Angeles Chargers',
  ],
  NFC: [
    'Seattle Seahawks',
    'Chicago Bears',
    'Philadelphia Eagles',
    'Carolina Panthers',
    'Los Angeles Rams',
    'San Francisco 49ers',
    'Green Bay Packers',
  ],
};

function g(away: string, home: string, winner: string | null, date: string, id = `${away}@${home}`): PostGame {
  return { espnId: id, kickoff: Date.parse(date), completed: winner != null, home, away, winner };
}

const WILD_CARD = [
  g('Los Angeles Rams', 'Carolina Panthers', 'Los Angeles Rams', '2026-01-10T21:30Z'),
  g('Green Bay Packers', 'Chicago Bears', 'Chicago Bears', '2026-01-11T01:00Z'),
  g('Buffalo Bills', 'Jacksonville Jaguars', 'Buffalo Bills', '2026-01-11T18:00Z'),
  g('San Francisco 49ers', 'Philadelphia Eagles', 'San Francisco 49ers', '2026-01-11T21:30Z'),
  g('Los Angeles Chargers', 'New England Patriots', 'New England Patriots', '2026-01-12T01:15Z'),
  g('Houston Texans', 'Pittsburgh Steelers', 'Houston Texans', '2026-01-13T01:15Z'),
];
const DIVISIONAL = [
  g('Buffalo Bills', 'Denver Broncos', 'Denver Broncos', '2026-01-17T21:30Z'),
  g('San Francisco 49ers', 'Seattle Seahawks', 'Seattle Seahawks', '2026-01-18T01:00Z'),
  g('Houston Texans', 'New England Patriots', 'New England Patriots', '2026-01-18T20:00Z'),
  g('Los Angeles Rams', 'Chicago Bears', 'Los Angeles Rams', '2026-01-18T23:30Z'),
];
const CONFERENCE = [
  g('New England Patriots', 'Denver Broncos', 'New England Patriots', '2026-01-25T20:00Z'),
  g('Los Angeles Rams', 'Seattle Seahawks', 'Seattle Seahawks', '2026-01-25T23:30Z'),
];
const SUPER_BOWL = [g('Seattle Seahawks', 'New England Patriots', 'Seattle Seahawks', '2026-02-08T23:30Z')];

function emptyDoc(teams: Record<string, string> = {}): PlayoffDoc {
  return {
    season: 2025,
    teams,
    games: Object.fromEntries(GAME_IDS.map((id) => [id, { kickoff: null, winner: null }])),
    lockAt: null,
  };
}

const JAN_1 = Date.parse('2026-01-01T12:00Z');
const MAR_1 = Date.parse('2026-03-01T12:00Z');

describe('parsing ESPN', () => {
  it('reads the 14 seeds from the standings', () => {
    const entry = (name: string, seed: number | null) => ({
      team: { displayName: name },
      stats: [{ name: 'playoffSeed', value: seed }],
    });
    const raw = {
      children: (['AFC', 'NFC'] as const).map((conf) => ({
        abbreviation: conf,
        standings: {
          entries: [...SEEDS_2025[conf].map((n, i) => entry(n, i + 1)), entry('Someone Else', 8), entry('Unseeded', null)],
        },
      })),
    };
    expect(parseStandings(raw)).toEqual(SEEDS_2025);
  });

  it('returns null without all 14 seeds', () => {
    expect(parseStandings({ children: [] })).toBeNull();
  });

  it('skips TBD placeholders, and placeholder times', () => {
    const raw = {
      events: [
        {
          id: '1',
          date: '2027-01-16T05:00Z',
          status: { type: { completed: false } },
          competitions: [
            {
              timeValid: false,
              competitors: [
                { homeAway: 'home', team: { id: '-1', displayName: 'TBD' } },
                { homeAway: 'away', team: { id: '-2', displayName: 'TBD' } },
              ],
            },
          ],
        },
        {
          id: '2',
          date: '2027-01-17T05:00Z',
          status: { type: { completed: false } },
          competitions: [
            {
              timeValid: false,
              competitors: [
                { homeAway: 'home', team: { id: '7', displayName: 'Denver Broncos' } },
                { homeAway: 'away', team: { id: '2', displayName: 'Buffalo Bills' } },
              ],
            },
          ],
        },
        {
          id: '3',
          date: '2026-01-10T21:30Z',
          status: { type: { completed: true } },
          competitions: [
            {
              timeValid: true,
              competitors: [
                { homeAway: 'home', winner: false, team: { id: '29', displayName: 'Carolina Panthers' } },
                { homeAway: 'away', winner: true, team: { id: '14', displayName: 'Los Angeles Rams' } },
              ],
            },
          ],
        },
      ],
    };
    expect(parsePostseason(raw)).toEqual([
      { espnId: '2', kickoff: null, completed: false, home: 'Denver Broncos', away: 'Buffalo Bills', winner: null },
      {
        espnId: '3',
        kickoff: Date.parse('2026-01-10T21:30Z'),
        completed: true,
        home: 'Carolina Panthers',
        away: 'Los Angeles Rams',
        winner: 'Los Angeles Rams',
      },
    ]);
  });
});

describe('placing ESPN games on the bracket', () => {
  it('maps seed pairs to games', () => {
    expect(gameIdFor(1, 'AFC-7', 'AFC-2')).toBe('AFC-WC-1');
    expect(gameIdFor(1, 'NFC-3', 'NFC-6')).toBe('NFC-WC-2');
    expect(gameIdFor(1, 'AFC-3', 'AFC-5')).toBeNull();
    expect(gameIdFor(2, 'AFC-1', 'AFC-6')).toBe('AFC-DIV-1');
    expect(gameIdFor(2, 'NFC-5', 'NFC-2')).toBe('NFC-DIV-2');
    expect(gameIdFor(3, 'AFC-2', 'AFC-1')).toBe('AFC-CONF');
    expect(gameIdFor(4, 'NFC-1', 'AFC-2')).toBe('SB');
    expect(gameIdFor(4, 'NFC-1', 'NFC-2')).toBeNull();
  });

  it('agrees with the app on every Divisional matchup', () => {
    // The app works out DIV-1/DIV-2 by reseeding; the sync by "has the 1 seed". Check every way
    // the Wild Card round can go.
    for (let mask = 0; mask < 8; mask++) {
      const results: app.Winners = {
        'AFC-WC-1': mask & 1 ? 'AFC-7' : 'AFC-2',
        'AFC-WC-2': mask & 2 ? 'AFC-6' : 'AFC-3',
        'AFC-WC-3': mask & 4 ? 'AFC-5' : 'AFC-4',
      };
      for (const id of ['AFC-DIV-1', 'AFC-DIV-2']) {
        const [a, b] = app.participants(id, results);
        expect(gameIdFor(2, a!, b!)).toBe(id);
      }
    }
  });

  it("uses the app's game ids and lock rule", () => {
    expect(GAME_IDS).toEqual(app.GAME_IDS);
    const games = [
      { kickoff: 5000, winner: null },
      { kickoff: 3000, winner: 'AFC-2' },
    ];
    expect(lockAtMillis(games, 100)).toBe(app.lockAtMillis(games, 100));
    expect(lockAtMillis(games, 4000)).toBe(app.lockAtMillis(games, 4000));
  });

  it("computes both stage locks the way the app does", () => {
    const games = Object.fromEntries(
      GAME_IDS.map((id, i) => [id, { kickoff: 10_000 - i * 100, winner: id === 'AFC-WC-2' ? 'AFC-3' : null }]),
    );
    for (const current of [{}, { lockAt: 50, divLockAt: null }, { lockAt: 9000, divLockAt: 20_000 }]) {
      for (const now of [100, 9500]) {
        expect(nextLocks(current, games, now)).toEqual(app.nextLocks(current, games, now));
      }
    }
    // A Wild Card result locks the Wild Card picks now, but not the bracket.
    expect(nextLocks({}, games, 100)).toEqual({ lockAt: 100, divLockAt: 10_000 - 12 * 100 });
  });

  it('confirms seeds against the Wild Card schedule', () => {
    expect(wildCardConfirms(SEEDS_2025, WILD_CARD)).toBe(true);
    expect(wildCardConfirms(SEEDS_2025, [])).toBe(false);
    const swapped = { ...SEEDS_2025, AFC: [...SEEDS_2025.AFC] };
    [swapped.AFC[1], swapped.AFC[2]] = [swapped.AFC[2]!, swapped.AFC[1]!];
    expect(wildCardConfirms(swapped, WILD_CARD)).toBe(false);
  });
});

describe('planSync on the real 2025 playoffs', () => {
  it('waits for the Wild Card schedule before filling in seeds', () => {
    const plan = planSync({ doc: emptyDoc(), seeds: SEEDS_2025, rounds: {}, forceSeeds: false, now: JAN_1 });
    expect(plan.doc.teams).toEqual({});
    expect(plan.changed).toBe(false);
  });

  it('fills in seeds when forced, even before the schedule is out', () => {
    const plan = planSync({ doc: emptyDoc(), seeds: SEEDS_2025, rounds: {}, forceSeeds: true, now: JAN_1 });
    expect(plan.doc.teams['AFC-1']).toBe('Denver Broncos');
    expect(plan.doc.teams['NFC-7']).toBe('Green Bay Packers');
    expect(plan.changed).toBe(true);
  });

  it('fills in seeds and Wild Card kickoffs once ESPN posts the schedule, and locks at the first kickoff', () => {
    const scheduled = WILD_CARD.map((x) => ({ ...x, completed: false, winner: null }));
    const plan = planSync({ doc: emptyDoc(), seeds: SEEDS_2025, rounds: { 1: scheduled }, forceSeeds: false, now: JAN_1 });
    expect(plan.doc.teams).toEqual(seedsToTeams(SEEDS_2025));
    expect(plan.doc.games['NFC-WC-3']!.kickoff).toBe(Date.parse('2026-01-10T21:30Z'));
    expect(plan.doc.games['AFC-WC-1']!.kickoff).toBe(Date.parse('2026-01-12T01:15Z'));
    expect(plan.doc.lockAt).toBe(Date.parse('2026-01-10T21:30Z'));
  });

  it('records every result, and they agree with the app\'s reseeding', () => {
    const plan = planSync({
      doc: emptyDoc(seedsToTeams(SEEDS_2025)),
      seeds: SEEDS_2025,
      rounds: { 1: WILD_CARD, 2: DIVISIONAL, 3: CONFERENCE, 4: SUPER_BOWL },
      forceSeeds: false,
      now: MAR_1,
    });
    const results: app.Winners = {};
    for (const [id, game] of Object.entries(plan.doc.games)) if (game.winner) results[id] = game.winner;

    expect(results).toEqual({
      'AFC-WC-1': 'AFC-2', // Patriots over Chargers
      'AFC-WC-2': 'AFC-6', // Bills at Jaguars
      'AFC-WC-3': 'AFC-5', // Texans at Steelers
      'NFC-WC-1': 'NFC-2', // Bears over Packers
      'NFC-WC-2': 'NFC-6', // 49ers at Eagles
      'NFC-WC-3': 'NFC-5', // Rams at Panthers
      'AFC-DIV-1': 'AFC-1', // Broncos over the lowest seed left, the Bills
      'AFC-DIV-2': 'AFC-2', // Patriots over Texans
      'NFC-DIV-1': 'NFC-1', // Seahawks over 49ers
      'NFC-DIV-2': 'NFC-5', // Rams at Bears
      'AFC-CONF': 'AFC-2',
      'NFC-CONF': 'NFC-1',
      SB: 'NFC-1',
    });
    // Every result is consistent with the app's bracket: nothing pruned.
    expect(app.prune(results)).toEqual(results);
    expect(plan.report.join('\n')).not.toContain("couldn't place");
  });

  it('leaves manual games, and existing winners, alone', () => {
    const doc = emptyDoc(seedsToTeams(SEEDS_2025));
    doc.games['NFC-WC-3'] = { kickoff: 1, winner: 'NFC-4', manual: true };
    doc.games['AFC-WC-1'] = { kickoff: null, winner: 'AFC-2' };
    const notFinal = WILD_CARD.map((x) => ({ ...x, completed: false, winner: null }));
    const plan = planSync({ doc, seeds: SEEDS_2025, rounds: { 1: notFinal }, forceSeeds: false, now: JAN_1 });
    expect(plan.doc.games['NFC-WC-3']).toMatchObject({ kickoff: 1, winner: 'NFC-4' });
    expect(plan.doc.games['AFC-WC-1']!.winner).toBe('AFC-2');
  });

  it("doesn't change seeds after picks lock", () => {
    const doc = { ...emptyDoc({ 'AFC-1': 'Someone' }), lockAt: JAN_1 - 1 };
    const plan = planSync({ doc, seeds: SEEDS_2025, rounds: {}, forceSeeds: true, now: JAN_1 });
    expect(plan.doc.teams).toEqual({ 'AFC-1': 'Someone' });
  });

  it('reports no change when there is none', () => {
    const first = planSync({
      doc: emptyDoc(seedsToTeams(SEEDS_2025)),
      seeds: SEEDS_2025,
      rounds: { 1: WILD_CARD },
      forceSeeds: false,
      now: MAR_1,
    });
    const again = planSync({ doc: first.doc, seeds: SEEDS_2025, rounds: { 1: WILD_CARD }, forceSeeds: false, now: MAR_1 });
    expect(again.changed).toBe(false);
  });
});

describe('nextLockAt', () => {
  it("never reopens picks once they've locked", () => {
    expect(nextLockAt(1000, [{ kickoff: 9000, winner: null }], 2000)).toBe(1000);
    expect(nextLockAt(null, [{ kickoff: 9000, winner: null }], 2000)).toBe(9000);
    expect(nextLockAt(5000, [{ kickoff: 9000, winner: null }], 2000)).toBe(9000);
  });
});
