import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';
import { debounceTime, Subject } from 'rxjs';
import { AudienceApi, AudienceFilters, AudienceGroup, AudiencePreview, EMPTY_FILTERS, ExportFormat, GROUP_LABELS, SavedAudience } from '../core/audience-api';
import { AuthService, errorText } from '../core/auth';
import { BrandFilter } from '../core/brand-filter';
import { Campaign, CampaignsApi } from '../core/campaigns-api';
import { CHANNELS, STAGES } from '../core/leads-api';

const DAY_CHOICES: { value: number | null; label: string }[] = [
  { value: null, label: 'Any time' },
  { value: 7, label: 'Last 7 days' },
  { value: 30, label: 'Last 30 days' },
  { value: 90, label: 'Last 90 days' },
  { value: 365, label: 'Last year' },
];

/**
 * Phase 14: people who already wrote to you, as lists. Meta Custom Audiences show your ads to these
 * people (and to people like them). The bot never writes to anyone who did not write first.
 */
@Component({
  selector: 'app-audience-page',
  imports: [DatePipe, FormsModule, RouterLink],
  template: `
    <div class="page-head">
      <h1>Audience</h1>
      <p>People who already wrote to your brands. Download a list for Meta ads (Custom Audience), or a list for your team. People who said stop are never included.</p>
    </div>

    <div class="audience-layout">
      <section class="card audience-filters">
        <div class="card-header"><div><h2>Who</h2></div>
          <button class="btn btn-ghost btn-small" type="button" (click)="reset()">Clear</button></div>
        <div class="card-body stack">
          <label class="field"><span>Brand</span>
            <select class="input" name="brand" [ngModel]="filters.brand_id" (ngModelChange)="set('brand_id', $event)">
              <option [ngValue]="null">All brands</option>
              @for (b of brands.brands(); track b.id) { <option [ngValue]="b.id">{{ b.name }}</option> }
            </select></label>
          <div class="field">
            <span>Group</span>
            <div class="group-options" role="radiogroup" aria-label="Group">
              @for (g of groups; track g) {
                <button type="button" role="radio" class="group-option" [attr.aria-checked]="filters.group === g" [class.on]="filters.group === g" (click)="set('group', g)">{{ groupLabels[g] }}</button>
              }
            </div>
          </div>
          <div class="field">
            <span>Channels</span>
            <div class="row wrap">
              @for (c of channelKeys; track c) {
                <label class="check-chip" [class.on]="filters.channels.includes(c)"><input type="checkbox" [checked]="filters.channels.includes(c)" (change)="toggleChannel(c)" />{{ channels[c].label }}</label>
              }
            </div>
            <small class="muted">None ticked: every channel.</small>
          </div>
          <label class="field"><span>Countries</span><input class="input" name="countries" placeholder="PK, GB" [ngModel]="countriesText" (ngModelChange)="setCountries($event)" />
            <small class="muted">2 letter codes with commas. Empty: every country.</small></label>
          <label class="field"><span>Interested in</span><input class="input" name="interest" maxlength="60" placeholder="portrait, hair oil" [ngModel]="filters.interest ?? ''" (ngModelChange)="set('interest', $event.trim() || null)" /></label>
          <label class="field"><span>Campaign</span>
            <select class="input" name="campaign" [ngModel]="filters.campaign_id" (ngModelChange)="set('campaign_id', $event)">
              <option [ngValue]="null">Any</option>
              @for (c of campaigns(); track c.id) { <option [ngValue]="c.id">{{ c.name }}</option> }
            </select></label>
          <label class="field"><span>Wrote to you</span>
            <select class="input" name="days" [ngModel]="filters.active_days" (ngModelChange)="set('active_days', $event)">
              @for (d of days; track d.label) { <option [ngValue]="d.value">{{ d.label }}</option> }
            </select></label>
          <label class="field"><span>Contact</span>
            <select class="input" name="contact" [ngModel]="filters.contact" (ngModelChange)="set('contact', $event)">
              <option value="any">Anyone</option>
              <option value="phone_or_email">Has phone or email</option>
              <option value="phone">Has phone</option>
              <option value="email">Has email</option>
            </select></label>
        </div>
      </section>

      <div class="stack">
        <div class="kpi-grid audience-kpis">
          <div class="kpi"><span>People</span><strong>{{ preview()?.total ?? '...' }}</strong><small>in this list</small></div>
          <div class="kpi kpi-accent"><span>For Meta</span><strong>{{ preview()?.uploadable ?? '...' }}</strong><small>have a phone or email</small></div>
          <div class="kpi"><span>Phone</span><strong>{{ preview()?.with_phone ?? '...' }}</strong><small>numbers</small></div>
          <div class="kpi"><span>Email</span><strong>{{ preview()?.with_email ?? '...' }}</strong><small>addresses</small></div>
          <div class="kpi"><span>Instagram or Facebook only</span><strong>{{ preview()?.social_only ?? '...' }}</strong><small>no phone or email</small></div>
        </div>

        <section class="card">
          <div class="card-body stack">
            <div class="row wrap">
              @if (isAdmin()) {
                <button class="btn btn-primary" type="button" [disabled]="busy() || !preview()?.uploadable" (click)="download('meta_hashed')"><span class="icon" aria-hidden="true">download</span>Download for Meta</button>
                <button class="btn btn-secondary" type="button" [disabled]="busy() || !preview()?.total" (click)="download('team')"><span class="icon" aria-hidden="true">table_view</span>Team list (CSV)</button>
                <button class="btn btn-ghost btn-small" type="button" [disabled]="busy() || !preview()?.uploadable" (click)="download('meta_plain')">Plain Meta file</button>
              } @else {
                <span class="muted">Only the admin can download lists.</span>
              }
            </div>
            <small class="muted">"Download for Meta" makes a file Meta can match: every email, phone and name is locked with SHA-256 (the way Meta asks), so the plain contacts never leave in the file.</small>
            <form class="row wrap" (ngSubmit)="save()">
              <input class="input grow" name="listName" maxlength="80" placeholder="Name this list, such as Noor buyers Lahore" [(ngModel)]="listName" />
              <button class="btn btn-secondary" type="submit" [disabled]="busy() || listName.trim().length < 2"><span class="icon" aria-hidden="true">bookmark_add</span>{{ openId() ? 'Save changes' : 'Save list' }}</button>
              @if (openId()) { <button class="btn btn-ghost" type="button" (click)="closeList()">New list</button> }
            </form>
          </div>
        </section>

        @if (saved().length) {
          <section class="card">
            <div class="card-header"><div><h2>Saved lists</h2><p>Saved filters. People who write later join the list on its next use.</p></div></div>
            <ul class="saved-lists">
              @for (a of saved(); track a.id) {
                <li [class.on]="openId() === a.id">
                  @if (a.brand; as b) { <span class="brand-dot" aria-hidden="true" [style.background]="b.color"></span> }
                  <button class="link-button grow" type="button" (click)="openList(a)"><strong>{{ a.name }}</strong></button>
                  <small class="muted">{{ a.last_count ?? 0 }} people{{ a.last_export_at ? ', downloaded ' + (a.last_export_at | date: 'mediumDate') : '' }}</small>
                  <button class="btn btn-ghost btn-small" type="button" (click)="removeList(a)">Delete</button>
                </li>
              }
            </ul>
          </section>
        }

        <section class="card">
          <div class="card-header"><div><h2>People</h2><p>{{ preview()?.total ? 'The first ' + (preview()!.sample.length) + ' by latest message.' : '' }}</p></div></div>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>Name</th><th>Channel</th><th>Brand</th><th>Interest</th><th>Stage</th><th>Contact</th><th>Last message</th></tr></thead>
              <tbody>
                @for (p of preview()?.sample ?? []; track p.id) {
                  <tr>
                    <td><a [routerLink]="['/inbox', p.id]"><strong>{{ p.name || p.handle || 'Client' }}</strong></a>@if (p.bought) { <span class="chip chip-success">Bought</span> }</td>
                    <td>{{ channels[p.channel]?.label ?? p.channel }}</td>
                    <td>{{ p.brand ?? '' }}</td>
                    <td>{{ p.interest ?? '' }}</td>
                    <td>{{ stages[p.stage] || p.stage }}</td>
                    <td class="contact-icons">
                      <span class="icon" [class.off]="!p.has_phone" [attr.aria-label]="p.has_phone ? 'Has phone' : 'No phone'" [attr.title]="p.has_phone ? 'Has phone' : 'No phone'">call</span>
                      <span class="icon" [class.off]="!p.has_email" [attr.aria-label]="p.has_email ? 'Has email' : 'No email'" [attr.title]="p.has_email ? 'Has email' : 'No email'">mail</span>
                    </td>
                    <td>{{ p.last_message_at | date: 'mediumDate' }}</td>
                  </tr>
                } @empty {
                  <tr><td colspan="7" class="muted">{{ preview() ? 'Nobody matches these filters.' : 'Loading...' }}</td></tr>
                }
              </tbody>
            </table>
          </div>
        </section>

        <section class="card">
          <div class="card-body stack">
            <h2>Use the list in Meta ads</h2>
            <ol class="setup-steps">
              <li>Open Meta Ads Manager, then Audiences, then Create audience, Custom audience, Customer list.</li>
              <li>Upload the file from "Download for Meta". Meta reads the columns email, phone, fn, ln, ct and country by itself.</li>
              <li>Use the audience in an ad with the "Send message" button. People who answer the ad come to the bot.</li>
              <li>For Instagram or Facebook only people ({{ preview()?.social_only ?? 0 }} now): choose Custom audience, Instagram account (or Facebook Page), "People who sent a message to this account". No file is needed.</li>
            </ol>
            <small class="muted">Only use people who contacted you. Meta asks you to have their permission. People who wrote "stop" are left out here by themselves.</small>
          </div>
        </section>
      </div>
    </div>
  `,
})
export class AudiencePage {
  private readonly api = inject(AudienceApi);
  private readonly campaignsApi = inject(CampaignsApi);
  private readonly toast = inject(MatSnackBar);
  private readonly auth = inject(AuthService);
  readonly brands = inject(BrandFilter);
  readonly isAdmin = computed(() => this.auth.role() === 'SUPER_ADMIN');
  readonly channels = CHANNELS as Record<string, { label: string; icon: string }>;
  readonly channelKeys = ['INSTAGRAM', 'MESSENGER', 'WHATSAPP', 'WEBSITE_CHAT', 'WEB_FORM', 'MANUAL'];
  readonly stages = STAGES;
  readonly groups = Object.keys(GROUP_LABELS) as AudienceGroup[];
  readonly groupLabels = GROUP_LABELS;
  readonly days = DAY_CHOICES;
  readonly preview = signal<AudiencePreview | null>(null);
  readonly campaigns = signal<Campaign[]>([]);
  readonly saved = signal<SavedAudience[]>([]);
  readonly busy = signal(false);
  readonly openId = signal<string | null>(null);
  private readonly changed = new Subject<void>();
  filters: AudienceFilters = { ...EMPTY_FILTERS, brand_id: this.brands.selected() || null };
  countriesText = '';
  listName = '';

