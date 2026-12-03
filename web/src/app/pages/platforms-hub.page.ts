import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { RouterLink } from '@angular/router';
import { Observable } from 'rxjs';
import { AuthService, errorText } from '../core/auth';
import { BrandFilter } from '../core/brand-filter';
import { ABILITY_LABELS, CatalogEntry, Connector, ConnectorInput, HubApi, MODE_LABELS, Mode, ReplyDraft, TestResult } from '../core/hub-api';

interface Wizard {
  entry: CatalogEntry;
  editing: Connector | null;
  step: 1 | 2 | 3;
  name: string;
  brand_id: string;
  mode: Mode;
  secret: string;
  channel_id: string;
  host: string;
  port: number;
  user: string;
  folder: string;
  sender_filter: string;
  feed_url: string;
  keywords: string;
  exclude: string;
  min_score: number;
  open_url: string;
  result: TestResult | null;
}

interface Paste {
  connector: Connector;
  name: string;
  handle: string;
  text: string;
  open_url: string;
  from: string;
  subject: string;
}

const MAIL_SERVERS: Record<string, string> = { 'gmail.com': 'imap.gmail.com', 'googlemail.com': 'imap.gmail.com', 'outlook.com': 'outlook.office365.com', 'hotmail.com': 'outlook.office365.com', 'yahoo.com': 'imap.mail.yahoo.com' };

/**
 * Phase 18: Platforms. Every place clients write from, with what the bot may do there (its mode).
 * Telegram answers by itself; mailboxes and hand-only sites give a draft to send; feeds fill Client requests.
 */
