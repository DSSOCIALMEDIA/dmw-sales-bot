import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router } from '@angular/router';
import { errorText } from '../core/auth';
import { BrandFilter } from '../core/brand-filter';
import { ClientRequest, HubApi, RequestPage } from '../core/hub-api';

const SOURCE_ICONS: Record<string, string> = { REDDIT: 'forum', BLUESKY: 'cloud', TUMBLR: 'article', FEED: 'rss_feed', MANUAL: 'content_paste', FORM: 'assignment', EMAIL: 'mail' };
const SOURCE_NAMES: Record<string, string> = { REDDIT: 'Reddit', BLUESKY: 'Bluesky', TUMBLR: 'Tumblr', FEED: 'Feed', MANUAL: 'By hand', FORM: 'Request form', EMAIL: 'Email' };
const STATUS_NAMES: Record<string, string> = { NEW: 'New', CONTACTED: 'Contacted', CHATTING: 'Chatting', WON: 'Won', LOST: 'Lost', IGNORED: 'Ignored' };

/**
 * Phase 19: Client requests. What buyers ask for: the phase 15 radar posts, job feeds, posts pasted by hand
 * and the public "Post your request" form, in one list. The bot matches a listing and drafts the first reply;
 * a person sends it (the bot never writes first to a stranger).
 */
