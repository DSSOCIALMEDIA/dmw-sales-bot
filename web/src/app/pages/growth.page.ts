import { DatePipe } from '@angular/common';
import { Component, computed, ElementRef, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { RouterLink } from '@angular/router';
import { AuthService, errorText } from '../core/auth';
import {
  CartRow,
  drawMockup,
  GrowthApi,
  GrowthStats,
  MONTHS,
  Occasion,
  PrintArea,
  PrintCleared,
  Referral,
  ShopifyProductInfo,
  ShopProduct,
} from '../core/growth-api';

type Tab = 'overview' | 'products' | 'referrals' | 'occasions' | 'carts' | 'prints';

/** PDF Phase 2: merch and prints, referral codes, occasion reminders and cart reminders in one place. */
@Component({
  selector: 'app-growth-page',
  imports: [DatePipe, FormsModule, RouterLink],
  template: `
    <div class="page-head">
      <h1>Growth</h1>
      <p>Merch and prints on delivered art, referral codes, occasion reminders and cart reminders. Prices always come from Shopify.</p>
    </div>
    <nav class="tabs" aria-label="Sections">
      <button type="button" class="tab" [class.active]="tab() === 'overview'" (click)="open('overview')">Overview</button>
      <button type="button" class="tab" [class.active]="tab() === 'products'" (click)="open('products')">Merch and prints</button>
      <button type="button" class="tab" [class.active]="tab() === 'referrals'" (click)="open('referrals')">Referrals</button>
      <button type="button" class="tab" [class.active]="tab() === 'occasions'" (click)="open('occasions')">Occasions</button>
      <button type="button" class="tab" [class.active]="tab() === 'carts'" (click)="open('carts')">Carts</button>
      <button type="button" class="tab" [class.active]="tab() === 'prints'" (click)="open('prints')">Art for prints</button>
    </nav>

    @if (tab() === 'overview') {
      <div class="row page-tools">
        <label class="field inline-field"><span>Period</span>
          <select class="input" name="days" [ngModel]="days()" (ngModelChange)="days.set(+$event); loadStats()">
            <option [ngValue]="7">Last 7 days</option><option [ngValue]="30">Last 30 days</option><option [ngValue]="90">Last 90 days</option>
          </select></label>
      </div>
      @if (stats(); as s) {
        <div class="kpi-grid">
          <div class="kpi"><span>Upsell rate</span><strong>{{ s.upsell_rate === null ? 'No data' : s.upsell_rate + '%' }}</strong><small>{{ s.upsell_sales }} merch sales from {{ s.delivered }} delivered orders</small></div>
          <div class="kpi"><span>Merch offers sent</span><strong>{{ s.merch_offers_sent }}</strong><small>14 days after delivery</small></div>
          <div class="kpi"><span>Buy clicks</span><strong>{{ s.upsell_clicks }}</strong><small>by {{ s.upsell_click_clients }} clients</small></div>
          <div class="kpi"><span>Referrals</span><strong>{{ s.referrals_linked }}</strong><small>{{ s.referrals_converted }} booked</small></div>
          <div class="kpi"><span>Carts reminded</span><strong>{{ s.checkouts_reminded }}</strong><small>{{ s.checkouts_recovered }} bought after the reminder</small></div>
          <div class="kpi"><span>Occasions saved</span><strong>{{ s.occasions_saved }}</strong><small>reminders go out before each date</small></div>
        </div>
        <section class="card">
          <div class="card-body stack">
            <h2>How it works</h2>
            <p><strong>Merch and prints:</strong> after delivery, the client's quote page shows their own artwork on your products, with the Shopify price and a Buy button. 14 days after delivery the bot sends the link.</p>
            <p><strong>Referral codes:</strong> 30 days after delivery the client gets a code. A new client who writes the code gets a discount in the quote builder, and the referrer gets a reward on their next order once the friend pays.</p>
            <p><strong>Occasions:</strong> a birthday or anniversary from the brief is saved after delivery. You can add more in the lead panel. The reminder goes out 3 weeks before the date.</p>
            <p><strong>Carts:</strong> if a known client leaves a Shopify checkout, they get one reminder after 1 hour. In Shopify, add webhooks for <code>checkouts/create</code>, <code>checkouts/update</code> and <code>orders/create</code> to the same address as <code>orders/paid</code>.</p>
            <p class="muted">All of these follow the same rules as follow-ups: quiet hours, the 24 hour WhatsApp window and stop requests.</p>
          </div>
        </section>
      } @else {
        <div class="skeleton"></div>
      }
    }

    @if (tab() === 'products') {
      @if (isAdmin()) {
        <section class="card">
          <div class="card-header"><div><h2>Add a product</h2><p>Paste the product link from your Shopify store. The name and price are read from Shopify.</p></div></div>
          <div class="card-body stack">
            <form class="row wrap" (ngSubmit)="lookup()">
              <input class="input grow" name="url" placeholder="https://digitalmaker.world/products/custom-mug" maxlength="500" [(ngModel)]="url" />
              <button class="btn btn-secondary" type="submit" [disabled]="busy() || !url.trim()">Find in Shopify</button>
            </form>
            @if (found(); as p) {
              <div class="found-product">
                @if (p.image_url) { <img [src]="p.image_url" alt="" /> }
                <div class="stack grow">
                  <strong>{{ p.title }}</strong>
                  @if (!p.active) { <span class="chip chip-warning">Not active in Shopify</span> }
                  <div class="form-grid">
                    <label class="field"><span>Variant</span>
                      <select class="input" name="variant" [(ngModel)]="variantId">
                        @for (v of p.variants; track v.id) { <option [value]="v.id">{{ v.title === 'Default Title' ? 'Default' : v.title }}, {{ p.currency }} {{ v.price.toFixed(2) }}{{ v.available ? '' : ' (sold out)' }}</option> }
                      </select></label>
                    <label class="field"><span>Type</span>
                      <select class="input" name="kind" [(ngModel)]="kind">
                        <option value="merch">Merch (mug, shirt, cushion)</option>
                        <option value="print">Print (poster, canvas, frame)</option>
                      </select></label>
                  </div>
                  <div class="row"><button class="btn btn-primary" type="button" [disabled]="busy() || !variantId" (click)="add(p)">Add product</button></div>
                </div>
              </div>
            }
          </div>
        </section>
      }

      <section class="card">
        <div class="card-header row-between">
          <div><h2>Products shown to clients</h2><p>Upload a plain product photo, then mark where the artwork goes.</p></div>
          @if (isAdmin() && products().length) { <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="refresh()"><span class="icon" aria-hidden="true">sync</span>Update prices</button> }
        </div>
        <div class="card-body stack">
          @for (p of products(); track p.id) {
            <article class="product-row">
              <div class="stack grow">
                <div class="row wrap">
                  <strong>{{ p.title }}{{ p.variant_title ? ', ' + p.variant_title : '' }}</strong>
                  <span class="chip">{{ p.kind === 'print' ? 'Print' : 'Merch' }}</span>
                  <span class="chip" [class.chip-success]="p.active && !p.last_error" [class.chip-warning]="!p.active || p.last_error">{{ p.last_error ? 'Hidden' : p.active ? 'Shown' : 'Off' }}</span>
                </div>
                <span>{{ p.price_text }} <span class="muted">from Shopify{{ p.price_checked_at ? ', checked ' + (p.price_checked_at | date: 'short') : '' }}</span></span>
                @if (p.last_error) { <span class="muted">{{ p.last_error }}</span> }
                <span class="muted">{{ p.clicks }} Buy clicks</span>
                @if (isAdmin()) {
                  <div class="row wrap">
                    <label class="btn btn-secondary btn-small file-btn"><span class="icon" aria-hidden="true">upload</span>{{ p.has_mockup ? 'Change photo' : 'Upload photo' }}
                      <input type="file" accept="image/jpeg,image/png,image/webp" (change)="upload(p, $any($event.target))" /></label>
                    @if (p.has_mockup) { <button class="btn btn-secondary btn-small" type="button" (click)="edit(p)">Place artwork</button> }
                    <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="toggle(p)">{{ p.active ? 'Hide' : 'Show' }}</button>
                    <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="remove(p)">Delete</button>
                  </div>
                }
              </div>
              @if (p.has_mockup) { <img class="product-thumb" [src]="'/api/public/shop-products/' + p.id + '/mockup?v=' + p.updated_at" alt="Product photo" /> }
              @else if (p.image_url) { <img class="product-thumb" [src]="p.image_url" alt="Product photo" /> }
            </article>
            @if (editing()?.id === p.id) {
              <div class="mockup-editor">
                <canvas #editorCanvas aria-label="Preview of a sample artwork on the product"></canvas>
                <div class="stack">
                  <p class="muted">Move the box to where the artwork is printed. Numbers are percent of the photo.</p>
                  <div class="form-grid">
                    <label class="field"><span>From left</span><input class="input" type="range" min="0" max="99" name="ax" [(ngModel)]="area.x" (ngModelChange)="paint()" /></label>
                    <label class="field"><span>From top</span><input class="input" type="range" min="0" max="99" name="ay" [(ngModel)]="area.y" (ngModelChange)="paint()" /></label>
                    <label class="field"><span>Width</span><input class="input" type="range" min="1" max="100" name="aw" [(ngModel)]="area.w" (ngModelChange)="paint()" /></label>
                    <label class="field"><span>Height</span><input class="input" type="range" min="1" max="100" name="ah" [(ngModel)]="area.h" (ngModelChange)="paint()" /></label>
                  </div>
                  <div class="row">
                    <button class="btn btn-primary" type="button" [disabled]="busy()" (click)="saveArea(p)">Save place</button>
                    <button class="btn btn-secondary" type="button" (click)="editing.set(null)">Cancel</button>
                  </div>
                </div>
              </div>
            }
          } @empty {
            <p class="muted">{{ loaded() ? 'No products yet.' + (isAdmin() ? ' Add your first product above.' : '') : 'Loading...' }}</p>
          }
        </div>
      </section>
    }

    @if (tab() === 'referrals') {
      <section class="card">
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Code</th><th>Referrer</th><th>New client</th><th>Status</th><th>Friend's discount</th><th>Reward</th><th>Date</th></tr></thead>
            <tbody>
              @for (r of referrals(); track r.id) {
                <tr>
                  <td><code>{{ r.code }}</code></td>
                  <td>@if (r.referrer) { <a [routerLink]="['/inbox', r.referrer.id]">{{ r.referrer.name || r.referrer.handle || 'Client' }}</a> }</td>
                  <td>@if (r.referred) { <a [routerLink]="['/inbox', r.referred.id]">{{ r.referred.name || r.referred.handle || 'Client' }}</a> }</td>
                  <td><span class="chip" [class.chip-success]="r.status === 'CONVERTED'">{{ r.status === 'CONVERTED' ? 'Booked' : 'Waiting for order' }}</span></td>
                  <td>{{ r.discount_percent }}%</td>
                  <td>{{ r.reward_percent }}%{{ r.reward_used_at ? ', used' : r.status === 'CONVERTED' ? ', earned' : '' }}</td>
                  <td>{{ r.created_at | date: 'mediumDate' }}</td>
                </tr>
              } @empty {
                <tr><td colspan="7" class="muted">{{ loaded() ? 'No referrals yet. Codes go out 30 days after delivery.' : 'Loading...' }}</td></tr>
              }
            </tbody>
          </table>
        </div>
      </section>
    }

    @if (tab() === 'occasions') {
      <section class="card">
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Next date</th><th>Occasion</th><th>Client</th><th>From</th><th>Last reminder</th></tr></thead>
            <tbody>
              @for (o of occasions(); track o.id) {
                <tr>
                  <td>{{ o.next_date | date: 'd MMMM y' }}</td>
                  <td>{{ o.label }}</td>
                  <td>@if (o.lead) { <a [routerLink]="['/inbox', o.lead.id]">{{ o.lead.name || o.lead.handle || 'Client' }}</a> }</td>
                  <td>{{ o.source === 'brief' ? 'Brief' : 'Added by team' }}</td>
                  <td>{{ o.last_reminded_at ? (o.last_reminded_at | date: 'mediumDate') : 'Not yet' }}</td>
                </tr>
              } @empty {
                <tr><td colspan="5" class="muted">{{ loaded() ? 'No occasions saved. Add them in the lead panel, or they are saved from the brief after delivery.' : 'Loading...' }}</td></tr>
              }
            </tbody>
          </table>
        </div>
      </section>
    }

    @if (tab() === 'carts') {
      <section class="card">
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Started</th><th>Client</th><th>Items</th><th>Total</th><th>Status</th></tr></thead>
            <tbody>
              @for (c of carts(); track c.id) {
                <tr>
                  <td>{{ c.started_at | date: 'short' }}</td>
                  <td>@if (c.lead) { <a [routerLink]="['/inbox', c.lead.id]">{{ c.lead.name || c.lead.handle || 'Client' }}</a> } @else { <span class="muted">{{ c.email || 'Unknown' }}</span> }</td>
                  <td>{{ c.items || '-' }}{{ c.upsell_product ? ' (merch)' : '' }}</td>
                  <td>{{ c.total_text }}</td>
                  <td><span class="chip" [class.chip-success]="c.completed_at" [class.chip-warning]="!c.completed_at && c.reminded_at">{{ cartStatus(c) }}</span></td>
                </tr>
              } @empty {
                <tr><td colspan="5" class="muted">{{ loaded() ? 'No carts yet. Add the checkout webhooks in Shopify (see Overview).' : 'Loading...' }}</td></tr>
              }
            </tbody>
          </table>
        </div>
      </section>
    }

    @if (tab() === 'prints') {
      <section class="card">
        <div class="card-header"><div><h2>Art cleared for prints</h2><p>Only these clients allowed us to sell prints of their artwork. Never sell prints of any other order.</p></div></div>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Artwork</th><th>Client</th><th>Allowed on</th><th></th></tr></thead>
            <tbody>
              @for (o of prints(); track o.id) {
                <tr>
                  <td>{{ o.quote.summary }}</td>
                  <td>{{ o.lead.name || o.lead.handle || 'Client' }}</td>
                  <td>{{ o.resale_decided_at | date: 'mediumDate' }}</td>
                  <td><a class="btn btn-secondary btn-small" [routerLink]="['/qc', o.id]">Open order</a></td>
                </tr>
              } @empty {
                <tr><td colspan="4" class="muted">{{ loaded() ? 'No client has allowed prints yet. The question is on their quote page after delivery.' : 'Loading...' }}</td></tr>
              }
            </tbody>
          </table>
        </div>
      </section>
    }
  `,
})
export class GrowthPage {
  private readonly api = inject(GrowthApi);
  private readonly toast = inject(MatSnackBar);
  private readonly auth = inject(AuthService);
  readonly isAdmin = computed(() => this.auth.role() === 'SUPER_ADMIN');
  readonly tab = signal<Tab>('overview');
  readonly days = signal(30);
  readonly stats = signal<GrowthStats | null>(null);
  readonly products = signal<ShopProduct[]>([]);
  readonly referrals = signal<Referral[]>([]);
  readonly occasions = signal<Occasion[]>([]);
  readonly carts = signal<CartRow[]>([]);
  readonly prints = signal<PrintCleared[]>([]);
  readonly found = signal<ShopifyProductInfo | null>(null);
  readonly editing = signal<ShopProduct | null>(null);
  readonly loaded = signal(false);
  readonly busy = signal(false);
  readonly months = MONTHS;
  private readonly editorCanvas = viewChild<ElementRef<HTMLCanvasElement>>('editorCanvas');
  url = '';
  variantId = '';
  kind: 'merch' | 'print' = 'merch';
  area: PrintArea = { x: 30, y: 25, w: 40, h: 40 };

  constructor() {
    this.loadStats();
  }

  private fail = (error: unknown) => {
    this.busy.set(false);
    this.loaded.set(true);
    this.toast.open(errorText(error)[0]);
  };

  open(tab: Tab) {
    this.tab.set(tab);
    this.loaded.set(false);
    const done = () => this.loaded.set(true);
    if (tab === 'overview') this.loadStats();
    if (tab === 'products') this.loadProducts();
    if (tab === 'referrals') this.api.referrals().subscribe({ next: (rows) => { this.referrals.set(rows); done(); }, error: this.fail });
    if (tab === 'occasions') this.api.occasions().subscribe({ next: (rows) => { this.occasions.set(rows); done(); }, error: this.fail });
    if (tab === 'carts') this.api.checkouts().subscribe({ next: (rows) => { this.carts.set(rows); done(); }, error: this.fail });
    if (tab === 'prints') this.api.prints().subscribe({ next: (rows) => { this.prints.set(rows); done(); }, error: this.fail });
  }

  loadStats() {
    this.api.stats(this.days()).subscribe({ next: (s) => this.stats.set(s), error: this.fail });
  }

  private loadProducts() {
    this.api.products().subscribe({
      next: (rows) => {
        this.products.set(rows);
        this.loaded.set(true);
      },
      error: this.fail,
    });
  }

  private replace(row: ShopProduct) {
    this.products.update((rows) => rows.map((item) => (item.id === row.id ? row : item)));
  }

  lookup() {
    this.busy.set(true);
    this.found.set(null);
    this.api.lookup(this.url.trim()).subscribe({
      next: (p) => {
        this.found.set(p);
        this.variantId = p.variants.find((v) => v.available)?.id ?? p.variants[0]?.id ?? '';
        this.busy.set(false);
      },
      error: this.fail,
    });
  }

  add(p: ShopifyProductInfo) {
    this.busy.set(true);
    this.api.addProduct(p.handle, this.variantId, this.kind).subscribe({
      next: (row) => {
        this.products.update((rows) => [...rows, row]);
        this.found.set(null);
        this.url = '';
        this.busy.set(false);
        this.toast.open('Product added. Now upload a plain product photo.');
      },
      error: this.fail,
    });
  }

  refresh() {
    this.busy.set(true);
    this.api.refreshPrices().subscribe({
      next: (rows) => {
        this.products.set(rows);
        this.busy.set(false);
        this.toast.open('Prices updated from Shopify');
      },
      error: this.fail,
    });
  }

  upload(p: ShopProduct, input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      this.toast.open('This photo is too large. The limit is 5 MB.');
      return;
    }
    this.busy.set(true);
    this.api.uploadMockup(p.id, file).subscribe({
      next: (row) => {
        this.replace(row);
        this.busy.set(false);
        this.edit(row);
      },
      error: this.fail,
    });
  }

  toggle(p: ShopProduct) {
    this.busy.set(true);
    this.api.updateProduct(p.id, { active: !p.active }).subscribe({
      next: (row) => {
        this.replace(row);
        this.busy.set(false);
      },
      error: this.fail,
    });
  }

  remove(p: ShopProduct) {
    if (!confirm(`Delete ${p.title}? Clients will not see it any more.`)) return;
    this.busy.set(true);
    this.api.deleteProduct(p.id).subscribe({
      next: () => {
        this.products.update((rows) => rows.filter((item) => item.id !== p.id));
        this.busy.set(false);
      },
      error: this.fail,
    });
  }

  edit(p: ShopProduct) {
    this.area = { ...p.print_area };
    this.editing.set(p);
    setTimeout(() => this.paint());
  }

  /** A sample artwork (soft gradient with a frame) shows where the client's art will sit. */
  paint() {
    const canvas = this.editorCanvas()?.nativeElement;
    const p = this.editing();
    if (!canvas || !p) return;
    const sample = document.createElement('canvas');
    sample.width = 300;
    sample.height = 400;
    const ctx = sample.getContext('2d');
    if (ctx) {
      const g = ctx.createLinearGradient(0, 0, 300, 400);
      g.addColorStop(0, '#7dd3fc');
      g.addColorStop(1, '#0369a1');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 300, 400);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 8;
      ctx.strokeRect(4, 4, 292, 392);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 34px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Artwork', 150, 210);
    }
    void drawMockup(canvas, `/api/public/shop-products/${p.id}/mockup?v=${p.updated_at}`, sample, this.area).then(() => {
      const c = canvas.getContext('2d');
      if (!c) return;
      c.strokeStyle = '#ef4444';
      c.setLineDash([10, 6]);
      c.lineWidth = Math.max(2, canvas.width / 300);
      c.strokeRect((this.area.x / 100) * canvas.width, (this.area.y / 100) * canvas.height, (this.area.w / 100) * canvas.width, (this.area.h / 100) * canvas.height);
    });
  }

  saveArea(p: ShopProduct) {
    this.busy.set(true);
    const area = { x: Number(this.area.x), y: Number(this.area.y), w: Math.min(Number(this.area.w), 100 - Number(this.area.x)), h: Math.min(Number(this.area.h), 100 - Number(this.area.y)) };
    this.api.updateProduct(p.id, { print_area: area }).subscribe({
      next: (row) => {
        this.replace(row);
        this.editing.set(null);
        this.busy.set(false);
        this.toast.open('Saved. Clients see their artwork in this place.');
      },
      error: this.fail,
    });
  }

  cartStatus(c: CartRow) {
    if (c.completed_at) return c.recovered ? 'Bought after reminder' : 'Bought';
    if (c.reminded_at) return 'Reminded';
    return c.lead ? 'Waiting' : 'Unknown client';
  }
}
