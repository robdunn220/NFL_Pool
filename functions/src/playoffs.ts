/**
 * ESPN sync for the playoff bracket (playoffs/{season}).
 *
 * Two feeds, both public and keyless:
 *   - standings (`playoffSeed` on each team) — the 14 seeds
 *   - the postseason scoreboard (`seasontype=3`) — kickoffs and winners, by week:
 *     1 Wild Card, 2 Divisional, 3 Conference, 5 Super Bowl (week 4 is the Pro Bowl)
 *
 * ESPN's scoreboard carries no seeds, so its games are tied to ours by team name against the seeds
 * already on the bracket. Tying an ESPN game to one of OUR game ids needs no reseeding logic:
 * Wild Card games are fixed seed pairs, the Divisional game with the 1 seed in it is always DIV-1,
 * and the conference finals and Super Bowl are one game each.
 *
 * NOTE: the game ids and `lockAtMillis` mirror src/app/playoffs/bracket.ts — functions is a
 * separate package and can't import it. playoffs.spec.ts checks the two agree.
 */
import { sameTeam } from './espn';

const BASE = 'https://site.api.espn.com/apis';
const STANDINGS = `${BASE}/v2/sports/football/nfl/standings`;
const SCOREBOARD = `${BASE}/site/v2/sports/football/nfl/scoreboard`;

export type Conference = 'AFC' | 'NFC';
const CONFERENCES: Conference[] = ['AFC', 'NFC'];

export const GAME_IDS = [
  'AFC-WC-1', 'AFC-WC-2', 'AFC-WC-3', 'NFC-WC-1', 'NFC-WC-2', 'NFC-WC-3',
  'AFC-DIV-1', 'AFC-DIV-2', 'NFC-DIV-1', 'NFC-DIV-2',
  'AFC-CONF', 'NFC-CONF',
  'SB',
];

/** ESPN postseason week number for each of our rounds. */
export const ROUND_WEEKS: { round: number; week: number; name: string }[] = [
  { round: 1, week: 1, name: 'Wild Card' },
  { round: 2, week: 2, name: 'Divisional' },
  { round: 3, week: 3, name: 'Conference' },
  { round: 4, week: 5, name: 'Super Bowl' },
];

/** Mirrors StoredPlayoffGame / PlayoffDoc in src/app/playoffs/playoff.model.ts. */
export interface StoredGame {
  kickoff: number | null;
  winner: string | null;
  /** When true, the sync leaves this game alone (an admin's hand edit). */
  manual?: boolean;
  espnId?: string | null;
}

export interface PlayoffDoc {
  season: number;
  teams: Record<string, string>;
  games: Record<string, StoredGame>;
  /** Wild Card picks lock: the first Wild Card kickoff. */
  lockAt: number | null;
  /** The Divisional-on bracket locks: the first Divisional kickoff. */
  divLockAt?: number | null;
  lastSync?: { at: number; ok: boolean; message: string };
}

/** Team names by seed (index 0 = the 1 seed), per conference. */
export type Seeds = Record<Conference, string[]>;

export interface PostGame {
  espnId: string;
  /** Kickoff, epoch ms — null while ESPN only has a date ("1/16 - TBD"). */
  kickoff: number | null;
  completed: boolean;
  home: string;
  away: string;
  /** Winner's name once final. */
  winner: string | null;
}

// --- Parsing (pure) ---

interface RawStandings {
  children?: {
    abbreviation?: string;
    standings?: {
      entries?: {
        team?: { displayName?: string };
        stats?: { name?: string; value?: number | null }[];
      }[];
    };
  }[];
}

/** The 7 seeded teams per conference, or null when ESPN doesn't have all 14 seeds. */
export function parseStandings(raw: RawStandings): Seeds | null {
  const out: Partial<Seeds> = {};
  for (const conf of CONFERENCES) {
    const child = raw.children?.find((c) => c.abbreviation === conf);
    const bySeed = new Map<number, string>();
    for (const e of child?.standings?.entries ?? []) {
      const seed = e.stats?.find((s) => s.name === 'playoffSeed')?.value;
      const name = e.team?.displayName;
      if (name && seed != null && seed >= 1 && seed <= 7) bySeed.set(seed, name);
    }
    if (bySeed.size !== 7) return null;
    out[conf] = [1, 2, 3, 4, 5, 6, 7].map((s) => bySeed.get(s)!);
  }
  return out as Seeds;
}

interface RawScoreboard {
  events?: {
    id?: string;
    date?: string;
    status?: { type?: { completed?: boolean } };
    competitions?: {
      timeValid?: boolean;
      competitors?: { homeAway?: string; winner?: boolean; team?: { id?: string; displayName?: string } }[];
    }[];
  }[];
}

