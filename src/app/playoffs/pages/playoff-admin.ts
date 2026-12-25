import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Unsubscribe } from 'firebase/firestore';
import {
  BRACKET_IDS,
  CONFERENCES,
  GAMES,
  ROUNDS,
  SEEDS_PER_CONF,
  TEAM_IDS,
  WILD_CARD_IDS,
  laterBracket,
  participants,
  score,
} from '../bracket';
import { PlayoffBracketView } from '../bracket-view';
import {
  NFL_TEAM_NAMES,
  formatKickoff,
  gameLabel,
  resultsOf,
  teamName,
  type PlayoffBracket,
} from '../playoff.model';
import { PlayoffService } from '../playoff.service';

interface RowState {
  state: 'saving' | 'saved' | 'error';
  text: string;
}

interface GameDraft {
  /** <input type="datetime-local"> value, in the admin's own time zone. */
  kickoff: string;
  /** TeamId, or '' for not played. */
  winner: string;
  manual: boolean;
}

function toLocalInput(ms: number | null | undefined): string {
  if (!ms) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : 'Something went wrong.';
}

/**
 * Playoff commissioner tools: open the season's bracket, enter the 14 seeds, set kickoffs, and
 * record winners. Picks lock automatically at the earliest kickoff entered here.
 */
@Component({
  selector: 'app-playoff-admin',
  imports: [FormsModule, RouterLink, PlayoffBracketView],
  template: `
    <div class="container">
      <div class="page-head">
        <div>
          <h1>Playoff Admin</h1>
          <p class="muted small">
            Season {{ svc.season() ?? '—' }}.
            @if (svc.lockAt(); as lockAt) {
              Wild Card picks {{ svc.isLocked() ? 'locked' : 'lock' }} at {{ formatKickoff(lockAt) }}.
            } @else {
              Wild Card picks lock at the first Wild Card kickoff you enter below.
            }
            @if (svc.divLockAt(); as d) {
              The bracket {{ svc.isBracketLocked() ? 'locked' : 'locks' }} at {{ formatKickoff(d) }}.
            } @else {
              The bracket (Divisional on) opens once every Wild Card game is final and locks at the
              first Divisional kickoff.
            }
          </p>
        </div>
        <div class="tabs" role="tablist">
          <button type="button" role="tab" [class.active]="tab() === 'setup'" [attr.aria-selected]="tab() === 'setup'" (click)="tab.set('setup')">
            Setup
          </button>
          <button type="button" role="tab" [class.active]="tab() === 'brackets'" [attr.aria-selected]="tab() === 'brackets'" (click)="tab.set('brackets')">
            Brackets
          </button>
        </div>
        <a class="btn btn-secondary btn-sm" routerLink="/playoffs/leaderboard" [queryParams]="{ preview: 1 }">
          Preview leaderboard
        </a>
      </div>

      @if (notice(); as n) {
        <div class="alert" [class.alert-success]="n.ok" [class.alert-error]="!n.ok">{{ n.text }}</div>
      }

      @if (svc.loading()) {
        <p class="muted">Loading…</p>
      } @else if (!svc.playoff()) {
        <section class="card">
          <h2>Open the {{ svc.season() }} playoff bracket</h2>
          <p class="muted small">
            Creates an empty bracket for the season in the pool config. Players can see it right
            away, but can't pick until you've entered all 14 seeds.
          </p>
          <button type="button" class="btn btn-primary" (click)="create()" [disabled]="busy() || svc.season() == null">
            Create bracket
          </button>
        </section>
      } @else if (tab() === 'brackets') {
        <section class="card">
          @if (bracketsError()) {
            <div class="alert alert-error">{{ bracketsError() }}</div>
          } @else if (!brackets()) {
            <p class="muted">Loading brackets…</p>
          } @else if (brackets()!.length === 0) {
            <p class="muted">Nobody has saved a bracket yet.</p>
          } @else {
            <div class="player-tabs">
              @for (b of rankedBrackets(); track b.uid) {
                <button type="button" [class.active]="selected()?.uid === b.uid" (click)="selectedUid.set(b.uid)">
                  {{ b.displayName }}
                  <small>{{ b.picksMade }}/{{ totalGames }} picks · {{ b.points }} pts</small>
                </button>
              }
            </div>
            @if (selected(); as b) {
              <app-playoff-bracket-view
                [playoff]="svc.playoff()!"
                [picks]="b.picks"
              />
            }
          }
        </section>
      } @else {
        <section class="card">
          <h2>ESPN sync</h2>
          <p class="muted small">
            Runs every 10 minutes in January and February. It fills in the seeds once ESPN posts the
            Wild Card matchups, then kickoffs and winners as each round is scheduled and played.
            Games marked <em>Manual</em> below are left alone.
          </p>
          @if (svc.playoff()!.lastSync; as ls) {
            <p class="small">
              Last run {{ formatKickoff(ls.at) }}:
              <span [class.text-bad]="!ls.ok" [class.text-good]="ls.ok">{{ ls.ok ? 'OK' : 'failed' }}</span>
            </p>
          } @else {
            <p class="small muted">It hasn't run yet.</p>
          }
          <div class="row-buttons">
            <button type="button" class="btn btn-secondary btn-sm" (click)="sync({ dryRun: true })" [disabled]="busy()">
              Dry run
            </button>
            <button type="button" class="btn btn-primary btn-sm" (click)="sync({})" [disabled]="busy()">Sync now</button>
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              (click)="sync({ forceSeeds: true })"
              [disabled]="busy() || svc.isLocked()"
              title="Replace the seeds below with ESPN's current ones, even before they're final"
            >
              Import seeds from ESPN
            </button>
          </div>
          <p class="muted small">
            A dry run shows what would change without saving. <em>Import seeds</em> loads ESPN's
            current seeds even before Week 18 is over (they're projections until then), and is
            off once picks lock.
          </p>
          @if (syncReport(); as r) {
            <div class="sync-report">
              <strong>{{ r.title }}</strong>
              <pre>@for (line of r.lines; track $index) {<span>{{ line }}</span>}</pre>
            </div>
          } @else if (svc.playoff()!.lastSync; as ls) {
            <div class="sync-report"><pre>{{ ls.message }}</pre></div>
          }
        </section>

        <section class="card">
          <h2>Seeds</h2>
          @if (svc.isLocked()) {
            <div class="alert alert-info">
              Picks are locked. Only fix typos here — moving a team to another seed changes everyone's
              picks.
            </div>
          }
          <datalist id="nfl-teams">
            @for (name of teamNames; track name) {
              <option [value]="name"></option>
            }
          </datalist>
          <div class="seed-grid">
            @for (conf of conferences; track conf) {
              <div>
                <h3 class="conf-title" [attr.data-conf]="conf">{{ conf }}</h3>
                @for (seed of seeds; track seed) {
                  <label class="seed-row">
                    <span class="seed-num">{{ seed }}</span>
                    <input
                      list="nfl-teams"
                      [name]="conf + seed"
                      [(ngModel)]="teamDrafts[conf + '-' + seed]"
                      [placeholder]="seed === 1 ? 'Bye' : 'Team'"
                      maxlength="60"
                    />
                  </label>
                }
              </div>
            }
          </div>
          <button type="button" class="btn btn-primary" (click)="saveTeams()" [disabled]="busy()">Save seeds</button>
        </section>

        <section class="card">
          <h2>Games</h2>
          <p class="muted small">
            A winner saves as soon as you pick it; a kickoff saves with its Save button. Kickoffs are
            in your time zone. Winners can only be entered once both teams are known — Divisional
            matchups appear after every Wild Card game in that conference is in. Tick
            <em>Manual</em> on a game you fix by hand so the sync doesn't change it back. Entering a
            Wild Card winner locks Wild Card picks; once all six are in, players pick the rest of
            the bracket until the first Divisional kickoff (or the first Divisional winner you enter).
          </p>
          <div class="table-wrap">
            <table class="games">
              <thead>
                <tr>
                  <th>Game</th>
                  <th>Matchup</th>
                  <th>Kickoff</th>
                  <th>Winner</th>
                  <th title="The ESPN sync won't change a manual game">Manual</th>
                </tr>
              </thead>
              <tbody>
                @for (g of games(); track g.id) {
                  <tr>
                    <td>
                      <strong>{{ g.label }}</strong>
                      <div class="muted small">{{ g.roundName }}</div>
                    </td>
                    <td class="small">{{ g.matchup }}</td>
                    <td>
                      <div class="kickoff-cell">
                        <input type="datetime-local" [(ngModel)]="drafts[g.id].kickoff" [name]="'k' + g.id" />
                        @if (kickoffDirty(g.id)) {
                          <button type="button" class="btn btn-secondary btn-sm" (click)="saveKickoff(g.id)" [disabled]="rowState()[g.id]?.state === 'saving'">
                            Save
                          </button>
                        }
                      </div>
                      @if (!drafts[g.id].kickoff) {
                        <div class="muted small">Not set</div>
                      }
                    </td>
                    <td>
                      <select
                        [ngModel]="drafts[g.id].winner"
                        (ngModelChange)="drafts[g.id].winner = $event; saveGame(g.id)"
                        [name]="'w' + g.id"
                        [disabled]="!g.ready || rowState()[g.id]?.state === 'saving'"
                      >
                        <option value="">{{ g.ready ? '— not played —' : '— waiting —' }}</option>
                        @for (o of g.options; track o.id) {
                          <option [value]="o.id">{{ o.name }}</option>
                        }
                      </select>
                      <div class="row-state" aria-live="polite">
                        @switch (rowState()[g.id]?.state) {
                          @case ('saving') { <span class="muted small">Saving…</span> }
                          @case ('saved') { <span class="text-good small">Saved ✓</span> }
                          @case ('error') { <span class="text-bad small">{{ rowState()[g.id]?.text }}</span> }
                        }
                      </div>
                    </td>
                    <td class="center">
                      <input
                        type="checkbox"
                        class="check"
                        [ngModel]="drafts[g.id].manual"
                        (ngModelChange)="drafts[g.id].manual = $event; saveGame(g.id)"
                        [name]="'m' + g.id"
                        [attr.aria-label]="'Manual: ' + g.label"
                      />
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </section>

        <section class="card reset-card">
          <h2>Reset test data</h2>
          <p class="muted small">
            Clears every kickoff and winner, unticks Manual, and reopens Wild Card picks. Use it after testing,
            before players start picking. Don't use it once the real playoffs have started.
          </p>
          <label class="check-row">
            <input type="checkbox" class="check" [(ngModel)]="resetSeeds" name="resetSeeds" />
            Also clear the seeds
          </label>
          <label class="check-row">
            <input type="checkbox" class="check" [(ngModel)]="resetBrackets" name="resetBrackets" />
            Also delete everyone's brackets
          </label>
          <button type="button" class="btn btn-danger" (click)="reset()" [disabled]="busy()">Reset</button>
        </section>
      }
    </div>
  `,
  styleUrl: './playoff-pages.css',
})
export class PlayoffAdminComponent {
  protected readonly svc = inject(PlayoffService);

