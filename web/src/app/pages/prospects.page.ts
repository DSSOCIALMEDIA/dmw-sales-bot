import { DatePipe } from '@angular/common';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';
import { debounceTime, Subject } from 'rxjs';
import { AuthService, errorText } from '../core/auth';
import { BrandFilter } from '../core/brand-filter';
import {
  ProfileView,
  Prospect,
  ProspectList,
  ProspectSettings,
  ProspectSource,
  ProspectsApi,
  ProspectStatus,
  SOURCE_LABELS,
  STATUS_LABELS,
} from '../core/prospects-api';

interface ProfileForm {
  enabled: boolean;
  summary: string;
  keywords: string;
  phrases: string;
  subreddits: string;
  tumblr_tags: string;
  exclude: string;
  countries: string;
  sources: ProspectSource[];
  min_score: number;
}

const lines = (list: string[]) => list.join('\n');
const parse = (text: string) => [...new Set(text.split(/[\n,]/).map((item) => item.trim()).filter(Boolean))];

/**
 * Phase 15: people who asked in public for what a brand sells. The team replies to each one
 * themselves. "Send to inbox" makes a chat, so the bot drafts the answer and the sale is tracked.
 */
@Component({
  selector: 'app-prospects-page',
  imports: [DatePipe, FormsModule],
  template: `
    <div class="page-head">
      <h1>Interested People</h1>
      <p>People who asked in public (Reddit, Bluesky, Tumblr) for what your brand sells. Reply to each one yourself. The bot never writes to strangers.</p>
    </div>

    <div class="stack">
      <section class="card">
        <div class="card-body row wrap">
          <label class="field grow"><span>Brand</span>
            <select class="input" name="brand" [ngModel]="brandId()" (ngModelChange)="chooseBrand($event)">
              @for (b of brands.brands(); track b.id) { <option [ngValue]="b.id">{{ b.name }}</option> }
            </select></label>
          <div class="kpi"><span>New</span><strong>{{ view()?.counts?.NEW ?? 0 }}</strong></div>
          <div class="kpi"><span>In the inbox</span><strong>{{ view()?.counts?.SENT ?? 0 }}</strong></div>
          @if (view()?.saved) {
            <button class="btn btn-primary" type="button" [disabled]="scanning()" (click)="scan()"><span class="icon" aria-hidden="true">travel_explore</span>{{ scanning() ? 'Searching... (up to a minute)' : 'Search now' }}</button>
          }
        </div>
        @if (view(); as v) {
          <div class="card-body">
            @if (!v.saved) {
              <div class="alert alert-info">Not set up yet for {{ v.brand.name }}. Check the lists below (or press Suggest with AI), then Save. The radar then searches by itself every {{ settings()?.scan_minutes ?? 120 }} minutes.</div>
            } @else {
              <small class="muted">
                {{ v.profile.enabled ? 'Searching by itself every ' + (settings()?.scan_minutes ?? 120) + ' minutes.' : 'Paused.' }}
                @if (v.profile.last_scan_at) { Last search {{ v.profile.last_scan_at | date: 'medium' }}: {{ v.profile.last_found ?? 0 }} new. }
              </small>
              @if (lastRun(); as r) {
                <div class="alert alert-info">This search read {{ r.found }} posts. {{ r.requests }} were people asking for something, {{ r.matched }} matched your keywords, {{ r.added }} new.
                  @if (r.found && !r.matched) { No match: add simple words to Keywords (portrait, artist, commission, drawing, logo) and turn on more sites. }
                  @if (!r.found) { Nothing was read: turn on Reddit, or add the Bluesky and Tumblr keys below. }
                </div>
              }
              @if (v.profile.last_error) { <div class="alert alert-warning">{{ v.profile.last_error }}</div> }
            }
          </div>
        }
      </section>

      <section class="card">
        <div class="card-header">
          <div><h2>What {{ view()?.brand?.name ?? 'this brand' }} sells</h2><p>{{ view()?.profile?.summary || 'The words buyers use. A post needs a request (looking for, need, hiring) and at least one keyword.' }}</p></div>
          <button class="btn btn-ghost btn-small" type="button" (click)="editing.set(!editing())">{{ editing() ? 'Close' : isAdmin() ? 'Edit' : 'See lists' }}</button>
        </div>
        @if (editing() && form) {
          <div class="card-body stack">
            <label class="field"><span>One line: what you sell</span><input class="input" name="summary" maxlength="300" [(ngModel)]="form.summary" [disabled]="!isAdmin()" /></label>
            <div class="form-grid">
              <label class="field"><span>Keywords (one per line)</span><textarea class="input" rows="6" name="keywords" [(ngModel)]="form.keywords" [disabled]="!isAdmin()" placeholder="portrait&#10;pet portrait&#10;logo&#10;website"></textarea>
                <small class="muted">A post must contain one of these.</small></label>
              <label class="field"><span>Buyer searches (Bluesky, and Reddit when no subreddits)</span><textarea class="input" rows="6" name="phrases" [(ngModel)]="form.phrases" [disabled]="!isAdmin()" placeholder="looking for an artist&#10;need a website"></textarea></label>
              <label class="field"><span>Subreddits</span><textarea class="input" rows="5" name="subreddits" [(ngModel)]="form.subreddits" [disabled]="!isAdmin()" placeholder="HungryArtists&#10;forhire"></textarea>
                <small class="muted">Without r/. [Hiring] posts there count as requests.</small></label>
              <label class="field"><span>Tumblr tags</span><textarea class="input" rows="5" name="tumblr_tags" [(ngModel)]="form.tumblr_tags" [disabled]="!isAdmin()" placeholder="looking for artist"></textarea></label>
              <label class="field"><span>Skip posts with these words</span><textarea class="input" rows="4" name="exclude" [(ngModel)]="form.exclude" [disabled]="!isAdmin()" placeholder="free&#10;unpaid&#10;nsfw"></textarea></label>
              <div class="stack">
                <label class="field"><span>Countries first</span><input class="input" name="countries" [(ngModel)]="form.countries" [disabled]="!isAdmin()" placeholder="GB, US, AE" />
                  <small class="muted">2 letter codes. These people rank higher. Others still show.</small></label>
                <label class="field"><span>Lowest score shown (0 to 100)</span><input class="input input-number" type="number" min="0" max="100" name="min_score" [(ngModel)]="form.min_score" [disabled]="!isAdmin()" /></label>
                <div class="field"><span>Sites</span>
                  <div class="row wrap">
                    @for (s of sourceKeys; track s) {
                      <label class="check-chip" [class.on]="form.sources.includes(s)"><input type="checkbox" [checked]="form.sources.includes(s)" [disabled]="!isAdmin()" (change)="toggleSource(s)" />{{ sourceLabels[s] }}</label>
                    }
                  </div></div>
                <label class="switch"><input type="checkbox" name="enabled" [(ngModel)]="form.enabled" [disabled]="!isAdmin()" /><span>{{ form.enabled ? 'Searching on' : 'Paused' }}</span></label>
              </div>
            </div>
            @if (isAdmin()) {
              <div class="row wrap">
                <button class="btn btn-primary" type="button" [disabled]="busy()" (click)="saveProfile()"><span class="icon" aria-hidden="true">save</span>Save</button>
                <button class="btn btn-secondary" type="button" [disabled]="busy()" (click)="suggest()"><span class="icon" aria-hidden="true">auto_awesome</span>Suggest with AI</button>
                <small class="muted">The AI reads the brand name, website, products and knowledge. Check its lists before saving.</small>
              </div>
            }
          </div>
        }
      </section>

      <div class="row wrap orders-bar">
        <div class="tabs" role="tablist">
          @for (t of statusKeys; track t) {
            <button class="tab" type="button" role="tab" [attr.aria-selected]="status() === t" [class.active]="status() === t" (click)="setStatus(t)">
              {{ statusLabels[t] }} <span class="tab-count">{{ list()?.counts?.[t] ?? 0 }}</span>
            </button>
          }
        </div>
        <select class="input" aria-label="Site" [(ngModel)]="source" (ngModelChange)="reload()">
          <option value="">All sites</option>
          @for (s of sourceKeys; track s) { <option [value]="s">{{ sourceLabels[s] }}</option> }
        </select>
        <input class="input" style="max-width: 7rem" aria-label="Country" placeholder="Country: GB" maxlength="2" [(ngModel)]="country" (ngModelChange)="search.next()" />
        <input class="input grow" type="search" aria-label="Search" placeholder="Search words or names" [(ngModel)]="q" (ngModelChange)="search.next()" />
      </div>

      @for (p of list()?.rows ?? []; track p.id) {
        <section class="card">
          <div class="card-header">
            <div class="row wrap">
              <span class="chip" [class.chip-success]="p.score >= 75" [class.chip-warning]="p.score < 75 && p.score >= 50" title="How well this post matches">{{ p.score }}</span>
              <span class="chip chip-neutral">{{ sourceLabels[p.source] }}</span>
              @if (p.community) { <small class="muted">{{ p.community }}</small> }
              <small class="muted">{{ ago(p.posted_at) }}</small>
              @if (!brandId()) { <span class="brand-dot" aria-hidden="true" [style.background]="p.brand.color"></span><small>{{ p.brand.name }}</small> }
            </div>
            <div class="row wrap">
              @if (p.budget_text) { <span class="chip chip-success">{{ p.budget_text }}</span> }
              @for (c of p.countries; track c) { <span class="chip">{{ c === 'GB' ? 'UK' : c }}</span> }
            </div>
          </div>
          <div class="card-body stack-tight">
            @if (p.title) { <strong>{{ p.title }}</strong> }
            <p style="white-space: pre-line; margin: 0">{{ p.text.length > 600 && !open().has(p.id) ? p.text.slice(0, 600) + '...' : p.text }}</p>
            @if (p.text.length > 600) { <button class="link-button" type="button" (click)="toggleOpen(p.id)">{{ open().has(p.id) ? 'Show less' : 'Show all' }}</button> }
            <div class="row wrap">
              @for (m of p.matched; track m) { <span class="chip chip-neutral">{{ m }}</span> }
              <small class="muted">by {{ p.author }}</small>
            </div>
            <div class="row wrap">
              <a class="btn btn-secondary btn-small" [href]="p.url" target="_blank" rel="noopener noreferrer"><span class="icon" aria-hidden="true">open_in_new</span>Open post</a>
              @if (p.author_url) { <a class="btn btn-ghost btn-small" [href]="p.author_url" target="_blank" rel="noopener noreferrer">Profile</a> }
              @if (p.status === 'SENT' && p.lead_id) {
                <button class="btn btn-primary btn-small" type="button" (click)="openChat(p.lead_id)"><span class="icon" aria-hidden="true">chat</span>Open chat</button>
              } @else {
                <button class="btn btn-primary btn-small" type="button" [disabled]="busy()" (click)="send(p)"><span class="icon" aria-hidden="true">move_to_inbox</span>Send to inbox</button>
              }
              @if (p.status === 'NEW') { <button class="btn btn-ghost btn-small" type="button" [disabled]="busy()" (click)="ignore(p)">Ignore</button> }
              @if (p.status === 'IGNORED') { <button class="btn btn-ghost btn-small" type="button" [disabled]="busy()" (click)="restore(p)">Back to new</button> }
            </div>
          </div>
        </section>
      } @empty {
        <section class="card"><div class="card-body empty-state"><span class="icon" aria-hidden="true">person_search</span>
          <p>{{ list() ? (status() === 'NEW' ? 'Nobody new yet. The radar looks again by itself, or press Search now.' : 'Nothing here.') : 'Loading...' }}</p></div></section>
      }

      @if ((list()?.pages ?? 1) > 1) {
        <div class="row">
          <button class="btn btn-ghost btn-small" type="button" [disabled]="page() <= 1" (click)="goPage(page() - 1)">Previous</button>
          <small class="muted">Page {{ page() }} of {{ list()?.pages }}</small>
          <button class="btn btn-ghost btn-small" type="button" [disabled]="page() >= (list()?.pages ?? 1)" (click)="goPage(page() + 1)">Next</button>
        </div>
      }

      <section class="card">
        <div class="card-body stack">
          <h2>How to reply</h2>
          <ol class="setup-steps">
            <li>Open the post and read what the person wants.</li>
            <li>Press Send to inbox. The chat opens with the post in it, and the bot can write a draft reply (Draft button in the chat).</li>
            <li>Reply on the site where they posted (a comment or a message, as the post asks). Paste the client's answers into the chat, so quotes and follow-ups work.</li>
            <li>One person at a time, in your own words. The same message to many people is spam, and the sites block accounts for it.</li>
          </ol>
        </div>
      </section>

      @if (isAdmin()) {
        <section class="card">
          <div class="card-header"><div><h2>Sites and keys</h2><p>Reddit needs nothing. Bluesky and Tumblr need a free key.</p></div>
            <button class="btn btn-ghost btn-small" type="button" (click)="showKeys.set(!showKeys())">{{ showKeys() ? 'Close' : 'Open' }}</button></div>
          @if (showKeys()) {
            <div class="card-body stack">
              <div class="row wrap">
                @for (s of sourceKeys; track s) {
                  @if (settings()?.source_status?.[s]; as st) {
                    <span class="chip" [class.chip-success]="st.ok" [class.chip-danger]="!st.ok" [title]="st.error || ''">{{ sourceLabels[s] }}: {{ st.ok ? 'working' : 'problem' }}</span>
                  } @else { <span class="chip chip-neutral">{{ sourceLabels[s] }}: not used yet</span> }
                }
              </div>
              <div class="form-grid">
                <label class="field"><span>Bluesky handle</span><input class="input" name="bskyHandle" placeholder="yourname.bsky.social" [(ngModel)]="keys.bluesky_handle" /></label>
                <label class="field"><span>Bluesky app password</span><input class="input" type="password" name="bskyPassword" autocomplete="off" [placeholder]="settings()?.has_bluesky_password ? 'Saved. Type to change, or - to remove' : 'xxxx-xxxx-xxxx-xxxx'" [(ngModel)]="keys.bluesky_password" />
                  <small class="muted">Bluesky, Settings, Privacy and security, App passwords, Add. Not your login password.</small></label>
                <label class="field"><span>Tumblr API key</span><input class="input" type="password" name="tumblrKey" autocomplete="off" [placeholder]="settings()?.has_tumblr_key ? 'Saved. Type to change, or - to remove' : 'OAuth consumer key'" [(ngModel)]="keys.tumblr_key" />
                  <small class="muted">tumblr.com/oauth/apps, Register application, then copy the OAuth Consumer Key.</small></label>
                <label class="field"><span>Search every (minutes)</span><input class="input input-number" type="number" min="30" max="1440" name="scanMinutes" [(ngModel)]="keys.scan_minutes" /></label>
              </div>
              <div class="row"><button class="btn btn-primary" type="button" [disabled]="busy()" (click)="saveKeys()">Save keys</button></div>
            </div>
          }
        </section>
      }
    </div>
  `,
})
export class ProspectsPage {
  private readonly api = inject(ProspectsApi);
  private readonly toast = inject(MatSnackBar);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  readonly brands = inject(BrandFilter);
  readonly isAdmin = computed(() => this.auth.role() === 'SUPER_ADMIN');
  readonly sourceKeys: ProspectSource[] = ['REDDIT', 'BLUESKY', 'TUMBLR'];
  readonly sourceLabels = SOURCE_LABELS;
  readonly statusKeys: ProspectStatus[] = ['NEW', 'SENT', 'IGNORED'];
  readonly statusLabels = STATUS_LABELS;
  readonly brandId = signal<string>('');
  readonly view = signal<ProfileView | null>(null);
  readonly list = signal<ProspectList | null>(null);
  readonly settings = signal<ProspectSettings | null>(null);
  readonly status = signal<ProspectStatus>('NEW');
  readonly page = signal(1);
  readonly busy = signal(false);
  readonly scanning = signal(false);
  readonly lastRun = signal<{ found: number; requests: number; matched: number; added: number; errors: string[] } | null>(null);
  readonly editing = signal(false);
  readonly showKeys = signal(false);
  readonly open = signal(new Set<string>());
  readonly search = new Subject<void>();
  form: ProfileForm | null = null;
  source: ProspectSource | '' = '';
  country = '';
  q = '';
  keys = { bluesky_handle: '', bluesky_password: '', tumblr_key: '', scan_minutes: 120 };

