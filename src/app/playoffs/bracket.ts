/**
 * Bracket structure and scoring for the 14-team NFL playoffs.
 *
 * Teams are identified by conference and seed: "AFC-1" … "AFC-7", "NFC-1" … "NFC-7". The 1 seed in
 * each conference has a bye.
 *
 * The NFL RESEEDS after the Wild Card round, which is what makes this different from a fixed
 * bracket: the 1 seed hosts the lowest seed left in its conference, and the other two survivors
 * play each other. So who meets whom in the Divisional round depends on the Wild Card winners —
 * in your bracket, on your Wild Card picks; in reality, on the actual results.
 *
 * Because of that, scoring is by TEAM, not by bracket slot: a pick is "Bills win in the Divisional
 * round", and it scores if the Bills win their Divisional game, whoever that turns out to be
 * against.
 */

export type Conference = 'AFC' | 'NFC';
/** "AFC-1" … "NFC-7". */
export type TeamId = string;

export const CONFERENCES: Conference[] = ['AFC', 'NFC'];
export const SEEDS_PER_CONF = 7;

export const TEAM_IDS: TeamId[] = CONFERENCES.flatMap((c) =>
  Array.from({ length: SEEDS_PER_CONF }, (_, i) => `${c}-${i + 1}`),
);

export function teamId(conf: Conference, seed: number): TeamId {
  return `${conf}-${seed}`;
}

export function confOf(id: TeamId): Conference {
  return id.slice(0, 3) as Conference;
}

export function seedOf(id: TeamId): number {
  return Number(id.slice(4));
}

export const ROUNDS = [
  { round: 1, name: 'Wild Card', shortName: 'Wild Card', points: 1 },
  { round: 2, name: 'Divisional', shortName: 'Divisional', points: 2 },
  { round: 3, name: 'Conference Championships', shortName: 'Conf.', points: 4 },
  { round: 4, name: 'Super Bowl', shortName: 'Super Bowl', points: 8 },
] as const;

export function roundPoints(round: number): number {
  return ROUNDS.find((r) => r.round === round)?.points ?? 0;
}

export interface GameDef {
  id: string;
  round: number;
  /** Null for the Super Bowl. */
  conf: Conference | null;
  /** Shown in place of a team that isn't known yet. */
  placeholders: [string, string];
}

export const SUPER_BOWL_ID = 'SB';

/** Listed in an order where every game appears after the games that feed it. */
export const GAMES: GameDef[] = [
  ...CONFERENCES.flatMap((c): GameDef[] => [
    { id: `${c}-WC-1`, round: 1, conf: c, placeholders: ['', ''] },
    { id: `${c}-WC-2`, round: 1, conf: c, placeholders: ['', ''] },
    { id: `${c}-WC-3`, round: 1, conf: c, placeholders: ['', ''] },
  ]),
  ...CONFERENCES.flatMap((c): GameDef[] => [
    { id: `${c}-DIV-1`, round: 2, conf: c, placeholders: ['', 'Lowest seed left'] },
    { id: `${c}-DIV-2`, round: 2, conf: c, placeholders: ['Wild Card winner', 'Wild Card winner'] },
  ]),
  ...CONFERENCES.map(
    (c): GameDef => ({ id: `${c}-CONF`, round: 3, conf: c, placeholders: ['Divisional winner', 'Divisional winner'] }),
  ),
  { id: SUPER_BOWL_ID, round: 4, conf: null, placeholders: ['AFC champion', 'NFC champion'] },
];

export const GAME_IDS = GAMES.map((g) => g.id);
const GAME_BY_ID = new Map(GAMES.map((g) => [g.id, g]));

export function gameDef(id: string): GameDef | undefined {
  return GAME_BY_ID.get(id);
}

/** Wild Card pairings by seed: 2 v 7, 3 v 6, 4 v 5. */
const WILD_CARD_SEEDS: Record<string, [number, number]> = {
  'WC-1': [2, 7],
  'WC-2': [3, 6],
  'WC-3': [4, 5],
};

/** A map of gameId -> winning team. Used for both a player's picks and the actual results. */
export type Winners = Record<string, TeamId>;

