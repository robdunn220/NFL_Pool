import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Unsubscribe } from 'firebase/firestore';
import { AuthService } from '../../services/auth.service';
import {
  BRACKET_IDS,
  GAMES,
  MAX_TOTAL_POINTS,
  ROUNDS,
  SUPER_BOWL_ID,
  WILD_CARD_IDS,
  eliminatedTeams,
  laterBracket,
  score,
  type TeamId,
} from '../bracket';
import { formatCountdown, formatKickoff, logoUrl, resultsOf, teamName, type PlayoffBracket } from '../playoff.model';
import { PlayoffService } from '../playoff.service';

interface Row {
  uid: string;
  displayName: string;
  points: number;
  maxPoints: number;
  correct: number;
  picksMade: number;
  champion: TeamId | null;
  rank: number;
}

/**
 * Playoff standings. Hidden until picks lock — nobody can copy a bracket — except for an admin
 * preview (`?preview=1`), since admins can read every bracket early.
 */
@Component({
  selector: 'app-playoff-leaderboard',
  template: `
    <div class="container">
      <div class="page-head">
        <div>
          <h1>Playoff Leaderboard</h1>
          <p class="muted small">
            Scoring: {{ scoring }} per correct pick. Perfect run: {{ maxTotal }}.
            @if (!bracketShown()) {
              Divisional-on picks are revealed at the first Divisional kickoff.
            }
          </p>
        </div>
      </div>

      @if (previewing()) {
        <div class="alert alert-info">
          <strong>Admin preview.</strong> Players can't see this until the first Wild Card kickoff.
        </div>
      }
      @if (error()) {
        <div class="alert alert-error">{{ error() }}</div>
      }

      @if (svc.loading()) {
        <p class="muted">Loading…</p>
      } @else if (!svc.playoff()) {
        <div class="card empty">The playoff bracket hasn't been opened yet.</div>
      } @else if (!open()) {
        <section class="card locked-board">
          <h2>The leaderboard opens at kickoff</h2>
          @if (svc.lockAt(); as lockAt) {
            <p>
              First Wild Card game: <strong>{{ formatKickoff(lockAt) }}</strong>
              @if (countdown(); as c) {
                <span class="badge">{{ c }} to go</span>
              }
            </p>
          } @else {
            <p class="muted">The Wild Card schedule hasn't been set yet.</p>
          }
          <p class="muted small">Everyone's bracket is revealed once the first game kicks off.</p>
        </section>
      } @else if (rows(); as list) {
        @if (list.length === 0) {
          <div class="card empty">No one filled out a bracket.</div>
        } @else {
          <div class="card table-wrap flush">
            <table>
              <thead>
                <tr>
                  <th class="num">#</th>
                  <th>Player</th>
                  <th class="num">Pts</th>
                  <th class="num">Max</th>
                  <th class="num">Correct</th>
                  <th>Super Bowl pick</th>
                </tr>
              </thead>
              <tbody>
                @for (r of list; track r.uid) {
                  <tr [class.me]="r.uid === myId()">
                    <td class="num">{{ r.rank }}</td>
                    <td>
                      {{ r.displayName }}
                      @if (r.picksMade < totalGames) {
                        <span class="muted small">({{ r.picksMade }}/{{ totalGames }})</span>
                      }
                    </td>
                    <td class="num strong">{{ r.points }}</td>
                    <td class="num">{{ r.maxPoints }}</td>
                    <td class="num">{{ r.correct }}</td>
                    <td [class.busted]="isOut(r.champion)" [class.muted]="!bracketShown()">
                      <span class="champ">
                        @if (logo(r.champion); as src) {
                          <img [src]="src" alt="" width="20" height="20" />
                        }
                        {{ bracketShown() ? champName(r.champion) : 'Hidden for now' }}
                      </span>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      } @else {
        <p class="muted">Loading brackets…</p>
      }
    </div>
  `,
  styleUrl: './playoff-pages.css',
})
export class PlayoffLeaderboardComponent {
  protected readonly svc = inject(PlayoffService);
  private readonly auth = inject(AuthService);

