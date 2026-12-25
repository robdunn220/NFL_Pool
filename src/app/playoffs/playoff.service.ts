import { Injectable, computed, effect, inject, signal } from '@angular/core';
import {
  Unsubscribe,
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  writeBatch,
  type DocumentData,
} from 'firebase/firestore';
import { getDb } from '../core/firebase';
import { environment } from '../../environments/environment';
import { AuthService } from '../services/auth.service';
import { PoolService } from '../services/pool.service';
import { GAMES, TEAM_IDS, isConsistent, nextLockAt, participants, prune, type TeamId, type Winners } from './bracket';
import { isPlayoffLocked, type PlayoffBracket, type PlayoffDoc, type StoredPlayoffGame } from './playoff.model';

/** Saved picks are pruned on read, so a stale or hand-edited document can't produce impossible picks. */
function picksOf(data: DocumentData | undefined): Winners {
  const raw = (data?.['picks'] ?? {}) as Record<string, unknown>;
  const clean: Winners = {};
  for (const g of GAMES) if (typeof raw[g.id] === 'string') clean[g.id] = raw[g.id] as string;
  return prune(clean);
}

function toBracket(id: string, data: DocumentData | undefined): PlayoffBracket {
  return { uid: id, displayName: String(data?.['displayName'] ?? 'Unknown'), picks: picksOf(data) };
}

/**
 * The playoff bracket pool.
 *
 * Firestore layout (separate from the Sunday pool's weeks/ collection):
 *   playoffs/{season}                  PlayoffDoc — teams, kickoffs, results, lockAt. Admin-written.
 *   playoffs/{season}/brackets/{uid}   one bracket per player, writable until lockAt.
 *
 * The season comes from config/app.season, the same number the Sunday pool runs on.
 */
@Injectable({ providedIn: 'root' })
export class PlayoffService {
  private readonly db = getDb();
  private readonly auth = inject(AuthService);
  private readonly pool = inject(PoolService);

  readonly season = computed(() => this.pool.config()?.season ?? null);
  readonly playoffId = computed(() => {
    const s = this.season();
    return s == null ? null : String(s);
  });

  /** The live playoff document; null when it hasn't been created yet. */
  readonly playoff = signal<PlayoffDoc | null>(null);
  /** True until the playoff document has been read once. */
  readonly loading = signal(true);
  readonly error = signal('');

  /** A ticking clock, so the page locks itself at kickoff. */
  readonly now = signal(Date.now());
  readonly lockAt = computed(() => this.playoff()?.lockAt ?? null);
  readonly isLocked = computed(() => isPlayoffLocked(this.playoff(), this.now()));

  private unsub: Unsubscribe | null = null;

  constructor() {
    setInterval(() => this.now.set(Date.now()), 1000);

    // Follow the season, and only listen while signed in (the rules require it).
    effect(() => {
      const id = this.playoffId();
      const signedIn = this.auth.isLoggedIn();
      this.unsub?.();
      this.unsub = null;
      if (!id || !signedIn) {
        this.playoff.set(null);
        this.loading.set(!this.pool.config() && signedIn);
        return;
      }
      this.loading.set(true);
      this.unsub = onSnapshot(
        doc(this.db, 'playoffs', id),
        (snap) => {
          this.playoff.set(snap.exists() ? (snap.data() as PlayoffDoc) : null);
          this.error.set('');
          this.loading.set(false);
        },
        (e) => {
          console.error('Playoff bracket failed to load', e);
          this.error.set("Couldn't load the playoff bracket. Try refreshing the page.");
          this.loading.set(false);
        },
      );
    });
  }

  private id(): string {
    const id = this.playoffId();
    if (!id) throw new Error('The pool has no season set yet.');
    return id;
  }

  private uid(): string {
    const uid = this.auth.user()?.uid;
    if (!uid) throw new Error('Please sign in.');
    return uid;
  }

  // --- Brackets ---

  /**
   * Your saved bracket, live. `fromServer` is false while the answer comes from this device's
   * cache; `pending` is true for the echo of a save from this tab that the server hasn't confirmed.
   */
  watchMyBracket(
    next: (picks: Winners, meta: { pending: boolean; fromServer: boolean; exists: boolean }) => void,
    error: (e: unknown) => void,
  ): Unsubscribe {
    return onSnapshot(
      doc(this.db, 'playoffs', this.id(), 'brackets', this.uid()),
      { includeMetadataChanges: true },
      (snap) =>
        next(picksOf(snap.data()), {
          pending: snap.metadata.hasPendingWrites,
          fromServer: !snap.metadata.fromCache,
          exists: snap.exists(),
        }),
      error,
    );
  }

  async getMyBracket(): Promise<Winners> {
    const snap = await getDoc(doc(this.db, 'playoffs', this.id(), 'brackets', this.uid()));
    return picksOf(snap.data());
  }

  /** Everyone's brackets, live. Readable by admins any time, and by everyone once picks lock. */
  watchAllBrackets(next: (brackets: PlayoffBracket[]) => void, error: (e: unknown) => void): Unsubscribe {
    return onSnapshot(
      collection(this.db, 'playoffs', this.id(), 'brackets'),
      (snap) => next(snap.docs.map((d) => toBracket(d.id, d.data()))),
      error,
    );
  }

  async saveMyBracket(picks: Winners): Promise<void> {
    if (!isConsistent(picks)) throw new Error('Each pick must be a team you advanced to that game.');
    const user = this.auth.user();
    if (!user) throw new Error('Please sign in.');
    await setDoc(doc(this.db, 'playoffs', this.id(), 'brackets', user.uid), {
      uid: user.uid,
      displayName: (this.auth.displayName() || 'Player').slice(0, 40),
      picks,
      updatedAt: serverTimestamp(),
    });
  }