/**
 * The two teams in a game, given who won (or was picked to win) the earlier games. The higher seed
 * (the home team) comes first; in the Super Bowl, the AFC champion comes first.
 */
export function participants(gameId: string, winners: Winners): [TeamId | null, TeamId | null] {
  const def = GAME_BY_ID.get(gameId);
  if (!def) return [null, null];
  const c = def.conf;

  if (def.round === 1 && c) {
    const [hi, lo] = WILD_CARD_SEEDS[gameId.slice(4)]!;
    return [teamId(c, hi), teamId(c, lo)];
  }

  if (def.round === 2 && c) {
    const wcWinners = [1, 2, 3].map((n) => winners[`${c}-WC-${n}`] ?? null);
    const known = wcWinners.filter((t): t is TeamId => t != null).sort((a, b) => seedOf(a) - seedOf(b));
    const top = teamId(c, 1);
    if (gameId.endsWith('DIV-1')) {
      // The 1 seed hosts the lowest seed left — only knowable once every Wild Card game is decided.
      return [top, known.length === 3 ? known[2]! : null];
    }
    // The other two survivors, higher seed at home.
    return known.length === 3 ? [known[0]!, known[1]!] : [null, null];
  }

  if (def.round === 3 && c) {
    return sortBySeed(winners[`${c}-DIV-1`] ?? null, winners[`${c}-DIV-2`] ?? null);
  }

  return [winners['AFC-CONF'] ?? null, winners['NFC-CONF'] ?? null];
}

/** Higher seed first, unknowns last. */
function sortBySeed(a: TeamId | null, b: TeamId | null): [TeamId | null, TeamId | null] {
  if (a == null) return [b, null];
  if (b == null) return [a, null];
  return seedOf(a) <= seedOf(b) ? [a, b] : [b, a];
}

/**
 * Drops any winner that is no longer one of its game's participants, cascading forward. Used when
 * a player changes an earlier pick, and on read so a stale or hand-edited document can't hold an
 * impossible bracket.
 */
export function prune(winners: Winners): Winners {
  const out: Winners = {};
  for (const g of GAMES) {
    const pick = winners[g.id];
    if (pick != null && participants(g.id, out).includes(pick)) out[g.id] = pick;
  }
  return out;
}

/** True when every key is a real game and every pick is a participant of its game. */
export function isConsistent(winners: Winners): boolean {
  const keys = Object.keys(winners);
  if (keys.some((k) => !GAME_BY_ID.has(k))) return false;
  return Object.keys(prune(winners)).length === keys.length;
}

/** One side of a game as a bracket shows it once results are in. */
export interface Slot {
  /** The team in this slot: the real one where it's known, otherwise the bracket's own pick. */
  team: TeamId | null;
  /** The team the bracket had here, when a different team really made it. */
  replaced: TeamId | null;
}

/** The game in the round before `round` that `team` won, per `winners`. */
function feederWon(round: number, team: TeamId, winners: Winners): string | null {
  return GAMES.find((g) => g.round === round - 1 && winners[g.id] === team)?.id ?? null;
}

/**
 * A game's two sides, showing the real teams as they become known. A team from the bracket that
 * didn't make it is kept as `replaced` on the slot the real team took over, matched by the game
 * that fed the slot (Divisional 2's winner replaces your Divisional 2 pick), so a pick that's
 * still alive keeps its slot.
 */
export function bracketSlots(gameId: string, picks: Winners, results: Winners): Slot[] {
  const def = GAME_BY_ID.get(gameId);
  if (!def) return [];
  const mine = participants(gameId, picks);
  const real = participants(gameId, results).filter((t): t is TeamId => t != null);
  const slots: Slot[] = mine.map((team) => ({ team, replaced: null }));
  for (const x of real.filter((t) => !mine.includes(t))) {
    // Slots whose bracket team isn't really in this game.
    const open = slots.filter((s) => s.replaced == null && !(s.team != null && real.includes(s.team)));
    const src = feederWon(def.round, x, results);
    const target =
      open.find((s) => s.team != null && src != null && feederWon(def.round, s.team, picks) === src) ??
      open.find((s) => s.team == null) ??
      (real.length === 2 ? open[0] : undefined);
    if (!target) continue;
    target.replaced = target.team;
    target.team = x;
  }
  return slots;
}

