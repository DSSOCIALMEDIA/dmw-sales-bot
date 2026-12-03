import { DatePipe } from '@angular/common';
import { Component, computed, ElementRef, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AuthService, errorText } from '../core/auth';
import { BrandFilter } from '../core/brand-filter';
import { Campaign, CampaignForm, CampaignsApi, productImageUrl } from '../core/campaigns-api';
import { BrandSelect } from '../layout/brand-select';

const EMPTY: CampaignForm = { name: '', brand_id: null, countries: '', website_url: '', keyword: '', notes: '', target_orders: 10, auto_quote: false, active: true };

/**
 * Phase 10: campaigns. Each one has countries, a website the bot sells from, a comment keyword,
 * sample pictures and an order target. The bot never writes first: clients come by comment, ad or message.
 */
@Component({
  selector: 'app-campaigns-page',
  imports: [DatePipe, FormsModule, BrandSelect],
  template: `
    <div class="page-head">
      <div class="row-between">
        <div>
          <h1>Campaigns</h1>
          <p>Choose a country, a website and a keyword. The bot sells from that website, shows your sample pictures and can send the quote and payment link by itself.</p>
        </div>
        <div class="row wrap">
          <app-brand-select (changed)="load()" />
          @if (isAdmin() && !editingId()) { <button class="btn btn-primary" type="button" (click)="startNew()"><span class="icon" aria-hidden="true">add</span>New campaign</button> }
        </div>
      </div>
    </div>

    <div class="stack">
    @if (editingId(); as editing) {
      <section class="card" #formCard tabindex="-1">
        <div class="card-header"><div><h2>{{ editing === 'new' ? 'New campaign' : 'Edit campaign' }}</h2><p>Only the name is needed. Everything else can be added later.</p></div></div>
        <form class="card-body stack" (ngSubmit)="save()">
          <div class="form-grid">
            <label class="field"><span>Name</span><input class="input" name="name" maxlength="80" placeholder="UK pet portraits" [(ngModel)]="form.name" required /></label>
            @if (brands.brands().length > 1) {
              <label class="field"><span>Brand</span>
                <select class="input" name="brand" [(ngModel)]="form.brand_id">
                  <option [ngValue]="null">Every brand</option>
                  @for (b of brands.brands(); track b.id) { <option [ngValue]="b.id">{{ b.name }}</option> }
                </select>
                <small class="muted">The campaign works only for clients of this brand.</small></label>
            }
            <label class="field"><span>Countries</span><input class="input" name="countries" maxlength="200" placeholder="GB, US, PK" [(ngModel)]="form.countries" />
              <small class="muted">2 letter codes with commas. UK works too. Empty means every country.</small></label>
            <label class="field"><span>Website link</span><input class="input" name="website" type="url" maxlength="500" placeholder="https://digitalmaker.world/collections/portraits" [(ngModel)]="form.website_url" />
              <small class="muted">The bot reads this page: text, products, prices and pictures.</small></label>
            <label class="field"><span>Keyword</span><input class="input" name="keyword" maxlength="40" placeholder="PORTRAIT" [(ngModel)]="form.keyword" />
              <small class="muted">A comment or message with this word joins the campaign.</small></label>
            <label class="field"><span>Target orders</span><input class="input" name="target" type="number" min="0" max="100000" [(ngModel)]="form.target_orders" /></label>
          </div>
          <label class="field"><span>Notes for the bot</span><textarea class="input" name="notes" maxlength="2000" rows="3" placeholder="What to sell first, offers, delivery promise..." [(ngModel)]="form.notes"></textarea></label>
          <label class="row"><input type="checkbox" name="auto" [(ngModel)]="form.auto_quote" /> Auto quote: when the brief is complete, the bot sends the quote and payment link by itself (only inside the bot price limit, after a clear design check)</label>
          <label class="row"><input type="checkbox" name="active" [(ngModel)]="form.active" /> Campaign is on</label>
          <div class="row">
            <button class="btn btn-primary" type="submit" [disabled]="busy() || form.name.trim().length < 2">Save</button>
            <button class="btn btn-secondary" type="button" [disabled]="busy()" (click)="editingId.set(null)">Cancel</button>
          </div>
        </form>
      </section>
    }

    <section class="card">
      <div class="card-body stack">
        <h2>How clients reach the bot</h2>
        <p><strong>Comment keyword:</strong> put "Comment {{ exampleKeyword() }} for the price" on a post. Everyone who comments gets a private message from the bot and joins the campaign.</p>
        <p><strong>Ads:</strong> run an Instagram ad with the "Message" button for the campaign countries. The bot answers every chat.</p>
        <p class="muted">The bot never writes first to people who did not contact you. Meta blocks accounts that send messages to strangers.</p>
      </div>
    </section>

    @for (c of campaigns(); track c.id) {
      <section class="card">
        <div class="card-header row-between">
          <div class="stack">
            <div class="row wrap">
              <h2>{{ c.name }}</h2>
              @if (brandOf(c); as b) { <span class="chip brand-chip"><span class="brand-dot" aria-hidden="true" [style.background]="b.color"></span>{{ b.name }}</span> }
              <span class="chip" [class.chip-success]="c.active" [class.chip-neutral]="!c.active">{{ c.active ? 'On' : 'Off' }}</span>
              @if (c.auto_quote) { <span class="chip chip-success">Auto quote</span> }
              <span class="chip">{{ c.countries.length ? c.countries.join(', ') : 'Every country' }}</span>
              @if (c.keyword) { <span class="chip">Keyword {{ c.keyword }}</span> }
            </div>
            @if (c.website_url) { <a class="muted" [href]="c.website_url" target="_blank" rel="noopener">{{ c.website_url }}</a> }
          </div>
          @if (isAdmin()) {
            <div class="row">
              <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="edit(c)">Edit</button>
              <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="remove(c)">Delete</button>
            </div>
          }
        </div>
        <div class="card-body stack">
          <div class="kpi-grid">
            <div class="kpi"><span>Clients</span><strong>{{ c.stats.leads }}</strong><small>joined this campaign</small></div>
            <div class="kpi"><span>Qualified</span><strong>{{ c.stats.qualified }}</strong><small>brief complete</small></div>
            <div class="kpi"><span>Quoted</span><strong>{{ c.stats.quoted }}</strong><small>got a price</small></div>
            <div class="kpi"><span>Orders</span><strong>{{ c.stats.orders }}{{ c.target_orders ? ' / ' + c.target_orders : '' }}</strong><small>{{ revenueText(c) }}</small></div>
          </div>
          @if (c.stats.progress !== null) {
            <div class="meter-row"><span>Target</span><div class="meter" role="progressbar" [attr.aria-valuenow]="c.stats.progress" aria-valuemin="0" aria-valuemax="100"><span [style.width.%]="c.stats.progress"></span></div><span>{{ c.stats.progress }}%</span></div>
          }

          <div class="campaign-block">
            <div class="row-between">
              <h3>Website</h3>
              @if (isAdmin() && c.website_url) { <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="read(c)"><span class="icon" aria-hidden="true">sync</span>Read again</button> }
            </div>
            @if (!c.website_url) {
              <p class="muted">No website yet. Add the link of the page or collection the bot should sell.</p>
            } @else if (c.website_error) {
              <div class="alert alert-danger" role="alert">{{ c.website_error }}</div>
            } @else if (c.website_read_at) {
              <p><strong>{{ c.website.title || 'Page read' }}</strong>{{ c.website.description ? ': ' + c.website.description : '' }}</p>
              <p class="muted">Read {{ c.website_read_at | date: 'short' }}. {{ c.website.products.length }} products found.</p>
              @if (c.website.products.length) {
                <ul class="campaign-products">
                  @for (p of c.website.products.slice(0, 8); track $index) {
                    <li>
                      @if (imageUrl(p.image); as src) { <img [src]="src" alt="" loading="lazy" /> } @else { <span class="campaign-noimg" aria-hidden="true"></span> }
                      <span class="grow">{{ p.title }}</span>
                      @if (p.price) { <strong>{{ p.currency ? p.currency + ' ' : '' }}{{ p.price }}</strong> }
                    </li>
                  }
                </ul>
              }
            }
          </div>

          <div class="campaign-block">
            <div class="row-between">
              <h3>Sample pictures</h3>
              @if (isAdmin() && c.images.length < 8) {
                <label class="btn btn-secondary btn-small file-btn"><span class="icon" aria-hidden="true">upload</span>Add pictures
                  <input type="file" multiple accept="image/jpeg,image/png,image/webp" (change)="upload(c, $any($event.target))" /></label>
              }
            </div>
            <p class="muted">Sent once at the start of the chat, and again when the client asks for samples. Up to 8 pictures, 3 are sent at a time. Without pictures, product pictures from the website are used.</p>
            @if (c.images.length) {
              <div class="campaign-images">
                @for (img of c.images; track img.id) {
                  <figure>
                    <img [src]="img.url" [alt]="img.caption || 'Sample picture'" loading="lazy" />
                    @if (isAdmin()) {
                      <input class="input" [name]="'cap' + img.id" maxlength="200" placeholder="Caption (optional)" [ngModel]="img.caption" (change)="caption(c, img.id, $any($event.target).value)" />
                      <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="removeImage(c, img.id)">Remove</button>
                    } @else if (img.caption) {
                      <figcaption>{{ img.caption }}</figcaption>
                    }
                  </figure>
                }
              </div>
            }
          </div>
          @if (c.notes) { <p class="muted"><strong>Notes for the bot:</strong> {{ c.notes }}</p> }
        </div>
      </section>
    } @empty {
      @if (loaded()) {
        <section class="card"><div class="card-body empty-state"><span class="icon" aria-hidden="true">campaign</span><p>No campaigns yet.{{ isAdmin() ? ' Press New campaign to start.' : '' }}</p></div></section>
      } @else {
        <div class="skeleton"></div>
      }
    }
    </div>
  `,
})
export class CampaignsPage {
  private readonly api = inject(CampaignsApi);
  private readonly toast = inject(MatSnackBar);
  private readonly auth = inject(AuthService);
  readonly brands = inject(BrandFilter);
  private readonly formCard = viewChild<ElementRef<HTMLElement>>('formCard');
  readonly imageUrl = productImageUrl;
  readonly isAdmin = computed(() => this.auth.role() === 'SUPER_ADMIN');
  readonly campaigns = signal<Campaign[]>([]);
  readonly loaded = signal(false);
  readonly busy = signal(false);
  readonly editingId = signal<string | null>(null);
  readonly exampleKeyword = computed(() => this.campaigns().find((c) => c.keyword)?.keyword ?? 'PORTRAIT');
  form: CampaignForm = { ...EMPTY };

