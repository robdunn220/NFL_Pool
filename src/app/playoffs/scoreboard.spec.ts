import { describe, expect, it } from 'vitest';
import type { EspnGame } from '../services/espn.service';
import { GAMES } from './bracket';
import type { PlayoffDoc } from './playoff.model';
import { currentRound, scoreRows, teamIdByName } from './scoreboard';

const TEAMS: Record<string, string> = {
  'AFC-1': 'Denver Broncos',
  'AFC-2': 'New England Patriots',
  'AFC-3': 'Jacksonville Jaguars',
  'AFC-4': 'Pittsburgh Steelers',
  'AFC-5': 'Houston Texans',
  'AFC-6': 'Buffalo Bills',
  'AFC-7': 'Los Angeles Chargers',
  'NFC-1': 'Seattle Seahawks',
  'NFC-2': 'Chicago Bears',
  'NFC-3': 'Philadelphia Eagles',
  'NFC-4': 'Carolina Panthers',
  'NFC-5': 'Los Angeles Rams',
  'NFC-6': 'San Francisco 49ers',
  'NFC-7': 'Green Bay Packers',
};

function doc(winners: Record<string, string> = {}): PlayoffDoc {
  return {
    season: 2025,
    teams: TEAMS,
    games: Object.fromEntries(GAMES.map((g) => [g.id, { kickoff: null, winner: winners[g.id] ?? null }])),
    lockAt: null,
  };
}

function espn(away: string, home: string, state: string, winner?: 'home' | 'away'): EspnGame {
  const c = (name: string, homeAway: 'home' | 'away') => ({
    espnId: name,
    name,
    abbrev: name.slice(0, 3).toUpperCase(),
    logoUrl: '',
    score: 0,
    homeAway,
    winner: winner === homeAway,
  });
  return {
    id: `${away}@${home}`,
    date: '2026-01-10T21:30Z',
    state,
    completed: state === 'post',
    statusDetail: state === 'post' ? 'Final' : '',
    competitors: [c(away, 'away'), c(home, 'home')],
  };
}

describe('currentRound', () => {
  it('is null until the field is set', () => {
    expect(currentRound({ ...doc(), teams: {} })).toBeNull();
  });

  it('follows the earliest round with a game left', () => {
    expect(currentRound(doc())).toBe(1);
    const wc = {
      'AFC-WC-1': 'AFC-2', 'AFC-WC-2': 'AFC-6', 'AFC-WC-3': 'AFC-5',
      'NFC-WC-1': 'NFC-2', 'NFC-WC-2': 'NFC-6', 'NFC-WC-3': 'NFC-5',
    };
    expect(currentRound(doc(wc))).toBe(2);
  });
});

describe('scoreRows', () => {
  it('matches teams by name, with seeds', () => {
    expect(teamIdByName(doc(), 'Los Angeles Rams')).toBe('NFC-5');
    expect(teamIdByName(doc(), 'Los Angeles Chargers')).toBe('AFC-7');
    expect(teamIdByName(doc(), 'Dallas Cowboys')).toBeNull();
  });

  it('marks the teams you have winning this round, and how they did', () => {
    const picks = { 'NFC-WC-3': 'NFC-4', 'AFC-WC-2': 'AFC-6' };
    const rows = scoreRows(
      [
        espn('Los Angeles Rams', 'Carolina Panthers', 'post', 'away'),
        espn('Buffalo Bills', 'Jacksonville Jaguars', 'in'),
        espn('TBD', 'TBD', 'pre'),
      ],
      doc(),
      picks,
      1,
    );
    expect(rows).toHaveLength(2);
    // Live game first.
    expect(rows[0]!.away).toMatchObject({ seed: 6, picked: true, result: null });
    expect(rows[0]!.mine).toBe(true);
    // Panthers picked, Rams won.
    expect(rows[1]!.home).toMatchObject({ seed: 4, picked: true, result: 'loss' });
    expect(rows[1]!.away).toMatchObject({ seed: 5, picked: false, result: null });
  });
});