@Component({
  selector: 'app-platforms-hub-page',
  imports: [DatePipe, FormsModule, RouterLink],
  template: `
    <div class="page-head">
      <h1>Platforms</h1>
      <p>Every place your clients write from. The mode says what the bot may do there. Some sites (LinkedIn, Fiverr, Behance) do not allow bots: there the bot writes the answer and you send it.</p>
    </div>

    <section class="card">
      <div class="card-header"><div><h2>Connected</h2><p>{{ connectors().length }} platforms</p></div></div>
      <div class="hub-rows">
        @for (c of connectors(); track c.id) {
          <div class="hub-row" [class.off]="!c.enabled || c.mode === 'OFF'">
            <span class="hub-icon" aria-hidden="true"><span class="icon">{{ c.icon }}</span></span>
            <div class="hub-main">
              <div class="row wrap hub-title">
                <strong>{{ c.name }}</strong>
                @if (c.brand; as b) { <span class="chip chip-neutral"><span class="brand-dot" aria-hidden="true" [style.background]="b.color"></span>{{ b.name }}</span> } @else { <span class="chip chip-neutral">Every brand</span> }
                @for (a of c.abilities; track a) { <span class="chip hub-ability">{{ abilities[a] || a }}</span> }
              </div>
              <small class="muted">
                {{ modeLabel(c.mode) }}
                @if (c.config.bot_username) { · Bot &#64;{{ c.config.bot_username }} }
                @if (c.last_in_at) { · Last message {{ c.last_in_at | date: 'short' }} }
                @if (c.last_check_at) { · Checked {{ c.last_check_at | date: 'short' }} }
              </small>
              @if (c.last_error) { <small class="hub-error">{{ c.last_error }}</small> }
              @if (tests()[c.id]; as t) { <div class="hub-test" [class.ok]="t.ok" role="status">{{ t.message }}</div> }
            </div>
            <div class="row wrap hub-actions">
              @if (c.source === 'webhook') {
                <a class="btn btn-ghost btn-small" routerLink="/settings">Settings, Channels</a>
              } @else {
                @if (c.drafts_waiting) { <button class="btn btn-secondary btn-small" type="button" (click)="scrollDrafts()"><span class="chip chip-warning">{{ c.drafts_waiting }}</span> waiting</button> }
                @if (c.kind === 'EMAIL' || c.kind === 'MANUAL') { <button class="btn btn-ghost btn-small" type="button" (click)="openPaste(c)"><span class="icon" aria-hidden="true">content_paste</span>{{ c.kind === 'EMAIL' ? 'Paste a mail' : 'Paste a message' }}</button> }
                @if (isAdmin()) {
                  <select class="input input-small" [attr.aria-label]="'Mode of ' + c.name" [ngModel]="c.mode" (ngModelChange)="setMode(c, $event)">
                    @for (m of c.modes; track m) { <option [value]="m">{{ m }}</option> }
                  </select>
                  <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="test(c)">Test</button>
                  <button class="btn btn-ghost btn-small" type="button" (click)="edit(c)">Settings</button>
                }
              }
            </div>
          </div>
        } @empty {
          <p class="muted hub-empty">Nothing yet. Add a platform below.</p>
        }
      </div>
    </section>

    @if (paste(); as p) {
      <section class="card hub-panel">
        <form class="card-body stack" (ngSubmit)="sendPaste(p)">
          <div class="row-between"><h2>{{ p.connector.kind === 'EMAIL' ? 'Paste a mail' : 'Paste a message' }}: {{ p.connector.name }}</h2><button class="btn btn-ghost btn-small" type="button" (click)="paste.set(null)">Close</button></div>
          @if (p.connector.kind === 'EMAIL') {
            <div class="form-grid">
              <label class="field"><span>From</span><input class="input" name="pfrom" placeholder="Fiverr <noreply@fiverr.com>" [(ngModel)]="p.from" /></label>
              <label class="field"><span>Subject</span><input class="input" name="psub" [(ngModel)]="p.subject" /></label>
            </div>
            <label class="field"><span>Mail text</span><textarea class="input" name="ptext" rows="6" [(ngModel)]="p.text"></textarea></label>
          } @else {
            <div class="form-grid">
              <label class="field"><span>Client name</span><input class="input" name="pname" [(ngModel)]="p.name" /></label>
              <label class="field"><span>Their user name (optional)</span><input class="input" name="phandle" [(ngModel)]="p.handle" /></label>
              <label class="field"><span>Link to the chat (optional)</span><input class="input" name="purl" type="url" [(ngModel)]="p.open_url" /></label>
            </div>
            <label class="field"><span>What they wrote</span><textarea class="input" name="ptext" rows="5" [(ngModel)]="p.text"></textarea></label>
          }
          <div class="row"><button class="btn btn-primary" type="submit" [disabled]="busy()">Make chat and draft</button></div>
        </form>
      </section>
    }

    <section class="card" id="drafts">
      <div class="card-header"><div><h2>Waiting for you</h2><p>Answers the bot wrote. Send them, or copy and send in the platform.</p></div></div>
      <div class="card-body stack">
        @for (d of drafts(); track d.id) {
          <div class="hub-draft">
            <div class="row-between wrap">
              <span class="row wrap"><strong>{{ d.lead.name || d.lead.handle }}</strong><span class="chip chip-neutral">{{ d.connector?.name }}</span>@if (d.stale) { <span class="chip chip-warning">Older than 24 hours</span> }</span>
              <small class="muted">{{ d.created_at | date: 'short' }}</small>
            </div>
            <p class="hub-client">{{ d.client_text }}</p>
            @if (d.error) { <div class="alert alert-warning">{{ d.error }}</div> }
            <label class="field"><span>Reply</span><textarea class="input" rows="3" [name]="'dt' + d.id" [(ngModel)]="d.text"></textarea></label>
            <div class="row wrap">
              @if (d.can_send) {
                <button class="btn btn-primary btn-small" type="button" [disabled]="busy()" (click)="act(d, 'send')"><span class="icon" aria-hidden="true">send</span>Send</button>
              } @else {
                <button class="btn btn-primary btn-small" type="button" [disabled]="busy()" (click)="copyOpen(d)"><span class="icon" aria-hidden="true">content_copy</span>Copy and open {{ platformName(d) }}</button>
              }
              <button class="btn btn-ghost btn-small" type="button" [disabled]="busy()" (click)="act(d, 'regenerate')">Write again</button>
              <button class="btn btn-ghost btn-small" type="button" [disabled]="busy()" (click)="act(d, 'discard')">Discard</button>
            </div>
          </div>
        } @empty {
          <p class="muted">Nothing waiting.</p>
        }
      </div>
    </section>

    @if (wizard(); as w) {
      <section class="card hub-panel" id="wizard">
        <form class="card-body stack" (ngSubmit)="next(w)">
          <div class="row-between"><h2><span class="icon" aria-hidden="true">{{ w.entry.icon }}</span> {{ w.editing ? 'Settings: ' + w.editing.name : 'Add ' + w.entry.title }}</h2><button class="btn btn-ghost btn-small" type="button" (click)="wizard.set(null)">Close</button></div>
          <ol class="hub-steps"><li [class.on]="w.step === 1">Brand and mode</li><li [class.on]="w.step === 2">Details</li><li [class.on]="w.step === 3">Test</li></ol>
          <p class="hub-note"><span class="icon" aria-hidden="true">info</span>{{ w.entry.note }}</p>
          @switch (w.step) {
            @case (1) {
              <div class="form-grid">
                <label class="field"><span>Name</span><input class="input" name="wname" maxlength="60" [(ngModel)]="w.name" /></label>
                <label class="field"><span>Brand</span>
                  <select class="input" name="wbrand" [(ngModel)]="w.brand_id"><option value="">Every brand</option>@for (b of brands.brands(); track b.id) { <option [value]="b.id">{{ b.name }}</option> }</select></label>
              </div>
              <fieldset class="hub-modes"><legend>Mode</legend>
                @for (m of w.entry.modes; track m) {
                  <label class="check-chip" [class.on]="w.mode === m"><input type="radio" name="wmode" [value]="m" [(ngModel)]="w.mode" />{{ m }}: {{ modeLabel(m) }}</label>
                }
              </fieldset>
            }
            @case (2) {
              @switch (w.entry.kind) {
                @case ('TELEGRAM') {
                  <ol class="hub-help"><li>In Telegram open <strong>&#64;BotFather</strong>, send <code>/newbot</code>, choose a name.</li><li>BotFather gives a token. Paste it here (never in a chat).</li><li>Optional: make a channel, add the bot as admin, and write its name (&#64;yourchannel) to post listings there.</li></ol>
                  <div class="form-grid">
                    <label class="field"><span>Bot token {{ w.editing?.has_secret ? '(saved, leave empty to keep)' : '' }}</span><input class="input" name="wtoken" type="password" autocomplete="new-password" [(ngModel)]="w.secret" /></label>
                    <label class="field"><span>Channel for listings (optional)</span><input class="input" name="wchan" placeholder="@yourchannel" [(ngModel)]="w.channel_id" /></label>
                  </div>
                }
                @case ('EMAIL') {
                  <ol class="hub-help"><li>Gmail: turn on 2-step verification, then make an <strong>app password</strong> (Google account, Security, App passwords).</li><li>Messages from {{ w.sender_filter || 'anyone' }} become chats. The bot drafts, you reply in the platform.</li></ol>
                  <div class="form-grid">
                    <label class="field"><span>Email address</span><input class="input" name="wuser" type="email" autocomplete="off" [(ngModel)]="w.user" (blur)="guessServer(w)" /></label>
                    <label class="field"><span>Password {{ w.editing?.has_secret ? '(saved, leave empty to keep)' : '(app password)' }}</span><input class="input" name="wpass" type="password" autocomplete="new-password" [(ngModel)]="w.secret" /></label>
                    <label class="field"><span>Mail server (IMAP)</span><input class="input" name="whost" placeholder="imap.gmail.com" [(ngModel)]="w.host" /></label>
                    <label class="field"><span>Port</span><input class="input" name="wport" type="number" [(ngModel)]="w.port" /></label>
                    <label class="field"><span>Only mails from</span><input class="input" name="wfilter" placeholder="fiverr.com, behance.net" [(ngModel)]="w.sender_filter" /></label>
                    <label class="field"><span>Folder</span><input class="input" name="wfolder" [(ngModel)]="w.folder" /></label>
                  </div>
                }
                @case ('FEED') {
                  <div class="form-grid">
                    <label class="field"><span>Feed address (RSS or Atom)</span><input class="input" name="wfeed" type="url" placeholder="https://..." [(ngModel)]="w.feed_url" /></label>
                    <label class="field"><span>Lowest score</span><input class="input" name="wmin" type="number" min="0" max="100" [(ngModel)]="w.min_score" /></label>
                  </div>
                  <label class="field"><span>Words to look for, comma between (empty: the brand's radar words)</span><input class="input" name="wkw" placeholder="logo, branding, website" [(ngModel)]="w.keywords" /></label>
                  <label class="field"><span>Skip posts with</span><input class="input" name="wex" placeholder="unpaid, internship" [(ngModel)]="w.exclude" /></label>
                }
                @default {
                  <label class="field"><span>Where you reply (link)</span><input class="input" name="wopen" type="url" [(ngModel)]="w.open_url" /></label>
                  <p class="muted">Nothing to log in to. When a client writes there, use "Paste a message".</p>
                }
              }
            }
            @case (3) {
              @if (w.result; as t) { <div class="hub-test big" [class.ok]="t.ok" role="status"><span class="icon" aria-hidden="true">{{ t.ok ? 'check_circle' : 'error' }}</span>{{ t.message }}</div> }
              @else { <p class="muted">Saved.</p> }
            }
          }
          <div class="row">
            @if (w.step === 2) { <button class="btn btn-ghost" type="button" (click)="back(w)">Back</button> }
            @if (w.step < 3) { <button class="btn btn-primary" type="submit" [disabled]="busy()">{{ w.step === 1 ? 'Next' : w.editing ? 'Save and test' : 'Connect and test' }}</button> }
            @else { <button class="btn btn-secondary" type="button" [disabled]="busy()" (click)="retest(w)">Test again</button><button class="btn btn-primary" type="button" (click)="wizard.set(null)">Done</button> }
          </div>
        </form>
      </section>
    }

    @if (isAdmin()) {
      <section class="card">
        <div class="card-header"><div><h2>Add a platform</h2><p>Grey cards cannot be connected yet. The note says why and what to do instead.</p></div></div>
        <div class="hub-grid">
          @for (e of catalog(); track e.slug) {
            <button type="button" class="hub-card" [class.na]="e.kind === 'UNAVAILABLE'" (click)="pick(e)">
              <span class="row"><span class="hub-icon small" aria-hidden="true"><span class="icon">{{ e.icon }}</span></span><strong>{{ e.title }}</strong></span>
              <span class="row wrap">@for (a of e.abilities; track a) { <span class="chip hub-ability">{{ abilities[a] }}</span> }<span class="chip chip-neutral">{{ e.default_mode }}</span></span>
              <small class="muted">{{ e.note }}</small>
              <small class="hub-cta">{{ e.kind === 'UNAVAILABLE' ? 'Not possible yet' : e.page ? 'Open ' + pageName(e.page) : 'Add' }}</small>
            </button>
          }
        </div>
      </section>
    }
  `,
})
export class PlatformsHubPage {
  private readonly api = inject(HubApi);
  private readonly toast = inject(MatSnackBar);
  private readonly auth = inject(AuthService);
  readonly brands = inject(BrandFilter);
  readonly isAdmin = computed(() => this.auth.role() === 'SUPER_ADMIN');
  readonly abilities = ABILITY_LABELS;
  readonly catalog = signal<CatalogEntry[]>([]);
  readonly connectors = signal<Connector[]>([]);
  readonly drafts = signal<ReplyDraft[]>([]);
  readonly tests = signal<Record<string, TestResult>>({});
  readonly wizard = signal<Wizard | null>(null);
  readonly paste = signal<Paste | null>(null);
  readonly busy = signal(false);

