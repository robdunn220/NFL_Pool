import { Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { AuthService } from './services/auth.service';
import { PoolService } from './services/pool.service';
import { LockClockComponent } from './components/lock-clock';
import { ScoreboardBannerComponent } from './components/scoreboard-banner';
import { PlayoffService } from './playoffs/playoff.service';
import { PlayoffScoreboardComponent } from './playoffs/playoff-scoreboard';
import { fieldIsSet, formatCountdown } from './playoffs/playoff.model';

/**
 * The shell. The site has two sections that share one login: the Sunday pool (/, /picks,
 * /leaderboard, /admin) and the playoff bracket (/playoffs/...). Each gets its own name, menu,
 * colors, and status strip, so they read as two apps.
 */
@Component({
  selector: 'app-root',
  imports: [
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    LockClockComponent,
    ScoreboardBannerComponent,
    PlayoffScoreboardComponent,
  ],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  protected readonly auth = inject(AuthService);
  protected readonly pool = inject(PoolService);
  protected readonly playoffs = inject(PlayoffService);
  private readonly router = inject(Router);

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      map((e) => e.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );

  /** Which pool the current page belongs to. Sign-in pages keep the Sunday look. */
  protected readonly section = computed<'sunday' | 'playoffs'>(() =>
    this.url().startsWith('/playoffs') ? 'playoffs' : 'sunday',
  );

  /** Countdown for the playoff section's status strip, while bracket picks are open. */
  protected readonly playoffCountdown = computed(() => {
    const p = this.playoffs.playoff();
    if (!p || !fieldIsSet(p) || this.playoffs.isLocked()) return null;
    return formatCountdown(this.playoffs.lockAt(), this.playoffs.now());
  });

  async logout(): Promise<void> {
    await this.auth.logout();
    await this.router.navigateByUrl('/');
  }
}
