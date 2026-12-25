import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { Unsubscribe } from 'firebase/firestore';
import { AuthService } from '../services/auth.service';
import { EspnService, type EspnGame } from '../services/espn.service';
import { ROUNDS, playedPicks, type Winners } from './bracket';
import { resultsOf } from './playoff.model';
import { PlayoffService } from './playoff.service';
import { ESPN_WEEK, currentRound, scoreRows, type ScoreRow, type ScoreTeam } from './scoreboard';

/**
 * Live scoreboard strip for the playoff section, the counterpart of the Sunday pool's banner.
 * Shows the current round's games from ESPN, with seeds, and marks the teams you have winning
 * this round: blue while in play, then green or red once final.
 *
 * Renders nothing until the field is set and ESPN has the round's matchups.
 */
@Component({
  selector: 'app-playoff-scoreboard',
  template: `
    @if (rows().length) {
      <div class="sb" role="region" aria-label="Playoff scoreboard">
        <span class="sb-label">🏆 {{ roundName() }}</span>
        <div class="sb-track">
          @for (row of rows(); track row.id) {
            <div class="sb-game" [class.live]="row.state === 'in'" [class.mine]="row.mine">
              @for (t of [row.away, row.home]; track $index) {
                <div class="sb-team" [class.won]="row.completed && t.winner" [class.lost]="row.completed && !t.winner">
                  @if (t.logoUrl) {
                    <img class="sb-logo" [src]="t.logoUrl" alt="" />
                  }
                  <span class="sb-seed">{{ t.seed ?? '' }}</span>
                  <span class="sb-ab" [class]="pickClass(t)">{{ t.abbrev }}</span>
                  <span class="sb-sc">{{ row.state === 'pre' ? '' : t.score }}</span>
                </div>
              }
              <span class="sb-status" [class.live]="row.state === 'in'">{{ row.statusDetail }}</span>
            </div>
          }
        </div>
      </div>
    }
  `,
  styles: `
    .sb {
      display: flex;
      align-items: stretch;
      background: #15171c;
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      color: #e9e6dc;
      min-height: 72px;
      max-width: 100%;
      overflow: hidden;
    }
    .sb-label {
      display: flex;
      align-items: center;
      padding: 0 0.9rem;
      font-weight: 800;
      font-size: 0.8rem;
      letter-spacing: 0.03em;
      text-transform: uppercase;
      color: var(--gold);
      background: rgba(0, 0, 0, 0.25);
      white-space: nowrap;
      flex: none;
    }
    .sb-track {
      display: flex;
      align-items: stretch;
      overflow-x: auto;
      flex: 1;
      min-width: 0;
      scrollbar-width: thin;
      scrollbar-color: rgba(255, 255, 255, 0.35) transparent;
      overscroll-behavior-x: contain;
    }
    .sb-game {
      display: flex;
      flex-direction: column;
      justify-content: center;
      gap: 0.15rem;
      padding: 0.65rem 0.95rem;
      border-right: 1px solid rgba(255, 255, 255, 0.07);
      min-width: 140px;
      flex: none;
    }
    .sb-game.live {
      background: rgba(200, 16, 46, 0.14);
    }
    .sb-game.mine {
      box-shadow: inset 3px 0 0 var(--gold);
    }
    .sb-team {
      display: grid;
      grid-template-columns: 18px 0.9rem 2.6rem 1.6rem;
      align-items: center;
      gap: 0.4rem;
      font-size: 0.85rem;
      color: #cfcabb;
    }
    .sb-team.won {
      color: #fff;
      font-weight: 700;
    }
    .sb-team.lost {
      opacity: 0.6;
    }
    .sb-logo {
      width: 18px;
      height: 18px;
      object-fit: contain;
    }
    .sb-seed {
      font-size: 0.7rem;
      color: #8f8a7c;
      text-align: right;
      font-variant-numeric: tabular-nums;
    }
    .sb-ab {
      white-space: nowrap;
    }
    .sb-ab.pick::after {
      content: ' ●';
      font-size: 0.7em;
      vertical-align: middle;
      color: #4f9bff;
    }
    .sb-ab.pick-win::after {
      color: #6ee7a0;
    }
    .sb-ab.pick-loss::after {
      color: #ff6b81;
    }
    .sb-sc {
      font-variant-numeric: tabular-nums;
      text-align: right;
    }
    .sb-status {
      font-size: 0.68rem;
      color: #9a9586;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      white-space: nowrap;
    }
    .sb-status.live {
      color: #ff6b81;
      font-weight: 700;
    }
  `,
})
export class PlayoffScoreboardComponent {
  private readonly svc = inject(PlayoffService);
  private readonly espn = inject(EspnService);
  private readonly auth = inject(AuthService);

  private static readonly LIVE_INTERVAL = 30_000;
  private static readonly IDLE_INTERVAL = 5 * 60_000;

  private readonly raw = signal<EspnGame[]>([]);
  private readonly myPicks = signal<Winners>({});

  /** Which ESPN week to poll: "season/week", or null when there's nothing to show. */
  private readonly target = computed(() => {
    const doc = this.svc.playoff();
    const round = currentRound(doc);
    return doc && round ? { key: `${doc.season}/${ESPN_WEEK[round]}`, season: doc.season, round } : null;
  });
  private readonly targetKey = computed(() => this.target()?.key ?? null);

  protected readonly roundName = computed(() => {
    const r = this.target()?.round;
    return ROUNDS.find((x) => x.round === r)?.name ?? 'Playoffs';
  });

  protected readonly rows = computed<ScoreRow[]>(() => {
    const t = this.target();
    const doc = this.svc.playoff();
    return t && doc ? scoreRows(this.raw(), doc, playedPicks(this.myPicks(), resultsOf(doc)), t.round) : [];
  });

  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    const destroyRef = inject(DestroyRef);

    // Poll the current round's week; start over when the bracket moves on to the next round.
    effect(() => {
      const key = this.targetKey();
      untracked(() => {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.raw.set([]);
        if (key) void this.tick(key);
      });
    });

    // Your bracket, so your picks can be marked.
    let unsub: Unsubscribe | null = null;
    let watching = '';
    effect(() => {
      const id = this.svc.playoff() ? this.svc.playoffId() : null;
      const uid = this.auth.user()?.uid;
      const key = id && uid ? `${id}/${uid}` : '';
      if (key === watching) return;
      watching = key;
      unsub?.();
      unsub = null;
      this.myPicks.set({});
      if (!key) return;
      untracked(() => {
        unsub = this.svc.watchMyBracket(
          (picks) => this.myPicks.set(picks),
          () => {
            /* the strip still works without your picks */
          },
        );
      });
    });

    destroyRef.onDestroy(() => {
      if (this.timer) clearTimeout(this.timer);
      unsub?.();
    });
  }

  private async tick(key: string): Promise<void> {
    const t = this.target();
    if (!t || t.key !== key) return;
    try {
      const games = await this.espn.fetchPostseason(t.season, ESPN_WEEK[t.round]!);
      if (this.targetKey() === key) this.raw.set(games);
    } catch {
      // Keep the last scores on a transient failure.
    }
    if (this.targetKey() !== key) return;
    const live = this.rows().some((r) => r.state === 'in');
    this.timer = setTimeout(
      () => void this.tick(key),
      live ? PlayoffScoreboardComponent.LIVE_INTERVAL : PlayoffScoreboardComponent.IDLE_INTERVAL,
    );
  }

  protected pickClass(t: ScoreTeam): string {
    if (!t.picked) return 'sb-ab';
    return t.result ? `sb-ab pick pick-${t.result}` : 'sb-ab pick';
  }
}