  constructor() {
    this.load();
  }

  private fail = (error: unknown) => {
    this.busy.set(false);
    this.loaded.set(true);
    this.toast.open(errorText(error)[0]);
  };

  load() {
    this.api.list(this.brands.selected()).subscribe({
      next: (rows) => {
        this.campaigns.set(rows);
        this.loaded.set(true);
      },
      error: this.fail,
    });
  }

  private replace(row: Campaign) {
    this.campaigns.update((rows) => (rows.some((item) => item.id === row.id) ? rows.map((item) => (item.id === row.id ? row : item)) : [row, ...rows]));
    this.busy.set(false);
  }

  brandOf(c: Campaign) {
    return c.brand_id ? (this.brands.brands().find((b) => b.id === c.brand_id) ?? null) : null;
  }

  /** The form is at the top of the page: bring it into view and put the focus on it. */
  private showForm() {
    setTimeout(() => {
      const card = this.formCard()?.nativeElement;
      if (!card) return;
      card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      card.focus({ preventScroll: true });
    });
  }

  revenueText(c: Campaign) {
    return c.stats.revenue.length ? c.stats.revenue.map((r) => `${r.currency} ${r.amount.toLocaleString('en-US')}`).join(', ') + ' paid' : 'no payments yet';
  }

  startNew() {
    this.form = { ...EMPTY, brand_id: this.brands.selected() || null };
    this.editingId.set('new');
    this.showForm();
  }