  constructor() {
    this.brands.ensure();
    this.search.pipe(debounceTime(350), takeUntilDestroyed()).subscribe(() => this.reload());
    // The brand from the brand filter, or the first brand once the list has loaded.
    effect(() => {
      const all = this.brands.brands();
      if (!all.length || untracked(() => this.brandId())) return;
      const chosen = all.find((brand) => brand.id === this.brands.selected()) ?? all[0];
      untracked(() => this.chooseBrand(chosen.id));
    });
    this.api.settings().subscribe({ next: (row) => this.setSettings(row), error: () => undefined });
  }

  private setSettings(row: ProspectSettings) {
    this.settings.set(row);
    this.keys = { bluesky_handle: row.bluesky_handle ?? '', bluesky_password: '', tumblr_key: '', scan_minutes: row.scan_minutes };
  }

  private fail(error: unknown) {
    this.busy.set(false);
    this.scanning.set(false);
    this.toast.open(errorText(error)[0], 'OK', { duration: 6000 });
  }

  chooseBrand(id: string) {
    this.brandId.set(id);
    this.page.set(1);
    this.loadProfile();
    this.reload();
  }

  private loadProfile() {
    const id = this.brandId();
    if (!id) return;
    this.api.profile(id).subscribe({ next: (view) => this.setView(view), error: (error: unknown) => this.fail(error) });
  }