  protected readonly tab = signal<'setup' | 'brackets'>('setup');
  protected readonly busy = signal(false);
  protected readonly notice = signal<{ ok: boolean; text: string } | null>(null);
  protected readonly syncReport = signal<{ title: string; lines: string[] } | null>(null);

  protected readonly conferences = CONFERENCES;
  protected readonly seeds = Array.from({ length: SEEDS_PER_CONF }, (_, i) => i + 1);
  protected readonly teamNames = NFL_TEAM_NAMES;
  protected readonly totalGames = GAMES.length;
  protected readonly formatKickoff = formatKickoff;

  protected teamDrafts: Record<string, string> = {};
  /** What the document last held, to tell edits in progress from saved values. */
  private stored: { teams: Record<string, string>; games: Record<string, GameDraft> } | null = null;
  private readonly storedVersion = signal(0);
  protected readonly rowState = signal<Record<string, RowState>>({});
  protected drafts: Record<string, GameDraft> = Object.fromEntries(
    GAMES.map((g) => [g.id, { kickoff: '', winner: '', manual: false }]),
  );

  protected readonly games = computed(() => {
    const doc = this.svc.playoff();
    const results = resultsOf(doc);
    return GAMES.map((g) => {
      const [a, b] = participants(g.id, results);
      const options = [a, b].filter((t): t is string => t != null).map((id) => ({
        id,
        name: `${id.slice(0, 3)} ${id.slice(4)} · ${teamName(doc, id)}`,
      }));
      return {
        id: g.id,
        label: gameLabel(g.id),
        roundName: ROUNDS.find((r) => r.round === g.round)!.name,
        matchup: `${a ? teamName(doc, a) : 'TBD'} vs ${b ? teamName(doc, b) : 'TBD'}`,
        ready: a != null && b != null,
        options,
      };
    });
  });