  // --- Admin writes (rejected by the security rules for everyone else) ---

  /**
   * Runs the ESPN sync now (functions/src/playoffs.ts). A dry run reports what would change
   * without writing; `forceSeeds` loads ESPN's current seeds even before they're final.
   */
  async syncNow(opts: { dryRun?: boolean; forceSeeds?: boolean }): Promise<{ changed: boolean; report: string[] }> {
    const user = this.auth.user();
    if (!user) throw new Error('Please sign in.');
    const res = await fetch(`${environment.functionsBaseUrl}/syncPlayoffsNow`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` },
      body: JSON.stringify(opts),
    });
    const body = (await res.json().catch(() => null)) as
      | { ok?: boolean; changed?: boolean; report?: string[]; error?: string }
      | null;
    if (!res.ok || !body?.ok) {
      throw new Error(body?.error ?? `The sync failed (HTTP ${res.status}). Is the function deployed?`);
    }
    return { changed: !!body.changed, report: body.report ?? [] };
  }

  /** Creates this season's playoff document, empty. */
  async createPlayoff(): Promise<void> {
    const season = this.season();
    if (season == null) throw new Error('Set the season in the Sunday pool config first.');
    await setDoc(doc(this.db, 'playoffs', this.id()), {
      season,
      teams: {},
      games: Object.fromEntries(GAMES.map((g) => [g.id, { kickoff: null, winner: null }])),
      lockAt: null,
      updatedAt: serverTimestamp(),
    });
  }

  /**
   * Read-modify-write of the playoff document in a transaction; lockAt is recomputed every time
   * (the first kickoff, or now if a result goes in before that).
   */
  private update(mutate: (data: PlayoffDoc) => void): Promise<void> {
    const ref = doc(this.db, 'playoffs', this.id());
    return runTransaction(this.db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error("This season's playoff bracket hasn't been created yet.");
      const current = snap.data() as PlayoffDoc;
      const data: PlayoffDoc = {
        ...current,
        teams: { ...(current.teams ?? {}) },
        games: Object.fromEntries(
          GAMES.map((g): [string, StoredPlayoffGame] => {
            const s = current.games?.[g.id];
            return [
              g.id,
              { kickoff: s?.kickoff ?? null, winner: s?.winner ?? null, manual: !!s?.manual, espnId: s?.espnId ?? null },
            ];
          }),
        ),
        lockAt: current.lockAt ?? null,
      };
      mutate(data);
      data.lockAt = nextLockAt(current.lockAt, Object.values(data.games), Date.now());
      tx.set(ref, { ...data, updatedAt: serverTimestamp() });
    });
  }

  saveTeams(teams: Record<TeamId, string>): Promise<void> {
    for (const name of Object.values(teams)) {
      if (name.trim().length > 60) return Promise.reject(new Error('Team names can be up to 60 characters.'));
    }
    return this.update((data) => {
      for (const id of TEAM_IDS) {
        const name = teams[id]?.trim() ?? '';
        if (name) data.teams[id] = name;
        else delete data.teams[id];
      }
    });
  }

  updateGame(
    id: string,
    patch: { kickoff?: number | null; winner?: TeamId | null; manual?: boolean },
  ): Promise<void> {
    if (!GAMES.some((g) => g.id === id)) return Promise.reject(new Error('No such game.'));
    return this.update((data) => {
      const g = data.games[id]!;
      if (patch.kickoff !== undefined) g.kickoff = patch.kickoff;
      if (patch.manual !== undefined) g.manual = patch.manual;
      if (patch.winner !== undefined) {
        const results: Winners = {};
        for (const [gid, s] of Object.entries(data.games)) if (s.winner) results[gid] = s.winner;
        if (patch.winner != null && !participants(id, results).includes(patch.winner)) {
          throw new Error('The winner must be one of the two teams playing in that game.');
        }
        if (patch.winner == null) delete results[id];
        else results[id] = patch.winner;
        // An earlier result changing can reshuffle the reseeded matchups; drop any that no longer fit.
        const pruned = prune(results);
        for (const gid of Object.keys(data.games)) data.games[gid]!.winner = pruned[gid] ?? null;
      }
    });
  }

  /**
   * Wipes test data before the real playoffs: every kickoff and result, the Manual flags, and the
   * lock, which reopens picks. A normal save never moves a passed lock later, so only this can
   * unlock. Optionally clears the seeds and deletes every bracket too.
   */
  async resetPlayoff(opts: { clearSeeds: boolean; deleteBrackets: boolean }): Promise<number> {
    const id = this.id();
    let deleted = 0;
    if (opts.deleteBrackets) {
      const snap = await getDocs(collection(this.db, 'playoffs', id, 'brackets'));
      for (let i = 0; i < snap.docs.length; i += 400) {
        const batch = writeBatch(this.db);
        for (const d of snap.docs.slice(i, i + 400)) batch.delete(d.ref);
        await batch.commit();
      }
      deleted = snap.size;
    }
    const ref = doc(this.db, 'playoffs', id);
    await runTransaction(this.db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error("This season's playoff bracket hasn't been created yet.");
      const current = snap.data() as PlayoffDoc;
      tx.set(ref, {
        ...current,
        teams: opts.clearSeeds ? {} : (current.teams ?? {}),
        games: Object.fromEntries(
          GAMES.map((g) => [g.id, { kickoff: null, winner: null, manual: false, espnId: null }]),
        ),
        lockAt: null,
        updatedAt: serverTimestamp(),
      });
    });
    return deleted;
  }
}