  private setView(view: ProfileView) {
    this.view.set(view);
    const p = view.profile;
    this.form = {
      enabled: p.enabled,
      summary: p.summary ?? '',
      keywords: lines(p.keywords),
      phrases: lines(p.phrases),
      subreddits: lines(p.subreddits),
      tumblr_tags: lines(p.tumblr_tags),
      exclude: lines(p.exclude),
      countries: p.countries.join(', '),
      sources: [...p.sources],
      min_score: p.min_score,
    };
    if (!view.saved) this.editing.set(true);
  }

  reload() {
    this.api
      .list({ brand_id: this.brandId() || undefined, status: this.status(), source: this.source, country: this.country.trim().length === 2 ? (this.country.trim().toUpperCase() === 'UK' ? 'GB' : this.country.trim()) : undefined, q: this.q.trim() || undefined, page: this.page() })
      .subscribe({ next: (rows) => this.list.set(rows), error: (error: unknown) => this.fail(error) });
  }

  setStatus(status: ProspectStatus) {
    this.status.set(status);
    this.page.set(1);
    this.reload();
  }

  goPage(page: number) {
    this.page.set(page);
    this.reload();
  }

  toggleSource(source: ProspectSource) {
    if (!this.form) return;
    this.form.sources = this.form.sources.includes(source) ? this.form.sources.filter((item) => item !== source) : [...this.form.sources, source];
  }