  // --- Brackets tab ---
  protected readonly brackets = signal<PlayoffBracket[] | null>(null);
  protected readonly bracketsError = signal('');
  protected readonly selectedUid = signal<string | null>(null);

  protected readonly rankedBrackets = computed(() => {
    const results = resultsOf(this.svc.playoff());
    const open = { wildCard: !this.svc.isLocked(), bracket: !this.svc.isBracketLocked() };
    return (this.brackets() ?? [])
      .map((b) => {
        const later = laterBracket(b.picks, results);
        const picksMade =
          WILD_CARD_IDS.filter((id) => b.picks[id] != null).length +
          BRACKET_IDS.filter((id) => later[id] != null).length;
        return { ...b, ...score(b.picks, results, open), picksMade };
      })
      .sort((a, b) => b.points - a.points || a.displayName.localeCompare(b.displayName));
  });
  protected readonly selected = computed(() => {
    const list = this.rankedBrackets();
    return list.find((b) => b.uid === this.selectedUid()) ?? (list.length ? list[0] : null);
  });

  constructor() {
    const destroyRef = inject(DestroyRef);

    // Stage the form from the document whenever it changes (after a save, a sync, or another
    // admin's edit) — but only the values that changed, so saving one row doesn't wipe an
    // unsaved edit in another.
    effect(() => {
      const doc = this.svc.playoff();
      if (!doc) return;
      untracked(() => {
        const prev = this.stored;
        for (const id of TEAM_IDS) {
          const v = doc.teams?.[id] ?? '';
          if (!prev || prev.teams[id] !== v) this.teamDrafts[id] = v;
        }
        const next: Record<string, GameDraft> = {};
        for (const g of GAMES) {
          const s = doc.games?.[g.id];
          const v: GameDraft = { kickoff: toLocalInput(s?.kickoff), winner: s?.winner ?? '', manual: !!s?.manual };
          const was = prev?.games[g.id];
          const d = this.drafts[g.id]!;
          if (!was || was.kickoff !== v.kickoff) d.kickoff = v.kickoff;
          if (!was || was.winner !== v.winner) d.winner = v.winner;
          if (!was || was.manual !== v.manual) d.manual = v.manual;
          next[g.id] = v;
        }
        this.stored = { teams: Object.fromEntries(TEAM_IDS.map((id) => [id, doc.teams?.[id] ?? ''])), games: next };
        this.storedVersion.update((n) => n + 1);
      });
    });

    // Every bracket, live — admins can read them before lock.
    let unsub: Unsubscribe | null = null;
    effect(() => {
      const show = this.tab() === 'brackets' && !!this.svc.playoff();
      if (!show || unsub) return;
      unsub = untracked(() =>
        this.svc.watchAllBrackets(
          (b) => {
            this.brackets.set(b);
            this.bracketsError.set('');
          },
          (e) => {
            this.bracketsError.set(message(e));
            unsub = null;
          },
        ),
      );
    });
    destroyRef.onDestroy(() => unsub?.());
  }