  constructor() {
    this.brands.ensure();
    this.changed.pipe(debounceTime(350), takeUntilDestroyed()).subscribe(() => this.load());
    this.campaignsApi.list().subscribe({ next: (rows) => this.campaigns.set(rows), error: () => undefined });
    this.loadSaved();
    this.load();
  }

  private load() {
    this.api.preview(this.filters).subscribe({ next: (row) => this.preview.set(row), error: (error: unknown) => this.toast.open(errorText(error)[0]) });
  }

  private loadSaved() {
    this.api.list().subscribe({ next: (rows) => this.saved.set(rows), error: () => undefined });
  }

  set<K extends keyof AudienceFilters>(key: K, value: AudienceFilters[K]) {
    this.filters = { ...this.filters, [key]: value };
    this.changed.next();
  }

  toggleChannel(channel: string) {
    const list = this.filters.channels.includes(channel) ? this.filters.channels.filter((c) => c !== channel) : [...this.filters.channels, channel];
    this.set('channels', list);
  }

  setCountries(text: string) {
    this.countriesText = text;
    const codes = text.split(/[,\s]+/).map((c) => c.trim().toUpperCase()).map((c) => (c === 'UK' ? 'GB' : c)).filter((c) => /^[A-Z]{2}$/.test(c));
    this.set('countries', [...new Set(codes)]);
  }