  toggleOpen(id: string) {
    const next = new Set(this.open());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.open.set(next);
  }

  saveProfile() {
    const form = this.form;
    if (!form || !this.brandId()) return;
    this.busy.set(true);
    this.api
      .saveProfile(this.brandId(), {
        enabled: form.enabled,
        summary: form.summary.trim() || null,
        keywords: parse(form.keywords),
        phrases: parse(form.phrases),
        subreddits: parse(form.subreddits),
        tumblr_tags: parse(form.tumblr_tags),
        exclude: parse(form.exclude),
        countries: parse(form.countries.replace(/\s+/g, ',')).map((code) => (code.toUpperCase() === 'UK' ? 'GB' : code.toUpperCase())),
        sources: form.sources,
        min_score: Number(form.min_score) || 0,
      })
      .subscribe({
        next: (view) => {
          this.busy.set(false);
          this.setView(view);
          this.editing.set(false);
          this.toast.open('Saved. Press Search now, or wait for the next round.', 'OK', { duration: 4000 });
        },
        error: (error: unknown) => this.fail(error),
      });
  }

  suggest() {
    if (!this.form || !this.brandId()) return;
    this.busy.set(true);
    this.api.suggest(this.brandId()).subscribe({
      next: (draft) => {
        this.busy.set(false);
        if (!this.form) return;
        this.form = {
          ...this.form,
          summary: draft.summary || this.form.summary,
          keywords: lines(draft.keywords.length ? draft.keywords : parse(this.form.keywords)),
          phrases: lines(draft.phrases.length ? draft.phrases : parse(this.form.phrases)),
          subreddits: lines(draft.subreddits),
          tumblr_tags: lines(draft.tumblr_tags),
          exclude: lines(draft.exclude.length ? draft.exclude : parse(this.form.exclude)),
        };
        this.toast.open('Suggested. Check the lists, then Save.', 'OK', { duration: 4000 });
      },
      error: (error: unknown) => this.fail(error),
    });
  }

