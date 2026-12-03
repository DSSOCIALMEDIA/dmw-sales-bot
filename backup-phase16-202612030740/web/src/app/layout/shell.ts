import { HttpClient } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { AuthService } from '../core/auth';
import { LeadsApi } from '../core/leads-api';
import { ROLE_LABELS } from '../core/models';
import { navFor } from '../core/nav';

@Component({
  selector: 'app-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    <div class="shell" [class.collapsed]="collapsed()" [class.drawer-open]="drawerOpen()">
      <button class="drawer-scrim" type="button" aria-label="Close menu" (click)="drawerOpen.set(false)"></button>

      <aside class="sidebar">
        <div class="brand">
          <span class="brand-mark"><span class="icon" aria-hidden="true">palette</span></span>
          <span>DMW Sales Agent</span>
        </div>
        <nav class="side-nav" aria-label="Main">
          @for (item of nav(); track item.path) {
            <a class="nav-link" [routerLink]="'/' + item.path" routerLinkActive="active" [attr.title]="item.label">
              <span class="icon" aria-hidden="true">{{ item.icon }}</span>
              <span class="nav-text">{{ item.label }}</span>
            </a>
          }
        </nav>
        <div class="collapse-row">
          <button class="nav-link" type="button" (click)="collapsed.set(!collapsed())" [attr.aria-expanded]="!collapsed()">
            <span class="icon" aria-hidden="true">{{ collapsed() ? 'left_panel_open' : 'left_panel_close' }}</span>
            <span class="nav-text">Collapse menu</span>
            <span class="sr-only">Toggle menu</span>
          </button>
        </div>
      </aside>

      <div class="main-column">
        <header class="topbar">
          <label class="search">
            <span class="icon" aria-hidden="true">search</span>
            <span class="sr-only">Search</span>
            <input class="input" placeholder="Search name, handle or order id" [disabled]="!canSearch()" (keydown.enter)="search($any($event.target).value)" />
          </label>

          <div class="channels" aria-label="Channel status">
            @for (channel of channels(); track channel.name) {
              <span class="channel-status" [class.live]="channel.live" [attr.title]="channel.live ? 'Connected' : 'Not connected'">
                <span class="icon" aria-hidden="true">{{ channel.live ? 'check_circle' : 'radio_button_unchecked' }}</span>{{ channel.name }}
              </span>
            }
          </div>

          <button class="btn btn-ghost btn-icon" type="button" aria-label="Notifications" title="No notifications">
            <span class="icon" aria-hidden="true">notifications</span>
          </button>

          <div class="user-menu">
            <button class="user-trigger" type="button" [attr.aria-expanded]="menuOpen()" (click)="menuOpen.set(!menuOpen())">
              <span class="avatar" aria-hidden="true">{{ initials() }}</span>
              <span class="user-name">{{ auth.user()?.name }}</span>
              <span class="icon" aria-hidden="true">expand_more</span>
            </button>
            @if (menuOpen()) {
              <div class="menu-panel">
                <div class="menu-identity">
                  <strong>{{ auth.user()?.name }}</strong>
                  <small>{{ auth.user()?.email }}</small>
                  <small>{{ roleLabel() }}</small>
                </div>
                <button class="btn btn-ghost" type="button" (click)="auth.logout()">
                  <span class="icon" aria-hidden="true">logout</span>Sign out
                </button>
              </div>
            }
          </div>
        </header>

        <main class="page">
          @if (oldApi()) {
            <div class="alert alert-warning old-api" role="alert"><span class="icon" aria-hidden="true">sync_problem</span><span>The API window is running an older version, so new pages will not work. Close all black windows (or double-click stop-bot), then double-click start-bot.</span></div>
          }
          <router-outlet />
        </main>
      </div>

      <nav class="bottom-tabs" aria-label="Quick links">
        @for (tab of tabs(); track tab.path) {
          <a class="bottom-tab" [routerLink]="'/' + tab.path" routerLinkActive="active">
            <span class="icon" aria-hidden="true">{{ tab.icon }}</span>{{ tab.label }}
          </a>
        }
        <button class="bottom-tab" type="button" (click)="drawerOpen.set(true)">
          <span class="icon" aria-hidden="true">menu</span>More
        </button>
      </nav>
    </div>
  `,
})
export class Shell {
  readonly auth = inject(AuthService);
  readonly collapsed = signal(false);
  readonly drawerOpen = signal(false);
  readonly menuOpen = signal(false);
  private readonly router = inject(Router);
  private readonly settings = inject(LeadsApi);
  private readonly http = inject(HttpClient);
  /** The newest API this dashboard expects. If the API reports less, an old API window is still running. */
  private static readonly BUILD = 16;
  readonly oldApi = signal(false);
  private readonly whatsappLive = signal(false);
  private readonly instagramLive = signal(false);
  private readonly messengerLive = signal(false);
  readonly channels = computed(() => [
    { name: 'WhatsApp', live: this.whatsappLive() },
    { name: 'Instagram', live: this.instagramLive() },
    { name: 'Messenger', live: this.messengerLive() },
    { name: 'Web', live: true },
  ]);
  readonly canSearch = computed(() => this.nav().some((item) => item.path === 'leads'));
  readonly nav = computed(() => navFor(this.auth.role()));
  readonly roleLabel = computed(() => {
    const role = this.auth.role();
    return role ? ROLE_LABELS[role] : '';
  });
  readonly initials = computed(() =>
    (this.auth.user()?.name ?? '')
      .split(/\s+/)
      .slice(0, 2)
      .map((word) => word[0]?.toUpperCase() ?? '')
      .join(''),
  );
  readonly tabs = computed(() => {
    const labels: Record<string, string> = { inbox: 'Inbox', pipeline: 'Pipeline', 'follow-ups': 'Tasks' };
    const allowed = this.nav().filter((item) => labels[item.path]);
    const items = allowed.length ? allowed : this.nav().slice(0, 1);
    return items.map((item) => ({ ...item, label: labels[item.path] ?? item.label }));
  });

  constructor() {
    this.http.get<{ build?: number }>('/api/health').subscribe({ next: (h) => this.oldApi.set((h.build ?? 0) < Shell.BUILD), error: () => undefined });
    if (this.auth.role() === 'SUPER_ADMIN') {
      this.settings.whatsappStatus().subscribe((status) => this.whatsappLive.set(status.enabled));
      this.http.get<{ enabled: boolean }>('/api/admin/channels/meta/instagram').subscribe((status) => this.instagramLive.set(status.enabled));
      this.http.get<{ enabled: boolean }>('/api/admin/channels/meta/messenger').subscribe((status) => this.messengerLive.set(status.enabled));
    }
    this.router.events.subscribe((event) => {
      if (event instanceof NavigationEnd) {
        this.drawerOpen.set(false);
        this.menuOpen.set(false);
      }
    });
  }

  search(text: string) {
    void this.router.navigate(['/leads'], { queryParams: { q: text.trim() || null } });
  }
}