  edit(c: Campaign) {
    this.form = {
      name: c.name,
      brand_id: c.brand_id,
      countries: c.countries.join(', '),
      website_url: c.website_url ?? '',
      keyword: c.keyword ?? '',
      notes: c.notes ?? '',
      target_orders: c.target_orders,
      auto_quote: c.auto_quote,
      active: c.active,
    };
    this.editingId.set(c.id);
    this.showForm();
  }

  save() {
    const id = this.editingId();
    if (!id) return;
    this.busy.set(true);
    const body = { ...this.form, target_orders: Math.max(0, Math.round(Number(this.form.target_orders) || 0)) };
    const call = id === 'new' ? this.api.create(body) : this.api.update(id, body);
    call.subscribe({
      next: (row) => {
        this.replace(row);
        this.editingId.set(null);
        this.toast.open(row.website_error ? `Saved. The website could not be read: ${row.website_error}` : 'Campaign saved');
      },
      error: this.fail,
    });
  }

  read(c: Campaign) {
    this.busy.set(true);
    this.api.readWebsite(c.id).subscribe({
      next: (row) => {
        this.replace(row);
        this.toast.open(`Website read: ${row.website.products.length} products found`);
      },
      error: (error: unknown) => {
        this.fail(error);
        this.load();
      },
    });
  }

  upload(c: Campaign, input: HTMLInputElement) {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files.length) return;
    if (files.some((file) => file.size > 5 * 1024 * 1024)) {
      this.toast.open('A picture is too large. The limit is 5 MB each.');
      return;
    }
    if (c.images.length + files.length > 8) {
      this.toast.open(`You can add ${8 - c.images.length} more pictures.`);
      return;
    }
    this.busy.set(true);
    this.api.addImages(c.id, files).subscribe({ next: (row) => this.replace(row), error: this.fail });
  }

  caption(c: Campaign, imageId: string, value: string) {
    this.api.caption(c.id, imageId, value).subscribe({ next: (row) => this.replace(row), error: this.fail });
  }

  removeImage(c: Campaign, imageId: string) {
    this.busy.set(true);
    this.api.removeImage(c.id, imageId).subscribe({ next: (row) => this.replace(row), error: this.fail });
  }

  remove(c: Campaign) {
    if (!confirm(`Delete the campaign ${c.name}? Its clients stay in the inbox.`)) return;
    this.busy.set(true);
    this.api.remove(c.id).subscribe({
      next: () => {
        this.campaigns.update((rows) => rows.filter((item) => item.id !== c.id));
        this.busy.set(false);
      },
      error: this.fail,
    });
  }
}