  constructor() {
    this.brands.ensure();
    this.api.catalog().subscribe({ next: (rows) => this.catalog.set(rows), error: (e) => this.fail(e) });
    this.load();
  }

  modeLabel(mode: string) {
    return MODE_LABELS[mode] ?? mode;
  }

  pageName(page: string) {
    return ({ '/brands': 'Brands', '/settings': 'Settings', '/interested-people': 'Request radar' } as Record<string, string>)[page] ?? page.slice(1);
  }

  platformName(d: ReplyDraft) {
    return this.catalog().find((e) => e.slug === d.connector?.platform)?.title ?? d.connector?.name ?? '';
  }

  private fail(error: unknown) {
    this.busy.set(false);
    this.toast.open(errorText(error)[0], 'Close', { duration: 6000 });
  }

  load() {
    this.api.connectors().subscribe({ next: (rows) => this.connectors.set(rows), error: (e) => this.fail(e) });
    this.api.drafts().subscribe({ next: (rows) => this.drafts.set(rows), error: (e) => this.fail(e) });
  }

  scrollDrafts() {
    document.getElementById('drafts')?.scrollIntoView({ behavior: 'smooth' });
  }

  private input(c: Connector, mode: Mode): ConnectorInput {
    return { platform: c.platform, name: c.name, brand_id: c.brand_id, mode, enabled: mode !== 'OFF', config: { ...c.config } };
  }