@Component({
  selector: 'app-client-requests-page',
  imports: [DatePipe, FormsModule],
  template: `
    <div class="page-head"><h1>Client requests</h1><p>People asking for what your brands sell. The bot suggests the best listing and a first reply; you send it.</p></div>
    <div class="row wrap hub-toolbar">
        <button class="btn btn-secondary" type="button" (click)="formLinks.set(!formLinks())"><span class="icon" aria-hidden="true">link</span>Request page link</button>
        <button class="btn btn-primary" type="button" (click)="adding.set(!adding())"><span class="icon" aria-hidden="true">add</span>Add by hand</button>
    </div>

    @if (formLinks()) {
      <section class="card hub-panel"><div class="card-body stack">
        <h2>Public "Post your request" pages</h2>
        <p class="muted">Share these links (bio, website, ads). A client fills a short form; it shows here and starts a chat in the inbox.</p>
        @for (b of brands.brands(); track b.id) {
          <div class="row wrap req-link"><strong>{{ b.name }}</strong><code>{{ linkFor(b.id) }}</code><button class="btn btn-ghost btn-small" type="button" (click)="copyText(linkFor(b.id))">Copy</button></div>
        }
      </div></section>
    }

    @if (adding()) {
      <section class="card hub-panel">
        <form class="card-body stack" (ngSubmit)="addManual()">
          <h2>Add a request by hand</h2>
          <div class="form-grid">
            <label class="field"><span>Brand</span><select class="input" name="mb" [(ngModel)]="manual.brand_id">@for (b of brands.brands(); track b.id) { <option [value]="b.id">{{ b.name }}</option> }</select></label>
            <label class="field"><span>Where (site)</span><input class="input" name="mp" placeholder="LinkedIn, Facebook group ..." [(ngModel)]="manual.platform" /></label>
            <label class="field"><span>Who</span><input class="input" name="ma" [(ngModel)]="manual.author" /></label>
            <label class="field"><span>Post link</span><input class="input" name="mu" type="url" [(ngModel)]="manual.url" /></label>
          </div>
          <label class="field"><span>What they wrote</span><textarea class="input" name="mt" rows="4" [(ngModel)]="manual.text"></textarea></label>
          <div class="row"><button class="btn btn-primary" type="submit" [disabled]="busy() || manual.text.trim().length < 5 || !manual.brand_id">Add</button><button class="btn btn-ghost" type="button" (click)="adding.set(false)">Cancel</button></div>
        </form>
      </section>
    }

    <section class="card">
      <div class="card-body row wrap req-filters">
        <select class="input" aria-label="Brand" [(ngModel)]="filters.brand_id" (ngModelChange)="reload()"><option value="">All brands</option>@for (b of brands.brands(); track b.id) { <option [value]="b.id">{{ b.name }}</option> }</select>
        <select class="input" aria-label="Source" [(ngModel)]="filters.source" (ngModelChange)="reload()"><option value="">All sources</option>@for (s of sourceKeys; track s) { <option [value]="s">{{ sourceNames[s] }}</option> }</select>
        <label class="field req-score"><span>Score at least</span><input class="input" type="number" min="0" max="100" [(ngModel)]="filters.min_score" (change)="reload()" /></label>
        <input class="input" aria-label="Country code" placeholder="Country (GB)" maxlength="2" [(ngModel)]="filters.country" (change)="reload()" />
        <input class="input grow" aria-label="Search" placeholder="Search words" [(ngModel)]="filters.q" (keyup.enter)="reload()" />
      </div>
      <div class="tabs" role="tablist">
        <button type="button" role="tab" class="tab" [class.active]="!filters.status" (click)="setStatus('')">All</button>
        @for (s of statusKeys; track s) {
          <button type="button" role="tab" class="tab" [class.active]="filters.status === s" (click)="setStatus(s)">{{ statusNames[s] }} <span class="chip chip-neutral">{{ page()?.counts?.[s] ?? 0 }}</span></button>
        }
      </div>
      <div class="card-body stack">
        @if (filters.min_score >= 90) { <div class="alert alert-warning">A score filter of {{ filters.min_score }} hides almost everything. 40 is a good start.</div> }
        @for (r of page()?.rows ?? []; track r.id) {
          <article class="req-card">
            <div class="row-between wrap">
              <span class="row wrap">
                <span class="hub-icon small" aria-hidden="true"><span class="icon">{{ sourceIcons[r.source] || 'help' }}</span></span>
                <strong>{{ r.author }}</strong>
                <small class="muted">{{ sourceNames[r.source] || r.source }}{{ r.community ? ' · ' + r.community : '' }} · {{ r.posted_at | date: 'short' }}</small>
                @for (c of r.countries; track c) { <span class="chip chip-neutral">{{ c }}</span> }
              </span>
              <span class="row"><span class="chip" [class]="'chip ' + (r.score >= 70 ? 'chip-success' : r.score >= 50 ? 'chip-warning' : 'chip-neutral')">Score {{ r.score }}</span><span class="chip chip-neutral">{{ statusNames[r.status] || r.status }}</span></span>
            </div>
            @if (r.title) { <strong class="req-title">{{ r.title }}</strong> }
            <p class="req-text" [class.open]="expanded().includes(r.id)">{{ r.text }}</p>
            @if (r.text.length > 240) { <button class="btn btn-ghost btn-small req-more" type="button" (click)="expand(r.id)">{{ expanded().includes(r.id) ? 'Less' : 'More' }}</button> }
            <div class="row wrap">
              @if (r.budget_text) { <span class="chip chip-success">Budget {{ r.budget_text }}</span> }
              @if (r.deadline) { <span class="chip chip-neutral">Deadline {{ r.deadline }}</span> }
              @if (r.matched_listing; as m) { <span class="chip req-listing"><span class="icon" aria-hidden="true">sell</span>{{ m.title }}{{ m.price ? ' · ' + m.price : '' }}</span> }
              @if (r.brand; as b) { <span class="chip chip-neutral"><span class="brand-dot" aria-hidden="true" [style.background]="b.color"></span>{{ b.name }}</span> }
            </div>
            @if (r.draft_reply) {
              <div class="req-draft"><small class="muted">Suggested first reply</small><p>{{ r.draft_reply }}</p></div>
            }
            <div class="row wrap">
              @if (r.url) { <a class="btn btn-ghost btn-small" [href]="r.url" target="_blank" rel="noopener noreferrer"><span class="icon" aria-hidden="true">open_in_new</span>Open post</a> }
              @if (r.draft_reply) { <button class="btn btn-secondary btn-small" type="button" (click)="copyText(r.draft_reply)"><span class="icon" aria-hidden="true">content_copy</span>Copy reply</button> }
              @else { <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="match(r)"><span class="icon" aria-hidden="true">auto_awesome</span>Suggest reply</button> }
              @if (r.status === 'NEW') { <button class="btn btn-ghost btn-small" type="button" (click)="status(r, 'CONTACTED')">Mark contacted</button> }
              @if (r.lead_id) { <button class="btn btn-ghost btn-small" type="button" (click)="openChat(r.lead_id)">Open chat</button> }
              @else { <button class="btn btn-ghost btn-small" type="button" [disabled]="busy()" (click)="convert(r)">Convert to lead</button> }
              @if (r.status === 'CHATTING' || r.status === 'CONTACTED') {
                <button class="btn btn-ghost btn-small" type="button" (click)="status(r, 'WON')">Won</button>
                <button class="btn btn-ghost btn-small" type="button" (click)="status(r, 'LOST')">Lost</button>
              }
              @if (r.status !== 'IGNORED') { <button class="btn btn-ghost btn-small" type="button" (click)="status(r, 'IGNORED')">Ignore</button> }
              @else { <button class="btn btn-ghost btn-small" type="button" (click)="status(r, 'NEW')">Back to new</button> }
            </div>
          </article>
        } @empty {
          <p class="muted">No requests here. Feeds and the radar fill this list; you can also add one by hand.</p>
        }
        @if ((page()?.pages ?? 1) > 1) {
          <div class="row"><button class="btn btn-ghost btn-small" type="button" [disabled]="filters.page <= 1" (click)="go(-1)">Previous</button><span class="muted">Page {{ filters.page }} of {{ page()?.pages }}</span><button class="btn btn-ghost btn-small" type="button" [disabled]="filters.page >= (page()?.pages ?? 1)" (click)="go(1)">Next</button></div>
        }
      </div>
    </section>
  `,
})
export class ClientRequestsPage {
  private readonly api = inject(HubApi);
  private readonly toast = inject(MatSnackBar);
  private readonly router = inject(Router);
  readonly brands = inject(BrandFilter);
  readonly page = signal<RequestPage | null>(null);
  readonly busy = signal(false);
  readonly adding = signal(false);
  readonly formLinks = signal(false);
  readonly expanded = signal<string[]>([]);
  readonly sourceIcons = SOURCE_ICONS;
  readonly sourceNames = SOURCE_NAMES;
  readonly sourceKeys = Object.keys(SOURCE_NAMES);
  readonly statusNames = STATUS_NAMES;
  readonly statusKeys = Object.keys(STATUS_NAMES);
  filters = { brand_id: '', source: '', status: 'NEW', min_score: 40, country: '', q: '', page: 1 };
  manual = { brand_id: '', platform: '', author: '', url: '', text: '' };

