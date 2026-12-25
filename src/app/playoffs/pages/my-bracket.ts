import { Component, DestroyRef, computed, effect, inject, signal, untracked, type WritableSignal } from '@angular/core';
import { Unsubscribe } from 'firebase/firestore';
import {
  BRACKET_IDS,
  WILD_CARD_IDS,
  laterBracket,
  prune,
  score,
  stageOf,
  type Stage,
  type TeamId,
  type Winners,
} from '../bracket';
import { PlayoffBracketView } from '../bracket-view';
import { fieldIsSet, formatCountdown, formatKickoff, resultsOf } from '../playoff.model';
import { PlayoffService } from '../playoff.service';

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

const STAGES: Stage[] = ['wildCard', 'bracket'];
const STAGE_SIZE: Record<Stage, number> = { wildCard: WILD_CARD_IDS.length, bracket: BRACKET_IDS.length };

function message(e: unknown): string {
  return e instanceof Error ? e.message : 'Something went wrong. Please try again.';
}

function perStage<T>(make: () => T): Record<Stage, T> {
  return { wildCard: make(), bracket: make() };
}

/**
 * Your playoff picks, in two stages: the Wild Card games until the first Wild Card kickoff, then
 * — once every Wild Card game is final — a fresh bracket from the real Divisional matchups to the
 * Super Bowl, until the first Divisional kickoff. Picks save as you click.
 */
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
              @switch (phase()) {
                @case ('wildCard') {
                  <strong>Stage 1: the Wild Card round.</strong>
                  @if (p.lockAt) {
                    Locks at the first kickoff: <strong>{{ formatKickoff(p.lockAt) }}</strong>.
                  } @else {
                    Locks at the first Wild Card kickoff.
                  }
                }
                @case ('waiting') {
                  Wild Card picks are locked. <strong>Stage 2</strong>, Divisional through Super Bowl,
                  opens here once every Wild Card game is final.
                }
                @case ('bracket') {
                  <strong>Stage 2: Divisional through Super Bowl</strong>, on the real matchups.
                  @if (svc.divLockAt(); as d) {
                    Locks at the first Divisional kickoff: <strong>{{ formatKickoff(d) }}</strong>.
                  } @else {
                    Locks at the first Divisional kickoff.
                  }
                }
                @case ('done') {
                  All picks are locked.
                }
              }
            </p>
          </div>
          <div class="head-stats">
            @if (openStage(); as stage) {
              <div class="stat"><span>{{ stageCount(stage) }}/{{ stageSize[stage] }}</span>Picks made</div>
              @if (countdown(); as c) {
                <div class="stat"><span class="mono">{{ c }}</span>Until lock</div>
              }
            }
            @if (svc.isLocked()) {
              <div class="stat"><span>{{ myScore().points }}</span>Points</div>
              <div class="stat"><span>{{ myScore().maxPoints }}</span>Max possible</div>
            }
          </div>
        </div>

        @if (!fieldSet()) {
          <div class="alert alert-info">
            The playoff field isn't set yet. Check back once the regular season wraps up and the
            seeds are in.
          </div>
        } @else if (openStage(); as stage) {
          <div class="hint-row">
            <p class="muted small hint">
              @if (stage === 'wildCard') {
                Tap a team to pick it — 1 point for each Wild Card game you get right. Once the Wild
                Card round is over, you'll pick the rest of the bracket fresh, on the real
                Divisional matchups.
              } @else {
                Tap a team to advance it. This is one shot, from the Divisional round to the Super
                Bowl. Changing an early pick clears any later pick that depended on it.
              }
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
          [picks]="allPicks()"
          [editableStage]="canPick() ? openStage() : null"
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

  private readonly picks: Record<Stage, WritableSignal<Winners>> = perStage(() => signal<Winners>({}));
  private readonly loaded: Record<Stage, WritableSignal<boolean>> = perStage(() => signal(false));
  /**
   * Per stage, false until the SERVER (not just this device's cache) has confirmed your picks.
   * Picking waits for it — a tap on a stale or empty cached copy would auto-save over your real picks.
   */
  private readonly confirmed: Record<Stage, WritableSignal<boolean>> = perStage(() => signal(false));

  protected readonly allPicks = computed(() => ({ ...this.picks.wildCard(), ...this.picks.bracket() }));
  protected readonly picksLoaded = computed(() => this.loaded.wildCard() && this.loaded.bracket());
  protected readonly loadError = signal('');
  protected readonly saveState = signal<SaveState>('idle');
  protected readonly saveError = signal('');

  protected readonly formatKickoff = formatKickoff;
  protected readonly stageSize = STAGE_SIZE;

  protected readonly fieldSet = computed(() => fieldIsSet(this.svc.playoff()));
  protected readonly openStage = this.svc.openStage;
  protected readonly phase = computed(() => {
    const stage = this.openStage();
    if (stage) return stage;
    return this.svc.isBracketLocked() ? 'done' : 'waiting';
  });
  protected readonly canPick = computed(() => {
    const stage = this.openStage();
    return stage != null && this.confirmed[stage]() && this.fieldSet();
  });
  protected readonly countdown = computed(() => {
    const stage = this.openStage();
    const lockAt = stage === 'wildCard' ? this.svc.lockAt() : stage === 'bracket' ? this.svc.divLockAt() : null;
    return formatCountdown(lockAt, this.svc.now());
  });
  protected readonly myScore = computed(() =>
    score(this.allPicks(), resultsOf(this.svc.playoff()), {
      wildCard: this.openStage() === 'wildCard',
      bracket: !this.svc.isBracketLocked(),
    }),
  );

  protected stageCount(stage: Stage): number {
    if (stage === 'wildCard') return Object.keys(this.picks.wildCard()).length;
    const later = laterBracket(this.picks.bracket(), resultsOf(this.svc.playoff()));
    return BRACKET_IDS.filter((id) => later[id] != null).length;
  }

  /** Auto-save: one request in flight per stage; if picks change mid-save, send again afterwards. */
  private readonly inFlight: Record<Stage, boolean> = perStage(() => false);
  private readonly dirty: Record<Stage, boolean> = perStage(() => false);

  constructor() {
    const destroyRef = inject(DestroyRef);
    let unsubs: Unsubscribe[] = [];
    let watching: string | null = null;

    // (Re)subscribe whenever the season's playoff document appears or changes season.
    effect(() => {
      const id = this.svc.playoff() ? this.svc.playoffId() : null;
      if (id === watching) return;
      unsubs.forEach((u) => u());
      unsubs = [];
      watching = id;
      if (!id) return;
      untracked(() => {
        unsubs = STAGES.map((stage) =>
          this.svc.watchMyPicks(
            stage,
            (picks, { pending, fromServer, exists }) => {
              // While this tab is saving, its own picks are newest; ignore server copies mid-save.
              if (pending || this.inFlight[stage] || this.dirty[stage]) return;
              // A cache miss isn't "no picks" — wait for the server rather than flash empty ones.
              if (!fromServer && !exists) return;
              this.picks[stage].set(picks);
              this.loaded[stage].set(true);
              if (fromServer) this.confirmed[stage].set(true);
            },
            (e) => this.loadError.set(message(e)),
          ),
        );
      });
    });
    destroyRef.onDestroy(() => unsubs.forEach((u) => u()));

    const warn = (e: BeforeUnloadEvent) => {
      if (this.saveState() === 'saving') e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    destroyRef.onDestroy(() => window.removeEventListener('beforeunload', warn));
  }

  pick(gameId: string, team: TeamId): void {
    const stage = stageOf(gameId);
    if (!this.canPick() || stage !== this.openStage()) return;
    const current = this.picks[stage]();
    const next = { ...current };
    // Tapping your current pick again un-picks it.
    if (current[gameId] === team) delete next[gameId];
    else next[gameId] = team;
    this.picks[stage].set(this.fit(stage, next));
    void this.save(stage);
  }

  /** Drops picks that no longer fit after a change: Wild Card picks alone, stage 2 on the real results. */
  private fit(stage: Stage, picks: Winners): Winners {
    if (stage === 'wildCard') return prune(picks);
    const later = laterBracket(picks, resultsOf(this.svc.playoff()));
    return Object.fromEntries(BRACKET_IDS.filter((id) => later[id] != null).map((id) => [id, later[id]!]));
  }

  private async save(stage: Stage): Promise<void> {
    if (this.inFlight[stage]) {
      this.dirty[stage] = true;
      return;
    }
    this.inFlight[stage] = true;
    this.saveState.set('saving');
    try {
      do {
        this.dirty[stage] = false;
        await this.svc.saveMyPicks(stage, this.picks[stage]());
      } while (this.dirty[stage]);
      this.saveState.set('saved');
    } catch (e) {
      this.saveError.set(message(e).includes('permission') ? 'Picks are locked.' : message(e));
      this.saveState.set('error');
      this.dirty[stage] = false;
      this.inFlight[stage] = false;
      // Re-sync with what was actually saved (e.g. picks just locked).
      try {
        this.picks[stage].set(await this.svc.getMyPicks(stage));
      } catch {
        /* the live listener will catch up */
      }
    } finally {
      this.inFlight[stage] = false;
    }
  }
}