  setMode(c: Connector, mode: Mode) {
    this.api.updateConnector(c.id, this.input(c, mode)).subscribe({
      next: () => {
        this.toast.open(`${c.name}: ${this.modeLabel(mode)}`, 'Close', { duration: 3000 });
        this.load();
      },
      error: (e) => {
        this.fail(e);
        this.load();
      },
    });
  }

  test(c: Connector) {
    this.busy.set(true);
    this.api.test(c.id).subscribe({
      next: (result) => {
        this.busy.set(false);
        this.tests.update((all) => ({ ...all, [c.id]: result }));
        this.load();
      },
      error: (e) => this.fail(e),
    });
  }

  pick(entry: CatalogEntry) {
    if (entry.kind === 'UNAVAILABLE') {
      this.toast.open(entry.note, 'Close', { duration: 8000 });
      return;
    }
    if (entry.page) {
      location.assign(entry.page);
      return;
    }
    this.wizard.set(this.blank(entry, null));
    setTimeout(() => document.getElementById('wizard')?.scrollIntoView({ behavior: 'smooth' }));
  }

  private blank(entry: CatalogEntry, c: Connector | null): Wizard {
    const cfg = c?.config ?? {};
    return {
      entry,
      editing: c,
      step: 1,
      name: c?.name ?? entry.title,
      brand_id: c?.brand_id ?? (this.brands.selected() || ''),
      mode: c?.mode ?? entry.default_mode,
      secret: '',
      channel_id: cfg.channel_id ?? '',
      host: cfg.host ?? '',
      port: cfg.port ?? 993,
      user: cfg.user ?? '',
      folder: cfg.folder ?? 'INBOX',
      sender_filter: cfg.sender_filter ?? entry.sender_filter ?? '',
      feed_url: cfg.feed_url ?? '',
      keywords: (cfg.keywords ?? []).join(', '),
      exclude: (cfg.exclude ?? []).join(', '),
      min_score: cfg.min_score ?? 40,
      open_url: cfg.open_url ?? entry.open_url ?? '',
      result: null,
    };
  }