/** Postseason games with two real teams. ESPN lists future games with "TBD" placeholder teams. */
export function parsePostseason(raw: RawScoreboard): PostGame[] {
  const out: PostGame[] = [];
  for (const e of raw.events ?? []) {
    const comp = e.competitions?.[0];
    const real = (comp?.competitors ?? []).filter((c) => c.team?.displayName && c.team.displayName !== 'TBD' && !(c.team.id ?? '').startsWith('-'));
    const home = real.find((c) => c.homeAway === 'home');
    const away = real.find((c) => c.homeAway === 'away');
    if (!home || !away) continue;
    const completed = !!e.status?.type?.completed;
    const winner = completed ? (real.find((c) => c.winner)?.team?.displayName ?? null) : null;
    const ms = e.date ? Date.parse(e.date) : NaN;
    out.push({
      espnId: e.id ?? '',
      kickoff: comp?.timeValid === false || Number.isNaN(ms) ? null : ms,
      completed,
      home: home.team!.displayName!,
      away: away.team!.displayName!,
      winner,
    });
  }
  return out;
}

// --- Fetching ---

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`ESPN ${res.status} for ${url}`);
  return (await res.json()) as T;
}

export async function fetchSeeds(season: number): Promise<Seeds | null> {
  return parseStandings(await getJson<RawStandings>(`${STANDINGS}?season=${season}`));
}

export async function fetchRound(season: number, week: number): Promise<PostGame[]> {
  return parsePostseason(
    await getJson<RawScoreboard>(`${SCOREBOARD}?seasontype=3&week=${week}&dates=${season}&limit=100`),
  );
}

// --- Planning (pure) ---

/** Which TeamId ("AFC-3") a name belongs to on this bracket, or null. */
export function teamIdOf(teams: Record<string, string>, name: string): string | null {
  const hits = Object.entries(teams).filter(([, n]) => n && sameTeam(n, name));
  return hits.length === 1 ? hits[0]![0] : null;
}

const WILD_CARD: Record<string, string> = { '2-7': 'WC-1', '3-6': 'WC-2', '4-5': 'WC-3' };

/** Our game id for an ESPN game between teams `a` and `b` in `round`, or null if it can't be one. */
export function gameIdFor(round: number, a: string, b: string): string | null {
  const [ca, cb] = [a.slice(0, 3), b.slice(0, 3)];
  const [sa, sb] = [Number(a.slice(4)), Number(b.slice(4))].sort((x, y) => x - y) as [number, number];
  if (round === 4) return ca !== cb ? 'SB' : null;
  if (ca !== cb) return null;
  if (round === 1) {
    const slot = WILD_CARD[`${sa}-${sb}`];
    return slot ? `${ca}-${slot}` : null;
  }
  if (round === 2) return sa === 1 ? `${ca}-DIV-1` : `${ca}-DIV-2`;
  if (round === 3) return `${ca}-CONF`;
  return null;
}

/** True when ESPN's Wild Card games are exactly 2v7, 3v6, 4v5 in both conferences for these seeds. */
export function wildCardConfirms(seeds: Seeds, wildCard: PostGame[]): boolean {
  for (const conf of CONFERENCES) {
    for (const [hi, lo] of [[2, 7], [3, 6], [4, 5]] as const) {
      const home = seeds[conf][hi - 1]!;
      const away = seeds[conf][lo - 1]!;
      if (!wildCard.some((g) => sameTeam(g.home, home) && sameTeam(g.away, away))) return false;
    }
  }
  return true;
}

export function seedsToTeams(seeds: Seeds): Record<string, string> {
  const out: Record<string, string> = {};
  for (const conf of CONFERENCES) seeds[conf].forEach((name, i) => (out[`${conf}-${i + 1}`] = name));
  return out;
}

/** Mirrors lockAtMillis in src/app/playoffs/bracket.ts. */
export function lockAtMillis(games: { kickoff: number | null; winner: string | null }[], nowMs: number): number | null {
  const kickoffs = games.map((g) => g.kickoff).filter((k): k is number => k != null);
  let lockAt = kickoffs.length ? Math.min(...kickoffs) : null;
  if (games.some((g) => g.winner != null) && (lockAt == null || lockAt > nowMs)) lockAt = nowMs;
  return lockAt;
}

export interface SyncInput {
  doc: PlayoffDoc;
  /** ESPN's seeds, when they were fetched. */
  seeds: Seeds | null;
  /** ESPN's games, by our round number. */
  rounds: Record<number, PostGame[]>;
  /** Replace the seeds with ESPN's even if the Wild Card schedule doesn't confirm them yet. */
  forceSeeds: boolean;
  now: number;
}

export interface SyncPlan {
  doc: PlayoffDoc;
  changed: boolean;
  report: string[];
}

function isFieldSet(teams: Record<string, string>): boolean {
  return Object.values(teams).filter((n) => n?.trim()).length >= 14;
}

/**
 * Works out the new playoff document. Pure, so it can be tested on recorded ESPN data.
 *
 * Seeds are filled in once ESPN's Wild Card schedule confirms them (or right away when forced),
 * and never after picks lock — moving a team to another seed then would rewrite everyone's
 * bracket. Games marked `manual` are left alone. A winner is only ever added, never cleared, so a
 * result an admin entered by hand isn't wiped by a feed that's a step behind.
 */