/** Teams that have lost an actual game. */
export function eliminatedTeams(results: Winners): Set<TeamId> {
  const out = new Set<TeamId>();
  for (const g of GAMES) {
    const winner = results[g.id];
    if (winner == null) continue;
    for (const t of participants(g.id, results)) if (t != null && t !== winner) out.add(t);
  }
  return out;
}

/** The teams picked (or that actually won) in each round. */
function winnersByRound(winners: Winners): Map<number, Set<TeamId>> {
  const out = new Map<number, Set<TeamId>>(ROUNDS.map((r) => [r.round, new Set()]));
  for (const g of GAMES) {
    const t = winners[g.id];
    if (t != null) out.get(g.round)!.add(t);
  }
  return out;
}

function pointsFor(picks: Winners, results: Winners): { points: number; correct: number } {
  const picked = winnersByRound(picks);
  const actual = winnersByRound(results);
  let points = 0;
  let correct = 0;
  for (const r of ROUNDS) {
    for (const t of picked.get(r.round)!) {
      if (actual.get(r.round)!.has(t)) {
        points += r.points;
        correct++;
      }
    }
  }
  return { points, correct };
}

export interface Score {
  points: number;
  /** The most this bracket can still finish with. */
  maxPoints: number;
  /** Teams correctly advanced (one per round won). */
  correct: number;
}

/**
 * points: round points for every picked team that won that round.
 *
 * maxPoints is exact: it plays out every way the undecided games can still go (at most 2^13) and
 * keeps the best. Counting picks one by one would overstate it after a Wild Card upset, when two
 * teams you have both winning the Divisional round end up playing each other.
 */
export function score(picks: Winners, results: Winners): Score {
  const { points, correct } = pointsFor(picks, results);
  return { points, correct, maxPoints: bestCase(picks, results) };
}

function bestCase(picks: Winners, results: Winners): number {
  const outcome: Winners = {};
  let best = 0;
  const walk = (i: number): void => {
    if (i === GAMES.length) {
      best = Math.max(best, pointsFor(picks, outcome).points);
      return;
    }
    const id = GAMES[i]!.id;
    const actual = results[id];
    // A recorded result that no longer fits (shouldn't happen) is treated as undecided.
    const options =
      actual != null && participants(id, outcome).includes(actual)
        ? [actual]
        : participants(id, outcome).filter((t): t is TeamId => t != null);
    for (const t of options) {
      outcome[id] = t;
      walk(i + 1);
    }
    delete outcome[id];
  };
  walk(0);
  return best;
}

export const MAX_TOTAL_POINTS = GAMES.reduce((sum, g) => sum + roundPoints(g.round), 0);

/**
 * When picks lock, in epoch ms: the earliest kickoff — or `nowMs` if a result is already in and
 * that would be sooner. Null when nothing is scheduled.
 */
export function lockAtMillis(games: { kickoff: number | null; winner: TeamId | null }[], nowMs: number): number | null {
  const kickoffs = games.map((g) => g.kickoff).filter((k): k is number => k != null);
  let lockAt = kickoffs.length ? Math.min(...kickoffs) : null;
  if (games.some((g) => g.winner != null) && (lockAt == null || lockAt > nowMs)) lockAt = nowMs;
  return lockAt;
}

/**
 * The lock moment after a change: the first kickoff (or now, if a result is already in) — but a
 * lock that has already passed never moves later, so a corrected kickoff can't reopen picks.
 * Mirrored in functions/src/playoffs.ts.
 */
export function nextLockAt(
  current: number | null | undefined,
  games: { kickoff: number | null; winner: TeamId | null }[],
  nowMs: number,
): number | null {
  const computed = lockAtMillis(games, nowMs);
  if (current != null && current <= nowMs) return computed == null ? current : Math.min(current, computed);
  return computed;
}