  constructor() {
    this.brands.ensure();
    this.filters.brand_id = this.brands.selected() || '';
    this.manual.brand_id = this.brands.selected() || '';
    this.reload();
  }

  private fail(error: unknown) {
    this.busy.set(false);
    this.toast.open(errorText(error)[0], 'Close', { duration: 6000 });
  }

  linkFor(brandId: string) {
    return `${location.origin}/request?brand=${brandId}`;
  }

  reload(keepPage = false) {
    if (!keepPage) this.filters.page = 1;
    const query: Record<string, string | number> = { page: this.filters.page, min_score: Number(this.filters.min_score) || 0 };
    if (this.filters.brand_id) query['brand_id'] = this.filters.brand_id;
    if (this.filters.source) query['source'] = this.filters.source;
    if (this.filters.status) query['status'] = this.filters.status;
    if (/^[a-zA-Z]{2}$/.test(this.filters.country)) query['country'] = this.filters.country.toUpperCase();
    if (this.filters.q.trim()) query['q'] = this.filters.q.trim();
    this.api.requests(query).subscribe({ next: (page) => this.page.set(page), error: (e) => this.fail(e) });
  }

  setStatus(status: string) {
    this.filters.status = status;
    this.reload();
  }

  go(step: number) {
    this.filters.page += step;
    this.reload(true);
  }

  expand(id: string) {
    this.expanded.update((all) => (all.includes(id) ? all.filter((x) => x !== id) : [...all, id]));
  }

  match(r: ClientRequest) {
    this.busy.set(true);
    this.api.match(r.id).subscribe({
      next: () => {
        this.busy.set(false);
        this.reload(true);
      },
      error: (e) => this.fail(e),
    });
  }

  status(r: ClientRequest, status: string) {
    this.api.requestStatus(r.id, status).subscribe({ next: () => this.reload(true), error: (e) => this.fail(e) });
  }

  convert(r: ClientRequest) {
    this.busy.set(true);
    this.api.convert(r.id).subscribe({
      next: (result) => {
        this.busy.set(false);
        this.toast.open('Now a chat in the inbox. The bot drafts there; you send it on the site.', 'Open', { duration: 6000 }).onAction().subscribe(() => this.openChat(result.lead_id));
        this.reload(true);
      },
      error: (e) => this.fail(e),
    });
  }

  openChat(leadId: string) {
    void this.router.navigate(['/inbox', leadId]);
  }

  addManual() {
    this.busy.set(true);
    this.api.manualRequest({ brand_id: this.manual.brand_id, text: this.manual.text, url: this.manual.url || undefined, author: this.manual.author || undefined, platform: this.manual.platform || undefined }).subscribe({
      next: () => {
        this.busy.set(false);
        this.adding.set(false);
        this.manual = { ...this.manual, author: '', url: '', text: '' };
        this.filters.status = 'NEW';
        this.reload();
      },
      error: (e) => this.fail(e),
    });
  }

  async copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      this.toast.open('Copied.', 'Close', { duration: 2000 });
    } catch {
      this.toast.open('Copy blocked by the browser. Select the text and copy it.', 'Close', { duration: 4000 });
    }
  }
}