  /** `?preview=1` in the URL. Only honored for admins. */
  readonly preview = input<string>();

  private readonly brackets = signal<PlayoffBracket[] | null>(null);
  protected readonly error = signal('');

  protected readonly formatKickoff = formatKickoff;
  protected readonly maxTotal = MAX_TOTAL_POINTS;
  protected readonly totalGames = GAMES.length;
  protected readonly scoring = ROUNDS.map((r) => `${r.name} ${r.points}`).join(', ');
  protected readonly myId = computed(() => this.auth.user()?.uid);

  protected readonly previewing = computed(
    () => this.preview() != null && this.auth.isAdmin() && !this.svc.isLocked(),
  );
  protected readonly open = computed(() => this.svc.isLocked() || this.previewing());
  /** Divisional-on picks are readable once the bracket locks; admins can read them any time. */
  protected readonly bracketShown = computed(() => this.svc.isBracketLocked() || this.auth.isAdmin());
  protected readonly countdown = computed(() => formatCountdown(this.svc.lockAt(), this.svc.now()));

  private readonly results = computed(() => resultsOf(this.svc.playoff()));
  private readonly eliminated = computed(() => eliminatedTeams(this.results()));

  protected readonly rows = computed<Row[] | null>(() => {
    const brackets = this.brackets();
    if (!brackets) return null;
    const results = this.results();
    const bracketOpen = !this.svc.isBracketLocked();
    const rows = brackets
      .map((b) => {
        const later = laterBracket(b.picks, results);
        return {
          uid: b.uid,
          displayName: b.displayName,
          ...score(b.picks, results, { wildCard: false, bracket: bracketOpen }),
          picksMade:
            WILD_CARD_IDS.filter((id) => b.picks[id] != null).length +
            BRACKET_IDS.filter((id) => later[id] != null).length,
          champion: later[SUPER_BOWL_ID] ?? null,
          rank: 0,
        };
      })
      .filter((r) => r.picksMade > 0)
      .sort(
        (a, b) =>
          b.points - a.points || b.maxPoints - a.maxPoints || a.displayName.localeCompare(b.displayName),
      );
    // Ties share a rank (1, 2, 2, 4).
    rows.forEach((r, i) => {
      const prev = rows[i - 1];
      r.rank = prev && prev.points === r.points ? prev.rank : i + 1;
    });
    return rows;
  });

  constructor() {
    const destroyRef = inject(DestroyRef);
    let unsub: Unsubscribe | null = null;
    let withBracket = false;
    let lastTry = 0;

    // Everyone's Wild Card picks become readable at the Wild Card lock (or right away for an admin
    // preview), their Divisional-on picks at the bracket lock — listen again when that passes. If
    // the listen is refused — this clock a little ahead of the server's — try again a few seconds on.
    effect(() => {
      const now = this.svc.now();
      const wantBracket = this.bracketShown();
      if (unsub && wantBracket !== withBracket) {
        unsub();
        unsub = null;
        lastTry = 0;
      }
      if (!this.open() || !this.svc.playoff() || unsub || now - lastTry < 5000) return;
      lastTry = now;
      withBracket = wantBracket;
      unsub = untracked(() =>
        this.svc.watchAllBrackets(
          (b) => {
            this.brackets.set(b);
            this.error.set('');
          },
          (e) => {
            console.error('Playoff brackets failed to load', e);
            unsub = null;
            if (this.svc.isLocked() || this.previewing()) {
              this.error.set("Couldn't load everyone's brackets yet. Retrying…");
            }
          },
          withBracket,
        ),
      );
    });
    destroyRef.onDestroy(() => unsub?.());
  }

  protected champName(t: TeamId | null): string {
    return t == null ? '—' : teamName(this.svc.playoff(), t);
  }

  protected logo(t: TeamId | null): string | null {
    return logoUrl(this.svc.playoff(), t);
  }

  protected isOut(t: TeamId | null): boolean {
    return t != null && this.eliminated().has(t);
  }
}
