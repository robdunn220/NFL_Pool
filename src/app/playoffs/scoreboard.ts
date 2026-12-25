/**
 * Pure helpers behind the playoff scoreboard strip (components/playoff-scoreboard.ts), kept free
 * of Angular so they can be tested on their own.
 */
import type { EspnCompetitor, EspnGame } from '../services/espn.service';
import { GAMES, ROUNDS, type TeamId, type Winners } from './bracket';
import { resultsOf, type PlayoffDoc } from './playoff.model';

/** ESPN's postseason week for each round (week 4 is the Pro Bowl). */
export const ESPN_WEEK: Record<number, number> = { 1: 1, 2: 2, 3: 3, 4: 5 };

/**
 * The round the strip follows: the earliest one with a game still to be decided, so it moves on
 * to the Divisional round as soon as the last Wild Card game goes final. The Super Bowl once
 * everything is done. Null until the field is set.
 */
export function currentRound(doc: PlayoffDoc | null): number | null {
  if (!doc || Object.keys(doc.teams ?? {}).length < 14) return null;
  const results = resultsOf(doc);
  for (const r of ROUNDS) {
    if (GAMES.some((g) => g.round === r.round && results[g.id] == null)) return r.round;
  }
  return 4;
}

/** "kansascitychiefs" -> "chiefs": the nickname alone. All 32 are unique. */
function nickname(name: string): string {
  return (name.trim().split(/\s+/).slice(-1)[0] ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** The bracket's TeamId for an ESPN team name, or null when it isn't one of the 14 seeds. */
export function teamIdByName(doc: PlayoffDoc, name: string): TeamId | null {
  const nick = nickname(name);
  if (!nick) return null;
  const hit = Object.entries(doc.teams ?? {}).find(([, n]) => n && nickname(n) === nick);
  return hit ? hit[0] : null;
}

export interface ScoreTeam extends EspnCompetitor {
  seed: number | null;
  /** You picked this team to win in this round. */
  picked: boolean;
  /** How that pick turned out, once the game is final. */
  result: 'win' | 'loss' | null;
}

export interface ScoreRow {
  id: string;
  state: string;
  completed: boolean;
  statusDetail: string;
  away: ScoreTeam;
  home: ScoreTeam;
  mine: boolean;
}

/**
 * ESPN's games for the round, with seeds and your picks marked. Scoring is by team, so "your
 * pick" in a game is any team you have winning in this round — whoever it ends up playing.
 */
export function scoreRows(games: EspnGame[], doc: PlayoffDoc, myPicks: Winners, round: number): ScoreRow[] {
  const pickedThisRound = new Set(GAMES.filter((g) => g.round === round).map((g) => myPicks[g.id]).filter(Boolean));
  const rows: ScoreRow[] = [];
  for (const e of games) {
    const side = (homeAway: 'home' | 'away'): ScoreTeam | null => {
      const c = e.competitors.find((x) => x.homeAway === homeAway);
      if (!c) return null;
      const id = teamIdByName(doc, c.name);
      const picked = id != null && pickedThisRound.has(id);
      return {
        ...c,
        seed: id ? Number(id.slice(4)) : null,
        picked,
        result: picked && e.completed ? (c.winner ? 'win' : 'loss') : null,
      };
    };
    const home = side('home');
    const away = side('away');
    if (!home || !away || home.name === 'TBD' || away.name === 'TBD') continue;
    rows.push({
      id: e.id,
      state: e.state,
      completed: e.completed,
      statusDetail: e.statusDetail,
      home,
      away,
      mine: home.picked || away.picked,
    });
  }
  // Live first, then upcoming, then finals.
  const rank = (r: ScoreRow) => (r.state === 'in' ? 0 : r.completed ? 2 : 1);
  const date = (r: ScoreRow) => games.find((g) => g.id === r.id)?.date ?? '';
  return rows.sort((a, b) => rank(a) - rank(b) || date(a).localeCompare(date(b)));
}
