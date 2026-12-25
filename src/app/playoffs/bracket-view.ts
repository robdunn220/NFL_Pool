import { Component, ElementRef, computed, input, output, signal, viewChild } from '@angular/core';
import {
  CONFERENCES,
  GAMES,
  ROUNDS,
  SUPER_BOWL_ID,
  bracketSlots,
  eliminatedTeams,
  laterBracket,
  participants,
  stageOf,
  wildCardDone,
  type Conference,
  type Stage,
  type TeamId,
  type Winners,
} from './bracket';
import {
  formatKickoff,
  gameLabel,
  logoUrl,
  resultsOf,
  shortName,
  type PlayoffDoc,
} from './playoff.model';

interface SideView {
  team: TeamId | null;
  seed: number | null;
  name: string;
  logo: string | null;
  placeholder: string;
  picked: boolean;
  correct: boolean;
  wrong: boolean;
  /**
   * Your pick to win this game, when a different team really took its slot: shown struck out in
   * red. A replaced team you only had reaching this game isn't shown at all.
   */
  replaced: string | null;
  replacedPicked: boolean;
  /** Can be picked: its stage is open, and it's the team your bracket has here. */
  editable: boolean;
}

interface GameCard {
  id: string;
  label: string;
  kickoff: string;
  sides: SideView[];
  result: string | null;
}

/**
 * One person's playoff bracket drawn against the actual results: Wild Card → Divisional →
 * Conference → Super Bowl, AFC above NFC in each round. Used for your own bracket (editable), and
 * read-only for anyone's bracket on the Admin page.
 *
 * Phones get one round per screen, swiped or chosen from the tabs above.
 */
@Component({
  selector: 'app-playoff-bracket-view',
  template: `
    <nav class="round-tabs" aria-label="Rounds">
      @for (col of columns(); track col.round; let i = $index) {
        <button
          type="button"
          [class.active]="activeRound() === i"
          [attr.aria-current]="activeRound() === i ? 'step' : null"
          (click)="goToRound(i)"
        >
          {{ col.shortName }}
          <small>{{ col.picked }}/{{ col.total }}</small>
        </button>
      }
    </nav>

    <div class="bracket" #scroller (scroll)="onScroll(scroller)">
      @for (col of columns(); track col.round; let i = $index) {
        <section class="round" [class.closed]="col.closed" [style.grid-column]="i + 1" [attr.aria-label]="col.name">
          <h2>
            {{ col.name }}
            <small>{{ col.points }} pt{{ col.points === 1 ? '' : 's' }} per correct pick</small>
          </h2>
          @if (col.closed) {
            <!-- Phones only: one round per screen, so each closed round says so itself. -->
            <p class="closed-note">Opens after the Wild Card round</p>
          }
          <div class="confs">
          @for (group of col.groups; track group.conf) {
            <div class="conf" [attr.data-conf]="group.conf">
              @if (group.conf !== 'SB') {
                <h3 class="conf-head">{{ group.conf }}</h3>
              } @else {
                <!-- Same height as the AFC/NFC labels, so the Super Bowl lines up with the games beside it. -->
                <div class="conf-head spacer" aria-hidden="true">&nbsp;</div>
              }
              <div class="games">
              @for (g of group.games; track g.id) {
                <article class="game" [class.sb]="g.id === superBowlId">
                  <header class="game-meta">
                    <span>{{ g.label }}</span>
                    <span>{{ g.kickoff }}</span>
                  </header>
                  @for (s of g.sides; track $index) {
                    <button
                      type="button"
                      class="team"
                      [class.picked]="s.picked"
                      [class.correct]="s.correct"
                      [class.wrong]="s.wrong"
                      [class.lost-pick]="s.replacedPicked"
                      [class.tbd]="s.team === null"
                      [disabled]="!s.editable"
                      [attr.aria-pressed]="s.picked"
                      (click)="s.team !== null && pick.emit({ gameId: g.id, team: s.team })"
                    >
                      <span class="seed">{{ s.seed ?? '' }}</span>
                      @if (s.logo) {
                        <img class="logo" [src]="s.logo" alt="" loading="lazy" />
                      }
                      <span class="name">{{ s.team === null ? s.placeholder || 'TBD' : s.name }}</span>
                      @if (s.replaced) {
                        <span class="was" [attr.title]="'Your pick: ' + s.replaced">{{ s.replaced }}</span>
                      }
                      @if (s.correct) {
                        <span class="mark" aria-label="correct">✓</span>
                      }
                      @if (s.wrong || s.replacedPicked) {
                        <span class="mark" aria-label="incorrect">✗</span>
                      }
                    </button>
                  }
                  @if (g.result) {
                    <footer class="game-result">{{ g.result }}</footer>
                  }
                </article>
              }
              </div>
            </div>
          }
          </div>
        </section>
      }
      @if (laterClosed()) {
        <!-- Wide screens: one panel over the three rounds still to come. -->
        <div class="closed-panel">
          <div class="closed-message">
            <strong>Opens after the Wild Card round</strong>
            <span>Once all six Wild Card games are final, you'll pick the Divisional round through the Super Bowl, on the real matchups.</span>
          </div>
        </div>
      }
    </div>
  `,
  styleUrl: './bracket-view.css',
})
export class PlayoffBracketView {
  readonly playoff = input.required<PlayoffDoc>();
  readonly picks = input.required<Winners>();
  /** The stage whose games can be picked here, if any. */
  readonly editableStage = input<Stage | null>(null);
  readonly pick = output<{ gameId: string; team: TeamId }>();

  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  /** The round in view on phones, where the bracket scrolls one round at a time. */
  protected readonly activeRound = signal(0);
  protected readonly superBowlId = SUPER_BOWL_ID;