  edit(c: Connector) {
    const entry = this.catalog().find((e) => e.slug === c.platform);
    if (!entry) return;
    this.wizard.set(this.blank(entry, c));
    setTimeout(() => document.getElementById('wizard')?.scrollIntoView({ behavior: 'smooth' }));
  }

  guessServer(w: Wizard) {
    const domain = w.user.split('@')[1]?.toLowerCase();
    if (domain && !w.host) {
      w.host = MAIL_SERVERS[domain] ?? `imap.${domain}`;
      this.wizard.set({ ...w });
    }
  }

  back(w: Wizard) {
    this.wizard.set({ ...w, step: 1 });
  }

  next(w: Wizard) {
    if (w.step === 1) {
      this.wizard.set({ ...w, step: 2 });
      return;
    }
    const list = (text: string) => text.split(',').map((x) => x.trim()).filter(Boolean);
    const body: ConnectorInput = {
      platform: w.entry.slug,
      name: w.name,
      brand_id: w.brand_id || null,
      mode: w.mode,
      enabled: w.mode !== 'OFF',
      secret: w.secret || null,
      config: {
        channel_id: w.channel_id || null,
        host: w.host || null,
        port: Number(w.port) || 993,
        secure: true,
        user: w.user || null,
        folder: w.folder || null,
        sender_filter: w.sender_filter || null,
        feed_url: w.feed_url || null,
        keywords: list(w.keywords),
        exclude: list(w.exclude),
        min_score: Number(w.min_score) || 0,
        open_url: w.open_url || null,
      },
    };
    this.busy.set(true);
    const done = (id: string, result: TestResult | null) => {
      this.busy.set(false);
      this.wizard.set({ ...w, step: 3, secret: '', result, editing: this.connectors().find((c) => c.id === id) ?? w.editing });
      this.load();
    };
    if (w.editing) {
      const id = w.editing.id;
      this.api.updateConnector(id, body).subscribe({
        next: () => this.api.test(id).subscribe({ next: (result) => done(id, result), error: (e) => this.fail(e) }),
        error: (e) => this.fail(e),
      });
    } else {
      this.api.createConnector(body).subscribe({
        next: (row) => {
          if (row.test) done(row.id, row.test);
          else this.api.test(row.id).subscribe({ next: (result) => done(row.id, result), error: () => done(row.id, null) });
          this.wizard.update((x) => (x ? { ...x, editing: row } : x));
        },
        error: (e) => this.fail(e),
      });
    }
  }