  reset() {
    this.filters = { ...EMPTY_FILTERS };
    this.countriesText = '';
    this.openId.set(null);
    this.listName = '';
    this.load();
  }

  openList(a: SavedAudience) {
    this.filters = { ...EMPTY_FILTERS, ...a.filters };
    this.countriesText = a.filters.countries.join(', ');
    this.listName = a.name;
    this.openId.set(a.id);
    this.load();
  }

  closeList() {
    this.openId.set(null);
    this.listName = '';
  }

  save() {
    this.busy.set(true);
    this.api.save(this.listName.trim(), this.filters, this.openId() ?? undefined).subscribe({
      next: (row) => {
        this.busy.set(false);
        this.openId.set(row.id);
        this.toast.open(`Saved: ${row.last_count ?? 0} people`);
        this.loadSaved();
      },
      error: (error: unknown) => {
        this.busy.set(false);
        this.toast.open(errorText(error)[0]);
      },
    });
  }

  removeList(a: SavedAudience) {
    if (!confirm(`Delete the list ${a.name}? The people stay in the inbox.`)) return;
    this.api.remove(a.id).subscribe({
      next: () => {
        if (this.openId() === a.id) this.closeList();
        this.loadSaved();
      },
      error: (error: unknown) => this.toast.open(errorText(error)[0]),
    });
  }

  download(format: ExportFormat) {
    this.busy.set(true);
    this.api.download(this.filters, format, this.openId() ?? undefined).subscribe({
      next: (response) => {
        this.busy.set(false);
        const blob = response.body;
        if (!blob) return;
        const count = response.headers.get('X-People-Count') ?? '';
        const name = (this.listName.trim() || (format === 'team' ? 'interested-people' : 'meta-audience')).replace(/[^\w-]+/g, '-').toLowerCase();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${name}${format === 'meta_hashed' ? '-hashed' : ''}.csv`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        this.toast.open(`Downloaded ${count} people`);
        if (this.openId()) this.loadSaved();
      },
      error: (error: unknown) => {
        this.busy.set(false);
        this.toast.open(errorText(error)[0]);
      },
    });
  }
}