  private async run(action: () => Promise<void>, ok: string): Promise<void> {
    this.busy.set(true);
    this.notice.set(null);
    try {
      await action();
      this.notice.set({ ok: true, text: ok });
    } catch (e) {
      this.notice.set({ ok: false, text: message(e) });
    } finally {
      this.busy.set(false);
    }
  }

  async sync(opts: { dryRun?: boolean; forceSeeds?: boolean }): Promise<void> {
    this.busy.set(true);
    this.notice.set(null);
    this.syncReport.set(null);
    try {
      const { changed, report } = await this.svc.syncNow(opts);
      const title = opts.dryRun
        ? changed
          ? 'Dry run: this is what a sync would change.'
          : 'Dry run: a sync would change nothing.'
        : changed
          ? 'Synced. Changes saved.'
          : 'Synced. Nothing to change.';
      this.syncReport.set({ title, lines: report });
    } catch (e) {
      this.notice.set({ ok: false, text: message(e) });
    } finally {
      this.busy.set(false);
    }
  }

  protected resetSeeds = false;
  protected resetBrackets = false;

  async reset(): Promise<void> {
    const opts = { clearSeeds: this.resetSeeds, deleteBrackets: this.resetBrackets };
    const also = [opts.clearSeeds && 'the seeds', opts.deleteBrackets && "everyone's brackets"].filter(Boolean);
    const what = `every kickoff and winner${also.length ? `, plus ${also.join(' and ')}` : ''}`;
    if (!confirm(`Reset the ${this.svc.season()} playoff bracket? This clears ${what} and reopens picks. It can't be undone.`)) {
      return;
    }
    this.busy.set(true);
    this.notice.set(null);
    try {
      const deleted = await this.svc.resetPlayoff(opts);
      this.rowState.set({});
      this.resetSeeds = false;
      this.resetBrackets = false;
      if (opts.deleteBrackets) this.brackets.set([]);
      const gone = opts.deleteBrackets ? `; ${deleted} bracket${deleted === 1 ? '' : 's'} deleted` : '';
      this.notice.set({ ok: true, text: `Reset done. Picks are open again${gone}.` });
    } catch (e) {
      this.notice.set({ ok: false, text: message(e) });
    } finally {
      this.busy.set(false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  create(): Promise<void> {
    return this.run(() => this.svc.createPlayoff(), 'Playoff bracket created. Enter the seeds next.');
  }

  saveTeams(): Promise<void> {
    return this.run(() => this.svc.saveTeams({ ...this.teamDrafts }), 'Seeds saved.');
  }

  /** Whether a row's kickoff has been edited but not saved. */
  protected kickoffDirty(id: string): boolean {
    this.storedVersion(); // re-check after each document change
    return this.drafts[id]!.kickoff !== (this.stored?.games[id]?.kickoff ?? '');
  }

  saveKickoff(id: string): Promise<void> {
    const d = this.drafts[id]!;
    const kickoff = d.kickoff ? new Date(d.kickoff).getTime() : null;
    if (kickoff != null && Number.isNaN(kickoff)) {
      this.setRow(id, 'error', 'Enter a full date and time.');
      return Promise.resolve();
    }
    return this.saveRow(id, { kickoff });
  }

  /** Winner and Manual save as soon as they change. */
  saveGame(id: string): Promise<void> {
    const d = this.drafts[id]!;
    return this.saveRow(id, { winner: d.winner || null, manual: d.manual });
  }

  private async saveRow(
    id: string,
    patch: { kickoff?: number | null; winner?: string | null; manual?: boolean },
  ): Promise<void> {
    this.setRow(id, 'saving');
    try {
      await this.svc.updateGame(id, patch);
      this.setRow(id, 'saved');
    } catch (e) {
      // Put the row back to what's stored, so the form never shows an unsaved winner as if saved.
      const was = this.stored?.games[id];
      if (was && patch.winner !== undefined) this.drafts[id]!.winner = was.winner;
      if (was && patch.manual !== undefined) this.drafts[id]!.manual = was.manual;
      this.setRow(id, 'error', message(e));
    }
  }

  private setRow(id: string, state: RowState['state'], text = ''): void {
    this.rowState.update((m) => ({ ...m, [id]: { state, text } }));
  }
}