  private readonly results = computed(() => resultsOf(this.playoff()));
  /** Stage 2 can't be picked until every Wild Card game is final. */
  protected readonly laterClosed = computed(() => !wildCardDone(this.results()));

  protected readonly columns = computed(() => {
    const doc = this.playoff();
    const picks = this.picks();
    const results = this.results();
    const eliminated = eliminatedTeams(results);
    const editable = this.editableStage();
    // Stage 1 is your Wild Card picks; stage 2 is built on the real Wild Card results.
    const later = laterBracket(picks, results);
    const bracketOf = (id: string): Winners => (stageOf(id) === 'wildCard' ? picks : later);

    const card = (id: string): GameCard => {
      const def = GAMES.find((g) => g.id === id)!;
      const own = bracketOf(id);
      const pick = own[id] ?? null;
      const mine = participants(id, own);
      const canPick = editable === stageOf(id);
      // The real teams take over their slots as results come in; your own picks stay visible.
      const sides = bracketSlots(id, own, results).map(({ team, replaced }, i): SideView => {
        const picked = team != null && team === pick;
        // Right when the pick wins this game. Wrong once it loses this game or is already out, so
        // every later pick of a knocked-out team shows wrong right away.
        const correct = picked && results[id] === team;
        const wrong = picked && !correct && (results[id] != null || eliminated.has(team!));
        return {
          team,
          seed: team == null || def.round === 4 ? null : Number(team.slice(4)),
          name: shortName(doc, team),
          logo: logoUrl(doc, team),
          placeholder: def.placeholders[i] ?? '',
          picked,
          correct,
          wrong,
          replaced: replaced != null && replaced === pick ? shortName(doc, replaced) : null,
          replacedPicked: replaced != null && replaced === pick,
          editable: canPick && team != null && team === mine[i],
        };
      });
      return {
        id,
        label: gameLabel(id),
        kickoff: formatKickoff(doc.games?.[id]?.kickoff ?? null),
        sides,
        result: finalLine(doc, id, results),
      };
    };

    return ROUNDS.map((r) => {
      const ids = GAMES.filter((g) => g.round === r.round).map((g) => g.id);
      const groups =
        r.round === 4
          ? [{ conf: 'SB' as const, games: [card(SUPER_BOWL_ID)] }]
          : CONFERENCES.map((c: Conference) => ({
              conf: c,
              games: ids.filter((id) => id.startsWith(c)).map(card),
            }));
      return {
        ...r,
        groups,
        total: ids.length,
        picked: ids.filter((id) => bracketOf(id)[id] != null).length,
        closed: r.round > 1 && !wildCardDone(results),
      };
    });
  });

  onScroll(el: HTMLElement): void {
    if (!el.clientWidth) return;
    const i = Math.round(el.scrollLeft / el.clientWidth);
    if (i !== this.activeRound()) this.activeRound.set(i);
  }

  goToRound(i: number): void {
    const el = this.scroller()?.nativeElement;
    el?.scrollTo({ left: i * el.clientWidth, behavior: 'smooth' });
  }
}

/** "Final: Bills over Chiefs" once a game is decided. */
function finalLine(doc: PlayoffDoc, id: string, results: Winners): string | null {
  const [a, b] = participants(id, results);
  const winner = results[id];
  if (!winner || !a || !b) return null;
  return `Final: ${shortName(doc, winner)} over ${shortName(doc, winner === a ? b : a)}`;
}
