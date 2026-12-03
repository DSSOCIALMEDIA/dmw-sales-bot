import { DatePipe } from '@angular/common';
import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AuthService, errorText } from '../core/auth';
import { BrandFilter } from '../core/brand-filter';
import {
  AskResult,
  ItemChange,
  METHOD_LABELS,
  SECTION_ICONS,
  SITE_SECTIONS,
  SiteBrainApi,
  SiteDetail,
  SiteItem,
  SiteSource,
} from '../core/site-brain-api';

type Tab = 'map' | 'pages' | 'waiting' | 'test';

interface Draft {
  section: string;
  title: string;
  price: string;
  summary: string;
  facts: string;
}

const ORIGIN_LABELS: Record<string, string> = {
  ai: 'Checked by AI',
  page: 'From the page',
  store: 'Shop price',
  person: 'Added by you',
};

/**
 * Phase 17: Website Brain. Paste a website, the bot reads every page (menu, sitemap, WordPress, Shopify,
 * WooCommerce, and JavaScript pages in a browser) and builds a map of sections it answers from.
 */
@Component({
  selector: 'app-website-brain-page',
  imports: [DatePipe, FormsModule],
  template: `
    <div class="page-head">
      <h1>Website Brain</h1>
      <p>Paste a website. The bot reads all its pages, makes a map of sections (services, prices, FAQ ...) and answers clients from it. Every price is checked against the page, and price changes wait for you.</p>
    </div>

    @if (isAdmin()) {
      <section class="card">
        <form class="card-body site-add" (ngSubmit)="add()">
          <label class="field grow"><span>Website address</span>
            <input class="input" name="url" type="url" inputmode="url" placeholder="https://designingsol.com" [(ngModel)]="newUrl" autocomplete="off" /></label>
          <label class="field"><span>Brand</span>
            <select class="input" name="brand" [(ngModel)]="newBrand">
              <option value="">Every brand</option>
              @for (b of brands.brands(); track b.id) { <option [value]="b.id">{{ b.name }}</option> }
            </select></label>
          <button class="btn btn-primary" type="submit" [disabled]="busy() || newUrl.trim().length < 4"><span class="icon" aria-hidden="true">travel_explore</span>Read website</button>
        </form>
      </section>
    }

    <div class="site-layout">
      <section class="card site-list">
        <div class="card-header"><div><h2>Websites</h2><p>{{ sources().length }} added</p></div></div>
        <ul>
          @for (s of sources(); track s.id) {
            <li>
              <button type="button" class="site-pick" [class.on]="openId() === s.id" (click)="open(s.id)">
                <span class="site-host">{{ host(s.url) }}</span>
                <span class="row wrap site-meta">
                  @if (s.brand; as b) { <span class="brand-dot" aria-hidden="true" [style.background]="b.color"></span>{{ b.name }} } @else { Every brand }
                  <span class="chip" [class]="statusClass(s.status)">{{ statusLabel(s.status) }}</span>
                </span>
                <small class="muted">{{ s.item_count ?? 0 }} entries, {{ s.page_count ?? 0 }} pages@if (s.pending_count) {<strong class="site-wait">, {{ s.pending_count }} waiting</strong>}</small>
              </button>
            </li>
          } @empty {
            <li class="muted site-empty">No website yet. Paste one above.</li>
          }
        </ul>
      </section>

      @if (site(); as d) {
        <div class="stack site-main">
          <section class="card">
            <div class="card-body stack">
              <div class="row-between wrap">
                <div class="stack site-title">
                  <a [href]="d.url" target="_blank" rel="noopener noreferrer" class="site-url">{{ d.url }}<span class="icon" aria-hidden="true">open_in_new</span></a>
                  <small class="muted">
                    @if (d.last_read_at) { Read {{ d.last_read_at | date: 'medium' }} } @else { Not read yet }
                    @if (d.auto_refresh && d.next_read_at) { <span>, reads again {{ d.next_read_at | date: 'mediumDate' }}</span> }
                  </small>
                </div>
                <div class="row wrap">
                  <button class="btn btn-secondary" type="button" [disabled]="d.status === 'reading' || busy()" (click)="readAgain(d)"><span class="icon" aria-hidden="true">refresh</span>Read again</button>
                  @if (isAdmin()) {
                    <button class="btn btn-ghost btn-small" type="button" (click)="remove(d)">Delete</button>
                  }
                </div>
              </div>

              @if (d.status === 'reading') {
                <div class="site-progress" role="status"><span class="site-spinner" aria-hidden="true"></span>{{ d.progress || 'Reading' }}...</div>
              }
              @if (d.error) {
                <div class="alert" [class.alert-danger]="d.status === 'failed'" [class.alert-warning]="d.status !== 'failed'">{{ d.error }}</div>
              }

              @if (isAdmin()) {
                <div class="row wrap site-settings">
                  <label class="field"><span>Brand</span>
                    <select class="input" name="siteBrand" [ngModel]="d.brand_id ?? ''" (ngModelChange)="setBrand(d, $event)">
                      <option value="">Every brand</option>
                      @for (b of brands.brands(); track b.id) { <option [value]="b.id">{{ b.name }}</option> }
                    </select></label>
                  <label class="check-chip" [class.on]="d.auto_refresh"><input type="checkbox" [checked]="d.auto_refresh" (change)="setAuto(d, !d.auto_refresh)" />Read again every 7 days</label>
                </div>
              }
            </div>
          </section>

          <div class="kpi-grid site-kpis">
            <div class="kpi"><span>Pages read</span><strong>{{ okPages() }}</strong><small>of {{ d.pages.length }} found</small></div>
            <div class="kpi kpi-accent"><span>Map entries</span><strong>{{ visibleCount() }}</strong><small>the bot uses</small></div>
            <div class="kpi"><span>Waiting for you</span><strong>{{ waiting().length }}</strong><small>changes</small></div>
            <div class="kpi"><span>Thin or failed</span><strong>{{ weakPages() }}</strong><small>pages</small></div>
          </div>

          <section class="card">
            <div class="tabs" role="tablist">
              <button type="button" role="tab" class="tab" [class.active]="tab() === 'map'" [attr.aria-selected]="tab() === 'map'" (click)="tab.set('map')"><span class="icon" aria-hidden="true">account_tree</span>Map</button>
              <button type="button" role="tab" class="tab" [class.active]="tab() === 'pages'" [attr.aria-selected]="tab() === 'pages'" (click)="tab.set('pages')"><span class="icon" aria-hidden="true">description</span>Pages</button>
              <button type="button" role="tab" class="tab" [class.active]="tab() === 'waiting'" [attr.aria-selected]="tab() === 'waiting'" (click)="tab.set('waiting')"><span class="icon" aria-hidden="true">pending_actions</span>Waiting @if (waiting().length) { <span class="chip chip-warning">{{ waiting().length }}</span> }</button>
              <button type="button" role="tab" class="tab" [class.active]="tab() === 'test'" [attr.aria-selected]="tab() === 'test'" (click)="tab.set('test')"><span class="icon" aria-hidden="true">quiz</span>Test the bot</button>
            </div>

            @switch (tab()) {
              @case ('map') {
                <div class="card-body stack">
                  <div class="row wrap">
                    <button type="button" class="check-chip" [class.on]="!sectionFilter()" (click)="sectionFilter.set('')">All {{ d.items.length }}</button>
                    @for (g of groups(); track g.section) {
                      <button type="button" class="check-chip" [class.on]="sectionFilter() === g.section" (click)="sectionFilter.set(g.section)"><span class="icon" aria-hidden="true">{{ icons[g.section] }}</span>{{ g.section }} {{ g.items.length }}</button>
                    }
                    <button class="btn btn-ghost btn-small push-right" type="button" (click)="startNew()"><span class="icon" aria-hidden="true">add</span>Add entry</button>
                  </div>

                  @if (editing() === 'new') {
                    <form class="site-edit" (ngSubmit)="saveNew(d)">
                      <div class="form-grid">
                        <label class="field"><span>Section</span><select class="input" name="nsec" [(ngModel)]="draft.section">@for (s of sections; track s) { <option [value]="s">{{ s }}</option> }</select></label>
                        <label class="field"><span>Name</span><input class="input" name="ntitle" maxlength="120" [(ngModel)]="draft.title" /></label>
                        <label class="field"><span>Price (optional)</span><input class="input" name="nprice" maxlength="60" placeholder="£49" [(ngModel)]="draft.price" /></label>
                      </div>
                      <label class="field"><span>What the bot should know</span><textarea class="input" name="nsum" rows="3" maxlength="1500" [(ngModel)]="draft.summary"></textarea></label>
                      <label class="field"><span>Facts, one per line</span><textarea class="input" name="nfacts" rows="3" [(ngModel)]="draft.facts"></textarea></label>
                      <div class="row"><button class="btn btn-primary btn-small" type="submit" [disabled]="busy() || !draft.title.trim()">Add</button><button class="btn btn-ghost btn-small" type="button" (click)="editing.set(null)">Cancel</button></div>
                    </form>
                  }

                  @for (g of shownGroups(); track g.section) {
                    <div class="site-section">
                      <h3><span class="icon" aria-hidden="true">{{ icons[g.section] }}</span>{{ g.section }} <small class="muted">{{ g.items.length }}</small></h3>
                      <ul class="site-items">
                        @for (it of g.items; track it.id) {
                          <li [class.hidden-item]="it.hidden">
                            @if (editing() === it.id) {
                              <form class="site-edit" (ngSubmit)="saveEdit(it)">
                                <div class="form-grid">
                                  <label class="field"><span>Section</span><select class="input" name="esec" [(ngModel)]="draft.section">@for (s of sections; track s) { <option [value]="s">{{ s }}</option> }</select></label>
                                  <label class="field"><span>Name</span><input class="input" name="etitle" maxlength="120" [(ngModel)]="draft.title" /></label>
                                  <label class="field"><span>Price</span><input class="input" name="eprice" maxlength="60" [(ngModel)]="draft.price" /></label>
                                </div>
                                <label class="field"><span>What the bot should know</span><textarea class="input" name="esum" rows="3" maxlength="1500" [(ngModel)]="draft.summary"></textarea></label>
                                <label class="field"><span>Facts, one per line</span><textarea class="input" name="efacts" rows="3" [(ngModel)]="draft.facts"></textarea></label>
                                <small class="muted">Your changes stay. When the website changes later, the new text waits for you.</small>
                                <div class="row"><button class="btn btn-primary btn-small" type="submit" [disabled]="busy() || !draft.title.trim()">Save</button><button class="btn btn-ghost btn-small" type="button" (click)="editing.set(null)">Cancel</button></div>
                              </form>
                            } @else {
                              <div class="row-between wrap site-item-head">
                                <strong>{{ it.title }}</strong>
                                <span class="row wrap">
                                  @if (it.price) { <span class="chip chip-success">{{ it.price }}</span> }
                                  <span class="chip chip-neutral">{{ originLabel(it) }}</span>
                                  @if (it.hidden) { <span class="chip chip-neutral">Hidden</span> }
                                  @if (it.pending_json) { <span class="chip chip-warning">Change waiting</span> }
                                </span>
                              </div>
                              @if (it.summary) { <p class="site-summary">{{ it.summary }}</p> }
                              @if (it.facts.length) { <ul class="site-facts">@for (f of it.facts; track $index) { <li>{{ f }}</li> }</ul> }
                              <div class="row-between wrap">
                                <a class="muted site-src" [href]="it.source_url" target="_blank" rel="noopener noreferrer">{{ path(it.source_url) }}</a>
                                <span class="row">
                                  <button class="btn btn-ghost btn-small" type="button" (click)="startEdit(it)">Edit</button>
                                  <button class="btn btn-ghost btn-small" type="button" (click)="toggleHidden(it)">{{ it.hidden ? 'Show to bot' : 'Hide from bot' }}</button>
                                  <button class="btn btn-ghost btn-small" type="button" [attr.aria-label]="'Delete ' + it.title" (click)="removeItem(it)"><span class="icon" aria-hidden="true">delete</span></button>
                                </span>
                              </div>
                            }
                          </li>
                        }
                      </ul>
                    </div>
                  } @empty {
                    <p class="muted">{{ d.status === 'reading' ? 'The map appears when the reading ends.' : 'No entries yet. Press Read again.' }}</p>
                  }
                </div>
              }
              @case ('pages') {
                <div class="table-wrap">
                  <table class="table">
                    <thead><tr><th>Page</th><th>Read with</th><th>Words</th><th>Status</th></tr></thead>
                    <tbody>
                      @for (p of d.pages; track p.id) {
                        <tr>
                          <td><a [href]="p.url" target="_blank" rel="noopener noreferrer">{{ p.title || path(p.url) }}</a><br /><small class="muted">{{ path(p.url) }}</small></td>
                          <td>{{ methods[p.method] || p.method }}</td>
                          <td>{{ p.words }}</td>
                          <td><span class="chip" [class]="pageClass(p.status)">{{ pageLabel(p.status) }}</span>@if (p.error) { <br /><small class="muted">{{ p.error }}</small> }</td>
                        </tr>
                      } @empty {
                        <tr><td colspan="4" class="muted">No pages yet.</td></tr>
                      }
                    </tbody>
                  </table>
                </div>
                <div class="card-body"><small class="muted">"Thin" pages have almost no text in the download (they are drawn by JavaScript). The bot opens them in Chrome or Edge on this computer when it can.</small></div>
              }
              @case ('waiting') {
                <div class="card-body stack">
                  @for (it of waiting(); track it.id) {
                    <div class="site-change">
                      <div class="row-between wrap"><strong>{{ it.title }}</strong><span class="chip chip-warning">{{ it.pending_json?.reason === 'price' ? 'Price changed' : 'Your edited entry changed on the website' }}</span></div>
                      <div class="site-compare">
                        <div><small class="muted">Now (the bot uses this)</small>
                          @if (it.price) { <p><strong>{{ it.price }}</strong></p> }
                          <p>{{ it.summary }}</p></div>
                        <div><small class="muted">On the website now</small>
                          @if (it.pending_json?.price) { <p><strong>{{ it.pending_json?.price }}</strong></p> }
                          <p>{{ it.pending_json?.summary }}</p></div>
                      </div>
                      <div class="row"><button class="btn btn-primary btn-small" type="button" [disabled]="busy()" (click)="decide(it, true)">Use the new one</button>
                        <button class="btn btn-ghost btn-small" type="button" [disabled]="busy()" (click)="decide(it, false)">Keep the old one</button></div>
                    </div>
                  } @empty {
                    <p class="muted">Nothing is waiting. When a price changes on the website, it shows here before the bot uses it.</p>
                  }
                </div>
              }
              @case ('test') {
                <div class="card-body stack">
                  <form class="row wrap site-ask" (ngSubmit)="ask(d)">
                    <input class="input grow" name="q" maxlength="300" placeholder="Ask like a client: how much is a logo?" [(ngModel)]="question" />
                    <button class="btn btn-primary" type="submit" [disabled]="busy() || question.trim().length < 2"><span class="icon" aria-hidden="true">send</span>Ask</button>
                  </form>
                  @if (answer(); as a) {
                    @if (a.answer) { <div class="site-answer"><small class="muted">The bot would answer</small><p>{{ a.answer }}</p></div> }
                    @if (a.error) { <div class="alert alert-warning">{{ a.error }}</div> }
                    <small class="muted">{{ a.found.length ? 'What the bot found (' + a.found.length + ')' : 'The bot found nothing for this question. Add an entry with the answer.' }}</small>
                    <ul class="site-found">@for (f of a.found; track $index) { <li><strong>{{ f.title }}</strong><p>{{ f.text }}</p></li> }</ul>
                  }
                </div>
              }
            }
          </section>
        </div>
      } @else if (sources().length) {
        <section class="card"><div class="card-body muted">Choose a website.</div></section>
      }
    </div>
  `,
})
export class WebsiteBrainPage {
  private readonly api = inject(SiteBrainApi);
  private readonly toast = inject(MatSnackBar);
  private readonly auth = inject(AuthService);
  readonly brands = inject(BrandFilter);
  readonly isAdmin = computed(() => this.auth.role() === 'SUPER_ADMIN');
  readonly sections = SITE_SECTIONS;
  readonly icons = SECTION_ICONS;
  readonly methods = METHOD_LABELS;
  readonly sources = signal<SiteSource[]>([]);
  readonly site = signal<SiteDetail | null>(null);
  readonly openId = signal<string | null>(null);
  readonly tab = signal<Tab>('map');
  readonly sectionFilter = signal('');
  readonly editing = signal<string | null>(null);
  readonly busy = signal(false);
  readonly answer = signal<AskResult | null>(null);
  readonly groups = computed(() => {
    const items = this.site()?.items ?? [];
    return SITE_SECTIONS.map((section) => ({ section, items: items.filter((item) => item.section === section) })).filter((group) => group.items.length);
  });
  readonly shownGroups = computed(() => (this.sectionFilter() ? this.groups().filter((group) => group.section === this.sectionFilter()) : this.groups()));
  readonly waiting = computed(() => (this.site()?.items ?? []).filter((item) => item.pending_json));
  readonly okPages = computed(() => (this.site()?.pages ?? []).filter((page) => page.status === 'ok').length);
  readonly weakPages = computed(() => (this.site()?.pages ?? []).filter((page) => page.status === 'thin' || page.status === 'failed').length);
  readonly visibleCount = computed(() => (this.site()?.items ?? []).filter((item) => !item.hidden).length);
  newUrl = '';
  newBrand = '';
  question = '';
  draft: Draft = { section: 'Services', title: '', price: '', summary: '', facts: '' };
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.brands.ensure();
    this.newBrand = this.brands.selected() || '';
    inject(DestroyRef).onDestroy(() => this.stopPolling());
    this.loadList(true);
  }

  host(url: string) {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return url;
    }
  }

  path(url: string) {
    try {
      const parsed = new URL(url);
      return parsed.pathname === '/' ? parsed.hostname : parsed.pathname;
    } catch {
      return url;
    }
  }

  statusLabel(status: string) {
    return { idle: 'Waiting', reading: 'Reading', ready: 'Ready', failed: 'Failed' }[status] ?? status;
  }

  statusClass(status: string) {
    return 'chip ' + ({ ready: 'chip-success', reading: 'chip-warning', failed: 'chip-danger' }[status] ?? 'chip-neutral');
  }

  pageLabel(status: string) {
    return { ok: 'Read', thin: 'Thin', failed: 'Failed', skipped: 'Skipped' }[status] ?? status;
  }

  pageClass(status: string) {
    return 'chip ' + ({ ok: 'chip-success', thin: 'chip-warning', failed: 'chip-danger' }[status] ?? 'chip-neutral');
  }

  originLabel(item: SiteItem) {
    return item.edited && item.origin !== 'person' ? 'Edited by you' : (ORIGIN_LABELS[item.origin] ?? item.origin);
  }

  private fail(error: unknown) {
    this.busy.set(false);
    this.toast.open(errorText(error)[0], 'Close', { duration: 6000 });
  }

  loadList(openFirst = false) {
    this.api.list().subscribe({
      next: (rows) => {
        this.sources.set(rows);
        const keep = this.openId() && rows.some((row) => row.id === this.openId());
        if (!keep && (openFirst || this.openId()) && rows.length) this.open(rows[0].id);
        if (!rows.length) this.site.set(null);
      },
      error: (error) => this.fail(error),
    });
  }

  open(id: string) {
    if (this.openId() !== id) {
      this.answer.set(null);
      this.editing.set(null);
      this.sectionFilter.set('');
    }
    this.openId.set(id);
    this.refresh();
  }

  private refresh() {
    const id = this.openId();
    if (!id) return;
    this.api.detail(id).subscribe({
      next: (detail) => {
        if (detail.id !== this.openId()) return;
        const wasReading = this.site()?.id === detail.id && this.site()?.status === 'reading';
        this.site.set(detail);
        if (detail.status === 'reading') this.startPolling();
        else {
          this.stopPolling();
          if (wasReading) {
            this.loadList();
            this.toast.open(detail.status === 'ready' ? `Done: ${detail.items.length} map entries from ${detail.pages.length} pages.` : 'The website could not be read.', 'Close', { duration: 5000 });
          }
        }
      },
      error: (error) => this.fail(error),
    });
  }

  private startPolling() {
    if (!this.timer) this.timer = setInterval(() => this.refresh(), 2500);
  }

  private stopPolling() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  add() {
    this.busy.set(true);
    this.api.create(this.newUrl.trim(), this.newBrand || null).subscribe({
      next: (detail) => {
        this.busy.set(false);
        this.newUrl = '';
        this.site.set(detail);
        this.openId.set(detail.id);
        this.tab.set('map');
        this.loadList();
        this.startPolling();
      },
      error: (error) => this.fail(error),
    });
  }

  readAgain(site: SiteDetail) {
    this.busy.set(true);
    this.api.read(site.id).subscribe({
      next: () => {
        this.busy.set(false);
        this.site.set({ ...site, status: 'reading', progress: 'Starting', error: null });
        this.startPolling();
      },
      error: (error) => this.fail(error),
    });
  }

  remove(site: SiteDetail) {
    if (!confirm(`Delete ${this.host(site.url)}? The bot forgets everything it learned from it.`)) return;
    this.api.remove(site.id).subscribe({
      next: () => {
        this.openId.set(null);
        this.site.set(null);
        this.loadList(true);
      },
      error: (error) => this.fail(error),
    });
  }

  setBrand(site: SiteDetail, brandId: string) {
    this.api.update(site.id, { brand_id: brandId || null }).subscribe({
      next: (detail) => {
        this.site.set(detail);
        this.loadList();
        this.toast.open('Brand changed. The bot uses this website for that brand now.', 'Close', { duration: 4000 });
      },
      error: (error) => this.fail(error),
    });
  }

  setAuto(site: SiteDetail, on: boolean) {
    this.api.update(site.id, { auto_refresh: on }).subscribe({ next: (detail) => this.site.set(detail), error: (error) => this.fail(error) });
  }

  startNew() {
    this.draft = { section: this.sectionFilter() || 'FAQ', title: '', price: '', summary: '', facts: '' };
    this.editing.set('new');
  }

  startEdit(item: SiteItem) {
    this.draft = { section: item.section, title: item.title, price: item.price ?? '', summary: item.summary, facts: item.facts.join('\n') };
    this.editing.set(item.id);
  }

  private change(): ItemChange {
    return {
      section: this.draft.section,
      title: this.draft.title.trim(),
      price: this.draft.price.trim() || null,
      summary: this.draft.summary.trim(),
      facts: this.draft.facts.split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 12),
    };
  }

  saveNew(site: SiteDetail) {
    this.busy.set(true);
    this.api.addItem(site.id, this.change()).subscribe({
      next: () => {
        this.busy.set(false);
        this.editing.set(null);
        this.refresh();
      },
      error: (error) => this.fail(error),
    });
  }

  saveEdit(item: SiteItem) {
    this.busy.set(true);
    this.api.updateItem(item.id, this.change()).subscribe({ next: (saved) => this.replaceItem(saved), error: (error) => this.fail(error) });
  }

  toggleHidden(item: SiteItem) {
    this.api.updateItem(item.id, { hidden: !item.hidden }).subscribe({ next: (saved) => this.replaceItem(saved), error: (error) => this.fail(error) });
  }

  removeItem(item: SiteItem) {
    if (!confirm(`Delete "${item.title}"? It comes back on the next reading if it is still on the website. Use Hide to keep it out for good.`)) return;
    this.api.removeItem(item.id).subscribe({ next: () => this.refresh(), error: (error) => this.fail(error) });
  }

  decide(item: SiteItem, accept: boolean) {
    this.busy.set(true);
    this.api.decide(item.id, accept).subscribe({
      next: (saved) => {
        this.replaceItem(saved);
        this.loadList();
      },
      error: (error) => this.fail(error),
    });
  }

  private replaceItem(saved: SiteItem) {
    this.busy.set(false);
    this.editing.set(null);
    this.site.update((detail) => (detail ? { ...detail, items: detail.items.map((item) => (item.id === saved.id ? saved : item)) } : detail));
  }

  ask(site: SiteDetail) {
    this.busy.set(true);
    this.api.ask(site.id, this.question.trim()).subscribe({
      next: (result) => {
        this.busy.set(false);
        this.answer.set(result);
      },
      error: (error) => this.fail(error),
    });
  }
}
