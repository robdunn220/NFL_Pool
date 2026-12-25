import { GAMES, ROUNDS, prune, type TeamId, type Winners } from './bracket';
import { teamAbbr } from '../core/nfl-teams';

/** One game as stored on the playoff document. */
export interface StoredPlayoffGame {
  /** Kickoff, epoch ms, or null until the NFL schedules it. */
  kickoff: number | null;
  winner: TeamId | null;
  /** When true, the ESPN sync leaves this game alone (an admin's hand edit). */
  manual?: boolean;
  /** ESPN's id for the game, recorded by the sync. */
  espnId?: string | null;
}

/**
 * The playoff bracket for one season, at playoffs/{season} (the season the playoffs end, e.g.
 * "2026" for the playoffs played in January 2027 — the same season number the Sunday pool uses).
 */
export interface PlayoffDoc {
  season: number;
  /** Team name keyed by TeamId ("AFC-1" -> "Kansas City Chiefs"). Empty until the field is set. */
  teams: Record<string, string>;
  games: Record<string, StoredPlayoffGame>;
  /** Wild Card picks lock at this moment (epoch ms): the first Wild Card kickoff. */
  lockAt: number | null;
  /** The bracket (Divisional on) locks at this moment: the first Divisional kickoff. */
  divLockAt?: number | null;
  /** The ESPN sync's last run (functions/src/playoffs.ts). */
  lastSync?: { at: number; ok: boolean; message: string };
}

/**
 * One player's picks, both stages in one map: Wild Card picks from playoffs/{season}/brackets/{uid}
 * and Divisional-on picks from playoffs/{season}/divisional/{uid}.
 */
export interface PlayoffBracket {
  uid: string;
  displayName: string;
  picks: Winners;
}

export function gameLabel(id: string): string {
  const def = GAMES.find((g) => g.id === id)!;
  const round = ROUNDS.find((r) => r.round === def.round)!;
  if (def.round === 4) return 'Super Bowl';
  if (def.round === 3) return `${def.conf} Championship`;
  return `${def.conf} ${round.name}`;
}

/**
 * The results recorded so far, as a Winners map. Pruned, so a result that no longer fits (an
 * earlier game corrected by hand) is ignored rather than scored.
 */
export function resultsOf(doc: PlayoffDoc | null): Winners {
  const out: Winners = {};
  if (!doc) return out;
  for (const [id, g] of Object.entries(doc.games ?? {})) if (g?.winner) out[id] = g.winner;
  return prune(out);
}

/** Wild Card picks are locked. */
export function isPlayoffLocked(doc: PlayoffDoc | null, nowMs: number): boolean {
  return doc?.lockAt != null && nowMs >= doc.lockAt;
}

/** The Divisional-on bracket is locked. */
export function isBracketLocked(doc: PlayoffDoc | null, nowMs: number): boolean {
  return doc?.divLockAt != null && nowMs >= doc.divLockAt;
}

/** True once all 14 seeds have a team. */
export function fieldIsSet(doc: PlayoffDoc | null): boolean {
  return !!doc && Object.values(doc.teams ?? {}).filter((n) => n?.trim()).length >= 14;
}

export function teamName(doc: PlayoffDoc | null, id: TeamId | null): string {
  if (id == null) return 'TBD';
  return doc?.teams?.[id]?.trim() || `${id.slice(0, 3)} #${id.slice(4)}`;
}

/** "Chiefs" from "Kansas City Chiefs" — what fits in a bracket slot on a phone. */
export function shortName(doc: PlayoffDoc | null, id: TeamId | null): string {
  if (id == null) return 'TBD';
  const full = doc?.teams?.[id]?.trim();
  return full ? full.split(/\s+/).slice(-1)[0]! : `${id.slice(0, 3)} #${id.slice(4)}`;
}

/** ESPN's logo for a team, or null when the name isn't a known NFL team. */
export function logoUrl(doc: PlayoffDoc | null, id: TeamId | null): string | null {
  const full = id == null ? '' : doc?.teams?.[id]?.trim();
  if (!full) return null;
  const abbr = teamAbbr(full);
  if (abbr.length < 2 || !KNOWN_ABBRS.has(abbr)) return null;
  return `https://a.espncdn.com/i/teamlogos/nfl/500/${abbr.toLowerCase()}.png`;
}

const KNOWN_ABBRS = new Set(
  'ARI ATL BAL BUF CAR CHI CIN CLE DAL DEN DET GB HOU IND JAX KC LV LAC LAR MIA MIN NE NO NYG NYJ PHI PIT SF SEA TB TEN WSH'.split(
    ' ',
  ),
);

/** The 32 teams, for the admin's team pickers. */
export const NFL_TEAM_NAMES = [
  'Arizona Cardinals',
  'Atlanta Falcons',
  'Baltimore Ravens',
  'Buffalo Bills',
  'Carolina Panthers',
  'Chicago Bears',
  'Cincinnati Bengals',
  'Cleveland Browns',
  'Dallas Cowboys',
  'Denver Broncos',
  'Detroit Lions',
  'Green Bay Packers',
  'Houston Texans',
  'Indianapolis Colts',
  'Jacksonville Jaguars',
  'Kansas City Chiefs',
  'Las Vegas Raiders',
  'Los Angeles Chargers',
  'Los Angeles Rams',
  'Miami Dolphins',
  'Minnesota Vikings',
  'New England Patriots',
  'New Orleans Saints',
  'New York Giants',
  'New York Jets',
  'Philadelphia Eagles',
  'Pittsburgh Steelers',
  'San Francisco 49ers',
  'Seattle Seahawks',
  'Tampa Bay Buccaneers',
  'Tennessee Titans',
  'Washington Commanders',
];

/** "2d 4h", "3h 12m", "4:05" — or null once the moment has passed. */
export function formatCountdown(targetMs: number | null, nowMs: number): string | null {
  if (targetMs == null) return null;
  const total = Math.floor((targetMs - nowMs) / 1000);
  if (total <= 0) return null;
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatKickoff(ms: number | null): string {
  if (ms == null) return 'Time TBA';
  return new Date(ms).toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}