  retest(w: Wizard) {
    if (!w.editing) return;
    this.busy.set(true);
    this.api.test(w.editing.id).subscribe({
      next: (result) => {
        this.busy.set(false);
        this.wizard.set({ ...w, result });
        this.load();
      },
      error: (e) => this.fail(e),
    });
  }

  openPaste(c: Connector) {
    this.paste.set({ connector: c, name: '', handle: '', text: '', open_url: '', from: '', subject: '' });
  }

  sendPaste(p: Paste) {
    this.busy.set(true);
    const call: Observable<{ taken?: boolean; reason?: string; lead_id?: string }> =
      p.connector.kind === 'EMAIL'
        ? this.api.mail(p.connector.id, { from: p.from, subject: p.subject, text: p.text })
        : this.api.paste(p.connector.id, { name: p.name, handle: p.handle || undefined, text: p.text, open_url: p.open_url || undefined });
    call.subscribe({
      next: (result) => {
        this.busy.set(false);
        const skipped = result.taken === false;
        this.toast.open(skipped ? `Skipped: ${result.reason ?? 'not a client message'}` : 'Chat made. The draft is in "Waiting for you".', 'Close', { duration: 5000 });
        if (!skipped) this.paste.set(null);
        this.load();
      },
      error: (e) => this.fail(e),
    });
  }

  act(d: ReplyDraft, action: 'send' | 'discard' | 'regenerate') {
    this.busy.set(true);
    this.api.draftAction(d.id, action, action === 'send' ? d.text : undefined).subscribe({
      next: () => {
        this.busy.set(false);
        if (action === 'send') this.toast.open('Sent.', 'Close', { duration: 3000 });
        this.load();
      },
      error: (e) => this.fail(e),
    });
  }

  async copyOpen(d: ReplyDraft) {
    try {
      await navigator.clipboard.writeText(d.text);
    } catch {
      // Clipboard blocked: the text stays in the box to copy by hand.
    }
    if (d.open_url) window.open(d.open_url, '_blank', 'noopener');
    this.api.draftAction(d.id, 'copied', d.text).subscribe({
      next: () => {
        this.toast.open('Copied. Paste it in the platform and send.', 'Close', { duration: 5000 });
        this.load();
      },
      error: (e) => this.fail(e),
    });
  }
}
