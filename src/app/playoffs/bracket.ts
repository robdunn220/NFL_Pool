/**
 * Bracket structure and scoring for the 14-team NFL playoffs.
 *
 * Teams are identified by conference and seed: "AFC-1" … "AFC-7", "NFC-1" … "NFC-7". The 1 seed in
 * each conference has a bye.
 *
 * The NFL RESEEDS after the Wild Card round: the 1 seed hosts the lowest seed left in its
 * conference, and the other two survivors play each other. So the pool is picked in two stages:
 *
 *  1. Wild Card — the six Wild Card games, locked at the first Wild Card kickoff.
 *  2. The bracket — Divisional through Super Bowl, a fresh start on the REAL Divisional matchups.
 *     It opens once every Wild Card game is final and locks at the first Divisional kickoff.
 *
 * A player's picks are one Winners map holding both stages; the stage-2 picks always sit on top of
 * the actual Wild Card results (see laterBracket), never on that player's Wild Card picks. From
 * the Divisional round on the bracket is fixed, so every pick scores by game.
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
/** Stage 1: the six Wild Card games. */
export const WILD_CARD_IDS = GAMES.filter((g) => g.round === 1).map((g) => g.id);
/** Stage 2: Divisional through Super Bowl. */
export const BRACKET_IDS = GAMES.filter((g) => g.round > 1).map((g) => g.id);

export type Stage = 'wildCard' | 'bracket';

export function stageOf(gameId: string): Stage {
  return GAME_BY_ID.get(gameId)?.round === 1 ? 'wildCard' : 'bracket';
}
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

/** True once every Wild Card game has a result — the moment stage 2 can be picked. */
export function wildCardDone(results: Winners): boolean {
  return WILD_CARD_IDS.every((id) => results[id] != null);
}

/**
 * A player's stage-2 bracket as it plays out: the actual Wild Card results, then their picks from
 * the Divisional round on. Pruned, so a pick that no longer fits is dropped. Holds the real Wild
 * Card winners under the Wild Card keys — use the player's own picks for those games.
 */
export function laterBracket(picks: Winners, results: Winners): Winners {
  const out: Winners = {};
  for (const id of WILD_CARD_IDS) if (results[id] != null) out[id] = results[id]!;
  for (const id of BRACKET_IDS) if (picks[id] != null) out[id] = picks[id]!;
  return prune(out);
}

/** A player's pick for one game: the Wild Card pick as made, a later pick on the real matchups. */
export function pickFor(gameId: string, picks: Winners, results: Winners): TeamId | null {
  if (stageOf(gameId) === 'wildCard') return picks[gameId] ?? null;
  return laterBracket(picks, results)[gameId] ?? null;
}

/** Every pick a player has in play: Wild Card picks as made, stage 2 on the real matchups. */
export function playedPicks(picks: Winners, results: Winners): Winners {
  const later = laterBracket(picks, results);
  const out: Winners = {};
  for (const id of WILD_CARD_IDS) if (picks[id] != null) out[id] = picks[id]!;
  for (const id of BRACKET_IDS) if (later[id] != null) out[id] = later[id]!;
  return out;
}

export interface Score {
  points: number;
  /** The most this player can still finish with. */
  maxPoints: number;
  /** Correct picks. */
  correct: number;
}

/**
 * points: round points for every pick that matches the result.
 *
 * maxPoints adds every undecided game whose picked team is still alive — exact, since each stage
 * is a fixed bracket — plus games not picked yet whose stage is still open.
 */
export function score(
  picks: Winners,
  results: Winners,
  open: { wildCard: boolean; bracket: boolean } = { wildCard: false, bracket: false },
): Score {
  const later = laterBracket(picks, results);
  const eliminated = eliminatedTeams(results);
  let points = 0;
  let possible = 0;
  let correct = 0;
  for (const g of GAMES) {
    const pts = roundPoints(g.round);
    const pick = g.round === 1 ? (picks[g.id] ?? null) : (later[g.id] ?? null);
    const actual = results[g.id] ?? null;
    if (pick != null) {
      if (actual != null) {
        if (actual === pick) {
          points += pts;
          correct++;
        }
      } else if (!eliminated.has(pick)) {
        possible += pts;
      }
    } else if (actual == null && (g.round === 1 ? open.wildCard : open.bracket)) {
      possible += pts;
    }
  }
  return { points, maxPoints: points + possible, correct };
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

/**
 * Both stage locks after a change: Wild Card picks lock at the first Wild Card kickoff, the
 * bracket at the first Divisional kickoff (or now, once a result in that stage is in). Mirrored in
 * functions/src/playoffs.ts.
 */
export function nextLocks(
  current: { lockAt?: number | null; divLockAt?: number | null },
  games: Record<string, { kickoff: number | null; winner: TeamId | null }>,
  nowMs: number,
): { lockAt: number | null; divLockAt: number | null } {
  const pick = (ids: string[]) => ids.map((id) => games[id] ?? { kickoff: null, winner: null });
  return {
    lockAt: nextLockAt(current.lockAt, pick(WILD_CARD_IDS), nowMs),
    divLockAt: nextLockAt(current.divLockAt, pick(BRACKET_IDS), nowMs),
  };
}