  scan() {
    if (!this.brandId()) return;
    this.scanning.set(true);
    this.api.scan(this.brandId()).subscribe({
      next: (result) => {
        this.scanning.set(false);
        this.setView(result.profile);
        this.reload();
        this.api.settings().subscribe({ next: (row) => this.settings.set(row), error: () => undefined });
        this.lastRun.set(result);
        const note = result.errors.length ? ` Some sites had a problem: ${result.errors[0]}` : '';
        this.toast.open(`Read ${result.found} posts: ${result.requests} people asking, ${result.matched} for this brand, ${result.added} new.${note}`, 'OK', { duration: 10000 });
      },
      error: (error: unknown) => this.fail(error),
    });
  }

  send(p: Prospect) {
    this.busy.set(true);
    this.api.send(p.id).subscribe({
      next: (result) => {
        this.busy.set(false);
        this.openChat(result.lead_id);
      },
      error: (error: unknown) => this.fail(error),
    });
  }

  openChat(leadId: string) {
    void this.router.navigate(['/inbox', leadId]);
  }

  ignore(p: Prospect) {
    this.api.ignore(p.id).subscribe({ next: () => this.reload(), error: (error: unknown) => this.fail(error) });
  }

  restore(p: Prospect) {
    this.api.restore(p.id).subscribe({ next: () => this.reload(), error: (error: unknown) => this.fail(error) });
  }

  saveKeys() {
    this.busy.set(true);
    this.api
      .saveSettings({
        bluesky_handle: this.keys.bluesky_handle.trim() || null,
        bluesky_password: this.keys.bluesky_password || undefined,
        tumblr_key: this.keys.tumblr_key || undefined,
        scan_minutes: Number(this.keys.scan_minutes) || 120,
      })
      .subscribe({
        next: (row) => {
          this.busy.set(false);
          this.setSettings(row);
          this.toast.open('Keys saved.', 'OK', { duration: 3000 });
        },
        error: (error: unknown) => this.fail(error),
      });
  }

  ago(date: string) {
    const hours = Math.max(0, Math.round((Date.now() - new Date(date).getTime()) / 3_600_000));
    if (hours < 1) return 'just now';
    if (hours < 24) return `${hours} h ago`;
    const days = Math.round(hours / 24);
    return `${days} day${days === 1 ? '' : 's'} ago`;
  }
}
