import { DatePipe } from '@angular/common';
import { Component, ElementRef, HostListener, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { errorText } from '../core/auth';
import { BrandFilter } from '../core/brand-filter';
import { AccountForm, Brand, BrandAccount, BrandForm, BrandsApi, ConnectSettings, LANGUAGE_LABELS, SELLS_LABELS, TONE_LABELS } from '../core/brands-api';
import { Campaign, CampaignsApi } from '../core/campaigns-api';
import { StaffUser } from '../core/models';
import { SettingsApi } from '../core/settings-api';

const COLORS = ['#0EA5E9', '#6366F1', '#EC4899', '#F59E0B', '#10B981', '#EF4444', '#8B5CF6', '#14B8A6'];
const EMPTY_BRAND: BrandForm = { name: '', color: COLORS[0], website_url: '', bot_notes: '', active: true, sells: 'ART', tone: 'friendly', reply_language: 'auto', greeting: '', order_fields: '' };
const ORDER_FIELDS_HINT = 'product, quantity, size or colour if it matters, full name, phone number, city and delivery address';
const EMPTY_ACCOUNT: AccountForm = { channel: 'INSTAGRAM', label: '', external_id: '', access_token: '', campaign_id: null, seller_id: null };

/**
 * Phase 11: brands and their accounts. Every brand can have many Instagram accounts and
 * Facebook Pages. Each client is answered from the account they wrote to, all at the same time.
 */
@Component({
  selector: 'app-brands-page',
  imports: [DatePipe, FormsModule],
  template: `
    <div class="page-head">
      <div class="row-between">
        <div>
          <h1>Brands</h1>
          <p>Add a brand, then connect its Instagram accounts and Facebook Pages. The bot answers every client from the account they wrote to.</p>
        </div>
        @if (!editingId()) { <button class="btn btn-primary" type="button" (click)="startNew()"><span class="icon" aria-hidden="true">add</span>New brand</button> }
      </div>
    </div>

    <div class="stack">
      @if (editingId(); as editing) {
        <section class="card" #formCard tabindex="-1">
          <div class="card-header"><div><h2>{{ editing === 'new' ? 'New brand' : 'Edit brand' }}</h2><p>The bot uses the name, website and notes when it talks to clients of this brand.</p></div></div>
          <form class="card-body stack" (ngSubmit)="saveBrand()">
            <div class="form-grid">
              <label class="field"><span>Name</span><input class="input" name="name" maxlength="80" placeholder="Digital Maker World" [(ngModel)]="brandForm.name" required /></label>
              <label class="field"><span>Website</span><input class="input" name="website" type="url" maxlength="500" placeholder="https://digitalmaker.world" [(ngModel)]="brandForm.website_url" /></label>
            </div>
            <div class="field">
              <span>Colour</span>
              <div class="row wrap brand-colors" role="radiogroup" aria-label="Colour">
                @for (c of colors; track c) {
                  <button type="button" class="brand-swatch" role="radio" [attr.aria-checked]="brandForm.color === c" [attr.aria-label]="c" [style.background]="c" [class.on]="brandForm.color === c" (click)="brandForm.color = c"></button>
                }
                <input class="brand-color-input" type="color" name="color" aria-label="Other colour" [(ngModel)]="brandForm.color" />
              </div>
            </div>
            <fieldset class="brain-box stack">
              <legend>Bot brain</legend>
              <div class="field">
                <span>What does this brand sell?</span>
                <div class="sell-options" role="radiogroup" aria-label="What does this brand sell?">
                  <label class="sell-option" [class.on]="brandForm.sells === 'ART'">
                    <input type="radio" name="sells" value="ART" [(ngModel)]="brandForm.sells" />
                    <span class="icon" aria-hidden="true">palette</span>
                    <strong>Custom artwork</strong>
                    <small>The full commission flow: brief, reference check, quote and payment link.</small>
                  </label>
                  <label class="sell-option" [class.on]="brandForm.sells === 'GOODS'">
                    <input type="radio" name="sells" value="GOODS" [(ngModel)]="brandForm.sells" />
                    <span class="icon" aria-hidden="true">shopping_bag</span>
                    <strong>Products and services</strong>
                    <small>The bot answers, helps choose, collects the order details and gives the order to your team.</small>
                  </label>
                </div>
              </div>
              <div class="form-grid">
                <label class="field"><span>Tone</span>
                  <select class="input" name="tone" [(ngModel)]="brandForm.tone">
                    @for (t of toneKeys; track t) { <option [value]="t">{{ toneLabels[t] }}</option> }
                  </select></label>
                <label class="field"><span>Reply language</span>
                  <select class="input" name="lang" [(ngModel)]="brandForm.reply_language">
                    @for (l of languageKeys; track l) { <option [value]="l">{{ languageLabels[l] }}</option> }
                  </select></label>
              </div>
              <label class="field"><span>First message (optional)</span><input class="input" name="greeting" maxlength="500" placeholder="Welcome to our shop! Cash on delivery all over Pakistan." [(ngModel)]="brandForm.greeting" />
                <small class="muted">Comes after "Hi, I'm the virtual assistant for {{ brandForm.name || 'your brand' }}." in the first reply.</small></label>
              @if (brandForm.sells === 'GOODS') {
                <label class="field"><span>Details to collect before the order goes to the team</span><input class="input" name="order_fields" maxlength="500" [placeholder]="orderHint" [(ngModel)]="brandForm.order_fields" />
                  <small class="muted">Empty: {{ orderHint }}.</small></label>
              }
              <label class="field"><span>Notes for the bot</span><textarea class="input" name="notes" maxlength="3000" rows="5" placeholder="What you sell, prices, delivery time and charges, payment methods, return rules..." [(ngModel)]="brandForm.bot_notes"></textarea>
                @if (brandForm.sells === 'GOODS') { <small class="muted">The bot only says prices that are written here or in the Knowledge Base.</small> }</label>
            </fieldset>
            <label class="row"><input type="checkbox" name="active" [(ngModel)]="brandForm.active" /> Brand is on (when off, the bot does not answer its accounts)</label>
            <div class="row">
              <button class="btn btn-primary" type="submit" [disabled]="busy() || brandForm.name.trim().length < 2">Save</button>
              <button class="btn btn-secondary" type="button" [disabled]="busy()" (click)="editingId.set(null)">Cancel</button>
            </div>
          </form>
        </section>
      }

      <details class="card connect-setup" [open]="setupOpen()">
        <summary class="card-header"><div><h2>Connect setup</h2><p>Needed once for the "Connect Instagram" button. {{ setupReady() ? 'Ready.' : 'Not finished yet.' }}</p></div>
          <span class="chip" [class.chip-success]="setupReady()" [class.chip-neutral]="!setupReady()">{{ setupReady() ? 'Ready' : 'Setup needed' }}</span></summary>
        <form class="card-body stack" (ngSubmit)="saveSetup()">
          <ol class="setup-steps">
            <li>Open your app on developers.facebook.com, then Instagram, API setup with Facebook login, Unified login configuration.</li>
            <li>Add this address to the Redirect URLs list and save:
              @if (setup()?.redirect_url; as url) {
                <span class="row wrap"><code class="copy-code">{{ url }}</code><button class="btn btn-secondary btn-small" type="button" (click)="copy(url)"><span class="icon" aria-hidden="true">content_copy</span>Copy</button></span>
              } @else {
                <span class="muted">Start the tunnel (ngrok) first, then press Refresh.</span>
              }
            </li>
            <li>Fill in the App ID and the Configuration ID below and press Save.</li>
          </ol>
          <div class="form-grid">
            <label class="field"><span>App ID</span><input class="input" name="app_id" inputmode="numeric" maxlength="40" [(ngModel)]="setupForm.app_id" /></label>
            <label class="field"><span>Configuration ID</span><input class="input" name="config_id" inputmode="numeric" maxlength="40" [(ngModel)]="setupForm.config_id" /></label>
          </div>
          @if (setup() && !setup()!.has_app_secret) { <div class="alert alert-warning" role="status">The app secret is not saved yet. Add it in Settings, Channels, Instagram.</div> }
          <div class="row">
            <button class="btn btn-primary" type="submit" [disabled]="busy() || !setupForm.app_id.trim() || !setupForm.config_id.trim()">Save</button>
            <button class="btn btn-secondary" type="button" [disabled]="busy()" (click)="loadSetup()"><span class="icon" aria-hidden="true">sync</span>Refresh</button>
          </div>
        </form>
      </details>

      @for (b of brands(); track b.id) {
        <section class="card brand-card" [class.paused]="!b.active" [style.--brand]="b.color">
          <div class="card-header row-between">
            <div class="row wrap">
              <span class="brand-dot big" aria-hidden="true" [style.background]="b.color"></span>
              <h2>{{ b.name }}</h2>
              @if (b.is_default) { <span class="chip">Main brand</span> }
              <span class="chip" [class.chip-success]="b.active" [class.chip-neutral]="!b.active">{{ b.active ? 'On' : 'Paused' }}</span>
              <span class="chip chip-neutral"><span class="icon" aria-hidden="true">{{ b.sells === 'GOODS' ? 'shopping_bag' : 'palette' }}</span>{{ sellsLabels[b.sells] }}</span>
            </div>
            <div class="row wrap">
              <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="toggleBrand(b)">{{ b.active ? 'Pause' : 'Turn on' }}</button>
              <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="editBrand(b)">Edit</button>
              @if (!b.is_default) { <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="removeBrand(b)">Delete</button> }
            </div>
          </div>
          <div class="card-body stack">
            <div class="row wrap muted">
              @if (b.website_url) { <a [href]="b.website_url" target="_blank" rel="noopener">{{ b.website_url }}</a> }
              <span>{{ plural(b.clients, 'client') }}</span><span>{{ plural(b.campaigns, 'campaign') }}</span><span>{{ plural(b.accounts.length + b.main_accounts.length, 'account') }}</span><span>{{ plural(b.knowledge, 'knowledge entry') }}</span>
              <span>{{ toneLabels[b.tone] }} tone</span><span>Replies: {{ languageLabels[b.reply_language] }}</span>
            </div>
            <div class="chat-link row wrap">
              <span class="icon" aria-hidden="true">chat</span>
              <span class="muted">Website chat:</span>
              <code class="copy-code">{{ chatLink(b) }}</code>
              <button class="btn btn-secondary btn-small" type="button" (click)="copy(chatLink(b))"><span class="icon" aria-hidden="true">content_copy</span>Copy</button>
              <a class="btn btn-ghost btn-small" [href]="chatLink(b)" target="_blank" rel="noopener"><span class="icon" aria-hidden="true">open_in_new</span>Try it</a>
            </div>
            @if (b.bot_notes) { <p class="muted brand-notes"><strong>Notes for the bot:</strong> {{ b.bot_notes }}</p> }

            <ul class="account-list">
              @for (m of b.main_accounts; track m.channel) {
                <li class="account-row">
                  <span class="icon account-icon" aria-hidden="true">{{ m.channel === 'INSTAGRAM' ? 'photo_camera' : 'forum' }}</span>
                  <div class="grow">
                    <strong>{{ m.channel === 'INSTAGRAM' ? 'Main Instagram' : 'Main Facebook Page' }}</strong>
                    <small class="muted">ID {{ m.external_id }}. Change it in Settings, Channels.</small>
                  </div>
                  <span class="chip" [class.chip-success]="m.enabled" [class.chip-neutral]="!m.enabled">{{ m.enabled ? 'On' : 'Off' }}</span>
                </li>
              }
              @for (a of b.accounts; track a.id) {
                <li class="account-row" [class.off]="!a.enabled">
                  <span class="icon account-icon" aria-hidden="true">{{ a.channel === 'INSTAGRAM' ? 'photo_camera' : 'forum' }}</span>
                  <div class="grow stack-tight">
                    <div class="row wrap">
                      <input class="input account-label" [name]="'label' + a.id" maxlength="60" aria-label="Account name" [ngModel]="a.label" (change)="patch(a, { label: $any($event.target).value })" />
                      @if (a.username) { <span class="muted">&#64;{{ a.username }}</span> }
                      <span class="chip chip-neutral">{{ a.channel === 'INSTAGRAM' ? 'Instagram' : 'Facebook Page' }}</span>
                    </div>
                    <small class="muted">{{ plural(a.clients, 'client') }}. {{ a.last_event_at ? 'Last message ' + (a.last_event_at | date: 'short') : 'No messages yet' }}.</small>
                    @if (a.last_error) { <div class="alert alert-danger" role="alert">{{ a.last_error }}</div> }
                    <div class="row wrap">
                      <label class="field-inline"><span>Campaign</span>
                        <select class="input" [name]="'camp' + a.id" [ngModel]="a.campaign_id" (ngModelChange)="patch(a, { campaign_id: $event })">
                          <option [ngValue]="null">None</option>
                          @for (c of campaignsFor(b); track c.id) { <option [ngValue]="c.id">{{ c.name }}</option> }
                        </select></label>
                      <label class="field-inline"><span>Seller</span>
                        <select class="input" [name]="'seller' + a.id" [ngModel]="a.seller_id" (ngModelChange)="patch(a, { seller_id: $event })">
                          <option [ngValue]="null">Nobody</option>
                          @for (u of sellers(); track u.id) { <option [ngValue]="u.id">{{ u.name }}</option> }
                        </select></label>
                    </div>
                  </div>
                  <div class="account-actions">
                    <label class="switch"><input type="checkbox" [checked]="a.enabled" (change)="patch(a, { enabled: $any($event.target).checked })" /><span>{{ a.enabled ? 'On' : 'Off' }}</span></label>
                    <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="test(a)">Test</button>
                    <button class="btn btn-ghost btn-small" type="button" [disabled]="busy()" (click)="removeAccount(a)">Remove</button>
                  </div>
                </li>
              } @empty {
                @if (!b.main_accounts.length) { <li class="muted account-empty">No accounts yet. Connect the first one below.</li> }
              }
            </ul>

            @if (addingTo() === b.id) {
              <div class="add-account stack">
                <div class="segmented" role="tablist">
                  <button type="button" role="tab" [attr.aria-selected]="addMode() === 'connect'" [class.on]="addMode() === 'connect'" (click)="addMode.set('connect')">Connect with Instagram</button>
                  <button type="button" role="tab" [attr.aria-selected]="addMode() === 'manual'" [class.on]="addMode() === 'manual'" (click)="addMode.set('manual')">ID and token</button>
                </div>
                @if (addMode() === 'connect') {
                  <p class="muted">The account owner logs in to Instagram and allows the app. Until Meta approves the app, the account must be an Instagram tester of the app. The account must be Professional with "Allow access to messages" on.</p>
                  <div class="row wrap">
                    <label class="field-inline grow"><span>Name in the dashboard</span><input class="input" name="connectLabel" maxlength="60" placeholder="Sara" [(ngModel)]="connectLabel" /></label>
                    <button class="btn btn-primary" type="button" [disabled]="busy() || !setupReady()" (click)="connect(b)"><span class="icon" aria-hidden="true">login</span>Connect Instagram</button>
                  </div>
                  @if (!setupReady()) { <small class="muted">Finish Connect setup above first.</small> }
                  @if (waiting()) { <div class="alert alert-info" role="status">Finish the login in the new tab. This list updates when you come back.</div> }
                } @else {
                  <form class="stack" (ngSubmit)="addManual(b)">
                    <div class="form-grid">
                      <label class="field"><span>Type</span>
                        <select class="input" name="channel" [(ngModel)]="accountForm.channel">
                          <option value="INSTAGRAM">Instagram account</option><option value="MESSENGER">Facebook Page</option>
                        </select></label>
                      <label class="field"><span>Name in the dashboard</span><input class="input" name="label" maxlength="60" placeholder="Charms" [(ngModel)]="accountForm.label" required /></label>
                      <label class="field"><span>{{ accountForm.channel === 'INSTAGRAM' ? 'Instagram account ID (a long number)' : 'Page ID (a long number)' }}</span><input class="input" name="meta_account_number" inputmode="numeric" autocomplete="off" data-lpignore="true" data-1p-ignore pattern="[0-9]*" maxlength="40" placeholder="17841400000000000" [(ngModel)]="accountForm.external_id" required />
                        <small class="muted">Not an email. Find it in the Meta app, Instagram API setup.</small></label>
                      <label class="field"><span>Access token</span><input class="input" name="meta_access_token" type="password" autocomplete="new-password" data-lpignore="true" data-1p-ignore maxlength="2000" placeholder="EAA..." [(ngModel)]="accountForm.access_token" required />
                        <small class="muted">Stored encrypted. Never paste it in a chat.</small></label>
                    </div>
                    <div class="row">
                      <button class="btn btn-primary" type="submit" [disabled]="busy() || !accountForm.label.trim() || !accountForm.external_id.trim() || !accountForm.access_token.trim()">Add account</button>
                    </div>
                  </form>
                }
                <button class="btn btn-ghost btn-small" type="button" (click)="addingTo.set(null)">Close</button>
              </div>
            } @else {
              <div class="row"><button class="btn btn-secondary" type="button" (click)="startAdd(b)"><span class="icon" aria-hidden="true">add_link</span>Add account</button></div>
            }
          </div>
        </section>
      } @empty {
        @if (loaded()) {
          <section class="card"><div class="card-body empty-state"><span class="icon" aria-hidden="true">storefront</span><p>No brands yet.</p></div></section>
        } @else {
          <div class="skeleton"></div>
        }
      }
    </div>
  `,
})
export class BrandsPage {
  private readonly api = inject(BrandsApi);
  private readonly campaignsApi = inject(CampaignsApi);
  private readonly settings = inject(SettingsApi);
  private readonly toast = inject(MatSnackBar);
  private readonly filter = inject(BrandFilter);
  private readonly formCard = viewChild<ElementRef<HTMLElement>>('formCard');

  readonly colors = COLORS;
  readonly sellsLabels = SELLS_LABELS;
  readonly toneLabels = TONE_LABELS;
  readonly languageLabels = LANGUAGE_LABELS;
  readonly toneKeys = Object.keys(TONE_LABELS) as (keyof typeof TONE_LABELS)[];
  readonly languageKeys = Object.keys(LANGUAGE_LABELS) as (keyof typeof LANGUAGE_LABELS)[];
  readonly orderHint = ORDER_FIELDS_HINT;
  readonly brands = signal<Brand[]>([]);
  readonly campaigns = signal<Campaign[]>([]);
  readonly sellers = signal<StaffUser[]>([]);
  readonly setup = signal<ConnectSettings | null>(null);
  readonly loaded = signal(false);
  readonly busy = signal(false);
  readonly editingId = signal<string | null>(null);
  readonly addingTo = signal<string | null>(null);
  readonly addMode = signal<'connect' | 'manual'>('connect');
  readonly waiting = signal(false);
  readonly setupOpen = signal(false);

  brandForm: BrandForm = { ...EMPTY_BRAND };
  accountForm: AccountForm = { ...EMPTY_ACCOUNT };
  setupForm = { app_id: '', config_id: '' };
  connectLabel = '';

  constructor() {
    this.load();
    this.loadSetup();
    this.campaignsApi.list().subscribe({ next: (rows) => this.campaigns.set(rows), error: () => undefined });
    this.settings.users().subscribe({
      next: (rows) => this.sellers.set(rows.filter((u) => u.is_active && (u.role === 'SELLER' || u.role === 'SUPER_ADMIN'))),
      error: () => undefined,
    });
  }

  /** After the Instagram login in another tab, the list updates when the admin comes back. */
  @HostListener('window:focus')
  onFocus() {
    if (!this.waiting()) return;
    this.waiting.set(false);
    this.load();
  }

  private fail = (error: unknown) => {
    this.busy.set(false);
    this.loaded.set(true);
    this.toast.open(errorText(error)[0]);
  };

  private load() {
    this.api.list().subscribe({
      next: (rows) => {
        this.brands.set(rows);
        this.filter.brands.set(rows);
        this.loaded.set(true);
        this.busy.set(false);
      },
      error: this.fail,
    });
  }

  loadSetup() {
    this.api.connectSettings().subscribe({
      next: (row) => {
        this.setup.set(row);
        this.setupForm = { app_id: row.app_id, config_id: row.config_id };
        this.setupOpen.set(!this.setupReadyFor(row));
      },
      error: () => undefined,
    });
  }

  private setupReadyFor(row: ConnectSettings | null) {
    return Boolean(row?.app_id && row.config_id && row.has_app_secret && row.redirect_url);
  }

  setupReady() {
    return this.setupReadyFor(this.setup());
  }

  plural(n: number, word: string) {
    return `${n} ${word}${n === 1 ? '' : 's'}`;
  }

  campaignsFor(b: Brand) {
    return this.campaigns().filter((c) => !c.brand_id || c.brand_id === b.id);
  }

  copy(text: string) {
    navigator.clipboard?.writeText(text).then(
      () => this.toast.open('Copied'),
      () => this.toast.open('Select the address and copy it by hand.'),
    );
  }

  private showForm() {
    setTimeout(() => {
      const card = this.formCard()?.nativeElement;
      if (!card) return;
      card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      card.focus({ preventScroll: true });
    });
  }

  startNew() {
    this.brandForm = { ...EMPTY_BRAND, color: COLORS[this.brands().length % COLORS.length] };
    this.editingId.set('new');
    this.showForm();
  }

  private formOf(b: Brand): BrandForm {
    return {
      name: b.name,
      color: b.color,
      website_url: b.website_url ?? '',
      bot_notes: b.bot_notes ?? '',
      active: b.active,
      sells: b.sells,
      tone: b.tone,
      reply_language: b.reply_language,
      greeting: b.greeting ?? '',
      order_fields: b.order_fields ?? '',
    };
  }

  /** Phase 12: the public chat page of this brand, on the tunnel address when it is running. */
  chatLink(b: Brand) {
    const base = this.setup()?.redirect_url?.replace(/\/api\/public\/meta\/connect$/, '') || window.location.origin;
    return b.is_default ? `${base}/chat` : `${base}/chat?brand=${b.id}`;
  }

  editBrand(b: Brand) {
    this.brandForm = this.formOf(b);
    this.editingId.set(b.id);
    this.showForm();
  }

  saveBrand() {
    const id = this.editingId();
    if (!id) return;
    this.busy.set(true);
    const call = id === 'new' ? this.api.create(this.brandForm) : this.api.update(id, this.brandForm);
    call.subscribe({
      next: () => {
        this.editingId.set(null);
        this.toast.open('Brand saved');
        this.load();
      },
      error: this.fail,
    });
  }

  toggleBrand(b: Brand) {
    this.busy.set(true);
    const form: BrandForm = { ...this.formOf(b), active: !b.active };
    this.api.update(b.id, form).subscribe({
      next: () => {
        this.toast.open(form.active ? `${b.name} is on` : `${b.name} is paused. The bot does not answer its accounts.`);
        this.load();
      },
      error: this.fail,
    });
  }

  removeBrand(b: Brand) {
    if (!confirm(`Delete the brand ${b.name}? Its accounts and its Knowledge Base entries are removed. Its clients stay in the inbox.`)) return;
    this.busy.set(true);
    this.api.remove(b.id).subscribe({
      next: () => {
        if (this.filter.selected() === b.id) this.filter.choose('');
        this.toast.open('Brand deleted');
        this.load();
      },
      error: this.fail,
    });
  }

  saveSetup() {
    this.busy.set(true);
    this.api.saveConnectSettings(this.setupForm).subscribe({
      next: (row) => {
        this.setup.set(row);
        this.busy.set(false);
        this.toast.open('Connect setup saved');
      },
      error: this.fail,
    });
  }

  startAdd(b: Brand) {
    this.accountForm = { ...EMPTY_ACCOUNT };
    this.connectLabel = '';
    this.addMode.set(this.setupReady() ? 'connect' : 'manual');
    this.addingTo.set(b.id);
  }

  connect(b: Brand) {
    // Open the tab at once, so the browser does not block it, then send it to the Meta login.
    const tab = window.open('', '_blank');
    this.busy.set(true);
    this.api.connect(b.id, this.connectLabel).subscribe({
      next: ({ url }) => {
        this.busy.set(false);
        if (tab) {
          tab.opener = null;
          tab.location.href = url;
        } else {
          window.location.href = url;
        }
        this.waiting.set(true);
      },
      error: (error: unknown) => {
        tab?.close();
        this.fail(error);
      },
    });
  }

  addManual(b: Brand) {
    this.busy.set(true);
    this.api.addAccount(b.id, { ...this.accountForm, label: this.accountForm.label.trim(), external_id: this.accountForm.external_id.trim(), access_token: this.accountForm.access_token.trim() }).subscribe({
      next: (row) => {
        this.accountForm = { ...EMPTY_ACCOUNT };
        this.addingTo.set(null);
        this.toast.open(row.username ? `Connected @${row.username}` : 'Account connected');
        this.load();
      },
      error: this.fail,
    });
  }

  patch(a: BrandAccount, change: Partial<{ label: string; enabled: boolean; campaign_id: string | null; seller_id: string | null }>) {
    const body = { label: a.label, enabled: a.enabled, campaign_id: a.campaign_id, seller_id: a.seller_id, ...change };
    if (body.label.trim().length < 1) {
      this.toast.open('The account needs a name.');
      this.load();
      return;
    }
    this.busy.set(true);
    this.api.updateAccount(a.id, body).subscribe({
      next: () => {
        if (change.enabled !== undefined) this.toast.open(change.enabled ? `${a.label} is on` : `${a.label} is off. The bot does not answer it.`);
        this.load();
      },
      error: (error: unknown) => {
        this.fail(error);
        this.load();
      },
    });
  }

  test(a: BrandAccount) {
    this.busy.set(true);
    this.api.testAccount(a.id).subscribe({
      next: (row) => {
        this.toast.open(row.username ? `Working: @${row.username}` : 'Working');
        this.load();
      },
      error: (error: unknown) => {
        this.fail(error);
        this.load();
      },
    });
  }

  removeAccount(a: BrandAccount) {
    if (!confirm(`Remove ${a.label}? The bot stops answering it. Its clients stay in the inbox.`)) return;
    this.busy.set(true);
    this.api.removeAccount(a.id).subscribe({
      next: () => {
        this.toast.open('Account removed');
        this.load();
      },
      error: this.fail,
    });
  }
}