export function planSync({ doc, seeds, rounds, forceSeeds, now }: SyncInput): SyncPlan {
  const report: string[] = [];
  const next: PlayoffDoc = {
    ...doc,
    teams: { ...(doc.teams ?? {}) },
    games: Object.fromEntries(
      GAME_IDS.map((id) => {
        const g = doc.games?.[id];
        return [id, { kickoff: g?.kickoff ?? null, winner: g?.winner ?? null, manual: !!g?.manual, espnId: g?.espnId ?? null }];
      }),
    ),
  };
  const locked = doc.lockAt != null && now >= doc.lockAt;

  // Seeds.
  if (seeds) {
    const fresh = seedsToTeams(seeds);
    const same = Object.entries(fresh).every(([id, name]) => next.teams[id] === name);
    const confirmed = wildCardConfirms(seeds, rounds[1] ?? []);
    if (same) {
      report.push('Seeds: already match ESPN.');
    } else if (locked) {
      report.push("Seeds: ESPN's differ, but picks are locked, so they were left alone.");
    } else if (forceSeeds || (confirmed && !isFieldSet(next.teams))) {
      next.teams = fresh;
      report.push(
        `Seeds: imported from ESPN${confirmed ? '' : " (ESPN's current projection — the Wild Card schedule isn't out yet)"}.`,
      );
      for (const conf of CONFERENCES) report.push(`  ${conf}: ${seeds[conf].map((n, i) => `${i + 1}. ${n}`).join(', ')}`);
    } else if (!confirmed) {
      report.push("Seeds: not final yet (ESPN hasn't posted the Wild Card matchups). Use Import seeds to load the current projection.");
    } else {
      report.push("Seeds: ESPN's differ from the ones entered here. Use Import seeds to replace them.");
    }
  } else {
    report.push("Seeds: ESPN doesn't have all 14 yet.");
  }

  // Games, round by round.
  const teams = next.teams;
  for (const r of ROUND_WEEKS) {
    const games = rounds[r.round] ?? [];
    let matched = 0;
    for (const pg of games) {
      const a = teamIdOf(teams, pg.home);
      const b = teamIdOf(teams, pg.away);
      const id = a && b ? gameIdFor(r.round, a, b) : null;
      if (!id) {
        report.push(`  ${r.name}: couldn't place ${pg.away} at ${pg.home} on the bracket — check the seeds.`);
        continue;
      }
      matched++;
      const g = next.games[id]!;
      if (g.manual) continue;
      g.espnId = pg.espnId || g.espnId || null;
      if (pg.kickoff != null) g.kickoff = pg.kickoff;
      if (pg.completed && pg.winner) {
        const w = teamIdOf(teams, pg.winner);
        if (w === a || w === b) g.winner = w;
      }
    }
    if (games.length) {
      const final = games.filter((g) => g.completed).length;
      report.push(`${r.name}: ${matched}/${games.length} games matched, ${final} final.`);
    }
  }

  Object.assign(next, nextLocks(doc, next.games, now));

  return { doc: next, changed: canonical(next) !== canonical(doc), report };
}

/**
 * The lock moment after a change: the first kickoff (or now, if a result is already in) — but a
 * lock that has already passed never moves later, so a corrected kickoff can't reopen picks.
 */
export function nextLockAt(
  current: number | null | undefined,
  games: { kickoff: number | null; winner: string | null }[],
  now: number,
): number | null {
  const computed = lockAtMillis(games, now);
  if (current != null && current <= now) return computed == null ? current : Math.min(current, computed);
  return computed;
}

/**
 * Both stage locks: Wild Card picks at the first Wild Card kickoff, the Divisional-on bracket at
 * the first Divisional kickoff (or now, once a result in that stage is in). Mirrors nextLocks in
 * src/app/playoffs/bracket.ts.
 */
export function nextLocks(
  current: { lockAt?: number | null; divLockAt?: number | null },
  games: Record<string, { kickoff: number | null; winner: string | null }>,
  now: number,
): { lockAt: number | null; divLockAt: number | null } {
  const of = (round: (id: string) => boolean) =>
    GAME_IDS.filter(round).map((id) => games[id] ?? { kickoff: null, winner: null });
  const isWildCard = (id: string) => id.includes('-WC-');
  return {
    lockAt: nextLockAt(current.lockAt, of(isWildCard), now),
    divLockAt: nextLockAt(current.divLockAt, of((id) => !isWildCard(id)), now),
  };
}

/** A key-order-independent fingerprint of what the sync writes, to skip no-op writes. */
function canonical(d: PlayoffDoc): string {
  const teams = Object.keys(d.teams ?? {})
    .sort()
    .map((k) => [k, d.teams[k]]);
  const games = GAME_IDS.map((id) => {
    const g = d.games?.[id];
    return [id, g?.kickoff ?? null, g?.winner ?? null, !!g?.manual, g?.espnId ?? null];
  });
  return JSON.stringify([teams, games, d.lockAt ?? null, d.divLockAt ?? null]);
}
