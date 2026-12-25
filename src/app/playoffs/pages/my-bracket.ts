import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { Unsubscribe } from 'firebase/firestore';
import { GAMES, prune, score, type TeamId, type Winners } from '../bracket';
import { PlayoffBracketView } from '../bracket-view';
import { fieldIsSet, formatCountdown, formatKickoff, resultsOf } from '../playoff.model';
import { PlayoffService } from '../playoff.service';

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

function message(e: unknown): string {
  return e instanceof Error ? e.message : 'Something went wrong. Please try again.';
}

/** Your playoff bracket. Picks save as you click, until the first Wild Card kickoff. */
@Component({
  selector: 'app-my-bracket',
  imports: [PlayoffBracketView],
  template: `
    <div class="container wide">
      @if (svc.error() || loadError()) {
        <div class="alert alert-error">{{ svc.error() || loadError() }}</div>
      } @else if (svc.loading() || (svc.playoff() && !picksLoaded())) {
        <p class="muted">Loading…</p>
      } @else if (svc.playoff(); as p) {
        <div class="page-head">
          <div>
            <h1>My Bracket</h1>
            <p class="muted small">
              @if (svc.isLocked()) {
                Picks are locked.
              } @else if (p.lockAt) {
                Picks lock at the first Wild Card kickoff: <strong>{{ formatKickoff(p.lockAt) }}</strong>
              } @else {
                Picks lock at the first Wild Card kickoff.
              }
            </p>
          </div>
          <div class="head-stats">
            @if (svc.isLocked()) {
              <div class="stat"><span>{{ myScore().points }}</span>Points</div>
              <div class="stat"><span>{{ myScore().maxPoints }}</span>Max possible</div>
            } @else {
              <div class="stat"><span>{{ pickCount() }}/{{ totalGames }}</span>Picks made</div>
              @if (countdown(); as c) {
                <div class="stat"><span class="mono">{{ c }}</span>Until lock</div>
              }
            }
          </div>
        </div>

        @if (!fieldSet()) {
          <div class="alert alert-info">
            The playoff field isn't set yet. Check back once the regular season wraps up and the
            seeds are in.
          </div>
        } @else if (!svc.isLocked()) {
          <div class="hint-row">
            <p class="muted small hint">
              Tap a team to advance it. The NFL reseeds after the Wild Card round: the 1 seed hosts
              the lowest seed left, so your Divisional matchups follow your Wild Card picks.
              Changing an early pick clears any later pick that depended on it.
            </p>
            <span class="save-state" [class]="saveState()" aria-live="polite">
              @switch (saveState()) {
                @case ('saving') { Saving… }
                @case ('saved') { ✓ Saved }
                @case ('error') { {{ saveError() }} }
              }
            </span>
          </div>
        }

        <app-playoff-bracket-view
          [playoff]="p"
          [picks]="picks()"
          [editable]="canPick()"
          (pick)="pick($event.gameId, $event.team)"
        />
      } @else {
        <div class="card empty">
          <h2>No playoff bracket yet</h2>
          <p>The commissioner hasn't opened this season's playoff bracket. Check back in January.</p>
        </div>
      }
    </div>
  `,
  styleUrl: './playoff-pages.css',
})
export class MyBracketComponent {
  protected readonly svc = inject(PlayoffService);

  protected readonly picks = signal<Winners>({});
  /** False until your saved picks have arrived. */
  protected readonly picksLoaded = signal(false);
  /**
   * False until the SERVER (not just this device's cache) has confirmed your picks. Picking waits
   * for it — a tap on a stale or empty cached copy would auto-save over your real bracket.
   */
  private readonly picksConfirmed = signal(false);
  protected readonly loadError = signal('');
  protected readonly saveState = signal<SaveState>('idle');
  protected readonly saveError = signal('');

  protected readonly formatKickoff = formatKickoff;
  protected readonly totalGames = GAMES.length;

  protected readonly fieldSet = computed(() => fieldIsSet(this.svc.playoff()));
  protected readonly canPick = computed(
    () => this.picksConfirmed() && this.fieldSet() && !this.svc.isLocked(),
  );
  protected readonly pickCount = computed(() => Object.keys(this.picks()).length);
  protected readonly countdown = computed(() => formatCountdown(this.svc.lockAt(), this.svc.now()));
  protected readonly myScore = computed(() => score(this.picks(), resultsOf(this.svc.playoff())));

  /** Auto-save: one request in flight; if picks change mid-save, send again afterwards. */
  private inFlight = false;
  private dirty = false;

  constructor() {
    const destroyRef = inject(DestroyRef);
    let unsub: Unsubscribe | null = null;
    let watching: string | null = null;

    // (Re)subscribe whenever the season's playoff document appears or changes season.
    effect(() => {
      const id = this.svc.playoff() ? this.svc.playoffId() : null;
      if (id === watching) return;
      unsub?.();
      unsub = null;
      watching = id;
      if (!id) return;
      untracked(() => {
        unsub = this.svc.watchMyBracket(
          (picks, { pending, fromServer, exists }) => {
            // While this tab is saving, its own picks are newest; ignore server copies mid-save.
            if (pending || this.inFlight || this.dirty) return;
            // A cache miss isn't "no bracket" — wait for the server rather than flash an empty one.
            if (!fromServer && !exists) return;
            this.picks.set(picks);
            this.picksLoaded.set(true);
            if (fromServer) this.picksConfirmed.set(true);
          },
          (e) => this.loadError.set(message(e)),
        );
      });
    });
    destroyRef.onDestroy(() => unsub?.());

    const warn = (e: BeforeUnloadEvent) => {
      if (this.saveState() === 'saving') e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    destroyRef.onDestroy(() => window.removeEventListener('beforeunload', warn));
  }

  pick(gameId: string, team: TeamId): void {
    if (!this.canPick()) return;
    const current = this.picks();
    const next = { ...current };
    // Tapping your current pick again un-picks it.
    if (current[gameId] === team) delete next[gameId];
    else next[gameId] = team;
    this.picks.set(prune(next));
    void this.save();
  }

  private async save(): Promise<void> {
    if (this.inFlight) {
      this.dirty = true;
      return;
    }
    this.inFlight = true;
    this.saveState.set('saving');
    try {
      do {
        this.dirty = false;
        await this.svc.saveMyBracket(this.picks());
      } while (this.dirty);
      this.saveState.set('saved');
    } catch (e) {
      this.saveError.set(message(e).includes('permission') ? 'Picks are locked.' : message(e));
      this.saveState.set('error');
      this.dirty = false;
      this.inFlight = false;
      // Re-sync with what was actually saved (e.g. picks just locked).
      try {
        this.picks.set(await this.svc.getMyBracket());
      } catch {
        /* the live listener will catch up */
      }
    } finally {
      this.inFlight = false;
    }
  }
}
