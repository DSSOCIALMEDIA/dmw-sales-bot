import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { errorText } from '../core/auth';
import { BrandFilter } from '../core/brand-filter';
import { productImageUrl } from '../core/campaigns-api';
import { CatalogApi, CatalogItem } from '../core/catalog-api';
import { HubApi, Listing, ListingPlatform, ListingPost } from '../core/hub-api';
import { SiteBrainApi, SiteItem } from '../core/site-brain-api';

interface Form {
  title: string;
  pitch: string;
  description: string;
  category: string;
  price: number | null;
  price_from: boolean;
  currency: string;
  delivery_days: number | null;
  included: string;
  tags: string;
  images: string;
  url: string;
  status: Listing['status'];
}

const STATUS_CLASS: Record<string, string> = { DRAFT: 'chip-neutral', READY: 'chip-warning', PUBLISHED: 'chip-success', PAUSED: 'chip-neutral', FAILED: 'chip-danger', APPROVED: 'chip-warning' };

/**
 * Phase 19: Listings. Our offers, made by hand, from the Website Brain or from a product, with a version
 * for each platform that fits its limits. Telegram channels are posted to from here; the rest are copied.
 */
@Component({
  selector: 'app-listings-page',
  imports: [DatePipe, FormsModule],
  template: `
    <div class="page-head"><h1>Listings</h1><p>What your brands offer. Ready and published listings also teach the bot (it only says their prices).</p></div>
    <div class="row wrap hub-toolbar">
        <select class="input" aria-label="Brand" [ngModel]="brandId()" (ngModelChange)="setBrand($event)">
          <option value="">All brands</option>
          @for (b of brands.brands(); track b.id) { <option [value]="b.id">{{ b.name }}</option> }
        </select>
        <button class="btn btn-secondary" type="button" (click)="openImport()"><span class="icon" aria-hidden="true">download</span>From website or product</button>
        <button class="btn btn-primary" type="button" (click)="startNew()"><span class="icon" aria-hidden="true">add</span>New listing</button>
    </div>

    @if (importing()) {
      <section class="card hub-panel">
        <div class="card-body stack">
          <div class="row-between"><h2>Make a listing from</h2><button class="btn btn-ghost btn-small" type="button" (click)="importing.set(false)">Close</button></div>
          <div class="form-grid">
            <label class="field"><span>A Website Brain entry</span>
              <select class="input" name="mapitem" [(ngModel)]="pickItem">
                <option value="">Choose</option>
                @for (i of mapItems(); track i.id) { <option [value]="i.id">{{ i.section }} > {{ i.title }}{{ i.price ? ' (' + i.price + ')' : '' }}</option> }
              </select></label>
            <label class="field"><span>A product</span>
              <select class="input" name="product" [(ngModel)]="pickProduct">
                <option value="">Choose</option>
                @for (p of products(); track p.id) { <option [value]="p.id">{{ p.code }} {{ p.name }}</option> }
              </select></label>
          </div>
          @if (!mapItems().length) { <small class="muted">No Website Brain entries for this brand yet. Read the brand's website on the Website Brain page.</small> }
          <div class="row"><button class="btn btn-primary" type="button" [disabled]="busy() || (!pickItem && !pickProduct)" (click)="importOne()">Create listing</button></div>
        </div>
      </section>
    }

    <div class="lst-layout">
      <section class="card lst-list">
        <div class="card-header"><div><h2>{{ listings().length }} listings</h2></div></div>
        <ul>
          @for (l of listings(); track l.id) {
            <li>
              <button type="button" class="lst-pick" [class.on]="openId() === l.id" (click)="open(l.id)">
                @if (l.images[0]) { <img [src]="img(l.images[0])" alt="" loading="lazy" /> } @else { <span class="lst-noimg" aria-hidden="true"><span class="icon">image</span></span> }
                <span class="lst-pick-body">
                  <strong>{{ l.title }}</strong>
                  <span class="row wrap"><span class="chip" [class]="statusClass(l.status)">{{ l.status }}</span>@if (l.price_label) { <span class="muted">{{ l.price_label }}</span> }</span>
                  <span class="row wrap lst-dots">@for (p of l.posts; track p.id) { <span class="lst-dot" [class]="'lst-dot ' + p.status.toLowerCase()" [title]="p.platform + ': ' + p.status">{{ p.platform }}</span> }</span>
                </span>
              </button>
            </li>
          } @empty {
            <li class="muted lst-empty">No listings yet. Make one from the website or a product, or by hand.</li>
          }
        </ul>
      </section>

      @if (current(); as l) {
        <div class="stack lst-main">
          <section class="card">
            <form class="card-body stack" (ngSubmit)="save()">
              <div class="row-between wrap"><h2>{{ editingNew() ? 'New listing' : l.title }}</h2>
                @if (!editingNew()) { <small class="muted">Changed {{ l.updated_at | date: 'short' }}</small> }</div>
              <div class="form-grid">
                <label class="field"><span>Title</span><input class="input" name="title" maxlength="140" [(ngModel)]="form.title" /></label>
                <label class="field"><span>Category</span><input class="input" name="cat" maxlength="60" [(ngModel)]="form.category" /></label>
                <label class="field"><span>Status</span>
                  <select class="input" name="status" [(ngModel)]="form.status">
                    <option value="DRAFT">Draft (bot does not use it)</option><option value="READY">Ready (bot uses it)</option><option value="PUBLISHED">Published</option><option value="PAUSED">Paused</option>
                  </select></label>
              </div>
              <label class="field"><span>Short pitch <small class="muted">{{ form.pitch.length }}/300</small></span><input class="input" name="pitch" maxlength="300" [(ngModel)]="form.pitch" /></label>
              <label class="field"><span>Description</span><textarea class="input" name="desc" rows="5" [(ngModel)]="form.description"></textarea></label>
              <div class="form-grid">
                <label class="field"><span>Price</span><input class="input" name="price" type="number" min="0" step="0.01" [(ngModel)]="form.price" /></label>
                <label class="field"><span>Currency</span><input class="input" name="cur" maxlength="3" placeholder="GBP" [(ngModel)]="form.currency" /></label>
                <label class="field"><span>Delivery days</span><input class="input" name="days" type="number" min="0" [(ngModel)]="form.delivery_days" /></label>
                <label class="check-chip lst-from" [class.on]="form.price_from"><input type="checkbox" name="from" [(ngModel)]="form.price_from" />"From" price</label>
              </div>
              <label class="field"><span>What is included, one per line</span><textarea class="input" name="inc" rows="3" [(ngModel)]="form.included"></textarea></label>
              <div class="form-grid">
                <label class="field"><span>Tags, comma between</span><input class="input" name="tags" [(ngModel)]="form.tags" /></label>
                <label class="field"><span>Page link</span><input class="input" name="url" type="url" [(ngModel)]="form.url" /></label>
              </div>
              <label class="field"><span>Pictures (https links, one per line)</span><textarea class="input" name="imgs" rows="2" [ngModel]="form.images" (ngModelChange)="setImages($event)"></textarea></label>
              @if (imageList().length) { <div class="lst-strip">@for (src of imageList(); track src) { <img [src]="img(src)" alt="" loading="lazy" /> }</div> }
              <div class="row">
                <button class="btn btn-primary" type="submit" [disabled]="busy() || form.title.trim().length < 2">{{ editingNew() ? 'Create' : 'Save' }}</button>
                @if (!editingNew()) { <button class="btn btn-ghost" type="button" (click)="remove(l)">Delete</button> }
              </div>
            </form>
          </section>

          @if (!editingNew()) {
            <section class="card">
              <div class="card-body stack">
                <h2>Platform versions</h2>
                <div class="row wrap">
                  @for (p of platforms(); track p.slug) {
                    <label class="check-chip" [class.on]="chosen().includes(p.slug)"><input type="checkbox" [checked]="chosen().includes(p.slug)" (change)="toggle(p.slug)" />{{ p.name }}</label>
                  }
                </div>
                <div class="row wrap">
                  <button class="btn btn-primary" type="button" [disabled]="busy() || !chosen().length" (click)="makeVersions(true)"><span class="icon" aria-hidden="true">auto_awesome</span>Write versions with AI</button>
                  <button class="btn btn-ghost" type="button" [disabled]="busy() || !chosen().length" (click)="makeVersions(false)">Simple versions</button>
                </div>
                @if (notes().length) { <div class="alert alert-warning">@for (n of notes(); track n) { <div>{{ n }}</div> }</div> }
              </div>
              @if (l.posts.length) {
                <div class="tabs" role="tablist">
                  @for (p of l.posts; track p.id) {
                    <button type="button" role="tab" class="tab" [class.active]="tab() === p.platform" (click)="tab.set(p.platform)">{{ p.platform }} <span class="lst-dot" [class]="'lst-dot ' + p.status.toLowerCase()" aria-hidden="true"></span></button>
                  }
                </div>
                @for (p of l.posts; track p.id) {
                  @if (tab() === p.platform) {
                    <div class="card-body stack">
                      <small class="muted">{{ p.limits.style }}</small>
                      @if (p.limits.title) {
                        <label class="field"><span>Title <small [class.over]="p.title.length > p.limits.title">{{ p.title.length }}/{{ p.limits.title }}</small></span><input class="input" [name]="'pt' + p.id" [(ngModel)]="p.title" /></label>
                      }
                      <label class="field"><span>Text <small [class.over]="p.text.length > p.limits.text">{{ p.text.length }}/{{ p.limits.text }}</small></span><textarea class="input" rows="8" [name]="'px' + p.id" [(ngModel)]="p.text"></textarea></label>
                      @if (p.last_error) { <div class="alert alert-danger">{{ p.last_error }}</div> }
                      @if (p.external_url) { <a [href]="p.external_url" target="_blank" rel="noopener noreferrer">Open the published post</a> }
                      <div class="row wrap">
                        <span class="chip" [class]="statusClass(p.status)">{{ p.status }}</span>
                        <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="savePost(p)">Save</button>
                        <button class="btn btn-ghost btn-small" type="button" (click)="copy(p)"><span class="icon" aria-hidden="true">content_copy</span>Copy</button>
                        @if (p.open_url) { <a class="btn btn-ghost btn-small" [href]="p.open_url" target="_blank" rel="noopener noreferrer"><span class="icon" aria-hidden="true">open_in_new</span>Open {{ p.platform }}</a> }
                        @if (p.platform === 'telegram') {
                          <button class="btn btn-primary btn-small" type="button" [disabled]="busy() || p.status === 'PUBLISHED'" (click)="publish(p)"><span class="icon" aria-hidden="true">send</span>Post to channel</button>
                        } @else if (p.status !== 'PUBLISHED') {
                          <input class="input input-small lst-link" [name]="'pl' + p.id" placeholder="Link after posting (optional)" [(ngModel)]="p.external_url" />
                          <button class="btn btn-primary btn-small" type="button" [disabled]="busy()" (click)="handPublished(p)">Published by hand</button>
                        }
                      </div>
                    </div>
                  }
                }
              }
            </section>
          }
        </div>
      }
    </div>
  `,
})
export class ListingsPage {
  private readonly api = inject(HubApi);
  private readonly sites = inject(SiteBrainApi);
  private readonly catalogApi = inject(CatalogApi);
  private readonly toast = inject(MatSnackBar);
  readonly brands = inject(BrandFilter);
  readonly brandId = signal('');
  readonly listings = signal<Listing[]>([]);
  readonly platforms = signal<ListingPlatform[]>([]);
  readonly openId = signal<string | null>(null);
  readonly current = signal<Listing | null>(null);
  readonly editingNew = signal(false);
  readonly chosen = signal<string[]>(['instagram', 'facebook', 'linkedin', 'telegram']);
  readonly tab = signal('');
  readonly notes = signal<string[]>([]);
  readonly busy = signal(false);
  readonly importing = signal(false);
  readonly mapItems = signal<SiteItem[]>([]);
  readonly products = signal<CatalogItem[]>([]);
  readonly imageTick = signal(0);
  readonly imageList = computed(() => {
    this.imageTick();
    return this.form.images.split('\n').map((x) => x.trim()).filter((x) => /^https:\/\//.test(x)).slice(0, 10);
  });
  pickItem = '';
  pickProduct = '';
  form: Form = this.empty();

  constructor() {
    this.brands.ensure();
    this.api.listingPlatforms().subscribe({ next: (rows) => this.platforms.set(rows), error: (e) => this.fail(e) });
    this.setBrand(this.brands.selected() || '');
  }

  img(src: string) {
    return productImageUrl(src) ?? '';
  }

  statusClass(status: string) {
    return 'chip ' + (STATUS_CLASS[status] ?? 'chip-neutral');
  }

  private empty(): Form {
    return { title: '', pitch: '', description: '', category: '', price: null, price_from: false, currency: '', delivery_days: null, included: '', tags: '', images: '', url: '', status: 'DRAFT' };
  }

  private fail(error: unknown) {
    this.busy.set(false);
    this.toast.open(errorText(error)[0], 'Close', { duration: 6000 });
  }

  setBrand(id: string) {
    this.brandId.set(id);
    this.current.set(null);
    this.openId.set(null);
    this.load(true);
  }

  load(openFirst = false) {
    this.api.listings(this.brandId() || undefined).subscribe({
      next: (rows) => {
        this.listings.set(rows);
        if (openFirst && rows.length) this.open(rows[0].id);
      },
      error: (e) => this.fail(e),
    });
  }

  private fill(l: Listing) {
    this.form = {
      title: l.title,
      pitch: l.pitch,
      description: l.description,
      category: l.category ?? '',
      price: l.price,
      price_from: l.price_from,
      currency: l.currency ?? '',
      delivery_days: l.delivery_days,
      included: l.included.join('\n'),
      tags: l.tags.join(', '),
      images: l.images.join('\n'),
      url: l.url ?? '',
      status: l.status,
    };
    this.imageTick.update((n) => n + 1);
  }

  open(id: string) {
    this.openId.set(id);
    this.editingNew.set(false);
    this.notes.set([]);
    this.api.listing(id).subscribe({
      next: (l) => {
        this.current.set(l);
        this.fill(l);
        if (!l.posts.some((p) => p.platform === this.tab())) this.tab.set(l.posts[0]?.platform ?? '');
      },
      error: (e) => this.fail(e),
    });
  }

  startNew() {
    if (!this.needBrand()) return;
    this.form = this.empty();
    this.imageTick.update((n) => n + 1);
    this.editingNew.set(true);
    this.openId.set(null);
    this.current.set({ id: '', brand_id: this.brandId(), title: '', posts: [] } as unknown as Listing);
  }

  private body() {
    const lines = (text: string) => text.split('\n').map((x) => x.trim()).filter(Boolean);
    return {
      title: this.form.title.trim(),
      pitch: this.form.pitch,
      description: this.form.description,
      category: this.form.category || null,
      price: this.form.price === null || (this.form.price as unknown) === '' ? null : Number(this.form.price),
      price_from: this.form.price_from,
      currency: this.form.currency.trim().toUpperCase() || null,
      delivery_days: this.form.delivery_days === null || (this.form.delivery_days as unknown) === '' ? null : Number(this.form.delivery_days),
      included: lines(this.form.included),
      tags: this.form.tags.split(',').map((x) => x.trim()).filter(Boolean),
      images: lines(this.form.images),
      url: this.form.url.trim() || null,
      status: this.form.status,
    };
  }

  save() {
    this.busy.set(true);
    const call = this.editingNew() ? this.api.createListing({ ...this.body(), brand_id: this.brandId() } as Partial<Listing> & { brand_id: string; title: string }) : this.api.updateListing(this.current()!.id, this.body() as Partial<Listing>);
    call.subscribe({
      next: (l) => {
        this.busy.set(false);
        this.toast.open('Saved.', 'Close', { duration: 2500 });
        this.load();
        this.open(l.id);
      },
      error: (e) => this.fail(e),
    });
  }

  remove(l: Listing) {
    if (!confirm(`Delete "${l.title}"? Posts already on other platforms stay there.`)) return;
    this.api.removeListing(l.id).subscribe({
      next: () => {
        this.current.set(null);
        this.load(true);
      },
      error: (e) => this.fail(e),
    });
  }

  private needBrand() {
    if (this.brandId()) return true;
    this.toast.open('Choose a brand at the top first.', 'Close', { duration: 4000 });
    return false;
  }

  openImport() {
    if (!this.needBrand()) return;
    this.importing.set(true);
    this.pickItem = '';
    this.pickProduct = '';
    this.mapItems.set([]);
    this.sites.list(this.brandId()).subscribe({
      next: (sources) => {
        for (const source of sources) {
          this.sites.detail(source.id).subscribe({ next: (d) => this.mapItems.update((all) => [...all, ...d.items.filter((i) => !i.hidden)]) });
        }
      },
    });
    this.catalogApi.list(this.brandId()).subscribe({ next: (rows) => this.products.set(rows), error: () => this.products.set([]) });
  }

  importOne() {
    this.busy.set(true);
    const call = this.pickItem ? this.api.listingFromMap(this.pickItem) : this.api.listingFromProduct(this.pickProduct);
    call.subscribe({
      next: (l) => {
        this.busy.set(false);
        this.importing.set(false);
        this.toast.open('Listing made as Draft. Check it, then set it to Ready.', 'Close', { duration: 5000 });
        this.load();
        this.open(l.id);
      },
      error: (e) => this.fail(e),
    });
  }

  setImages(value: string) {
    this.form.images = value;
    this.imageTick.update((n) => n + 1);
  }

  toggle(slug: string) {
    this.chosen.update((all) => (all.includes(slug) ? all.filter((x) => x !== slug) : [...all, slug]));
  }

  makeVersions(ai: boolean) {
    const l = this.current();
    if (!l) return;
    this.busy.set(true);
    this.api.versions(l.id, this.chosen(), ai).subscribe({
      next: (fresh) => {
        this.busy.set(false);
        this.current.set(fresh);
        this.notes.set(fresh.notes ?? []);
        this.tab.set(this.chosen()[0] ?? fresh.posts[0]?.platform ?? '');
        this.load();
      },
      error: (e) => this.fail(e),
    });
  }

  private applied(fresh: Listing) {
    this.busy.set(false);
    this.current.set(fresh);
    this.load();
  }

  savePost(p: ListingPost) {
    this.busy.set(true);
    this.api.updatePost(p.id, { title: p.title, text: p.text }).subscribe({ next: (fresh) => this.applied(fresh), error: (e) => this.fail(e) });
  }

  handPublished(p: ListingPost) {
    this.busy.set(true);
    this.api.updatePost(p.id, { title: p.title, text: p.text, status: 'PUBLISHED', external_url: p.external_url || null }).subscribe({ next: (fresh) => this.applied(fresh), error: (e) => this.fail(e) });
  }

  publish(p: ListingPost) {
    this.busy.set(true);
    this.api.publish(p.id).subscribe({
      next: (fresh) => {
        this.applied(fresh);
        this.toast.open('Posted to the Telegram channel.', 'Close', { duration: 4000 });
      },
      error: (e) => {
        this.fail(e);
        const id = this.current()?.id;
        if (id) this.open(id);
      },
    });
  }

  async copy(p: ListingPost) {
    try {
      await navigator.clipboard.writeText(p.title ? `${p.title}\n\n${p.text}` : p.text);
      this.toast.open('Copied.', 'Close', { duration: 2000 });
    } catch {
      this.toast.open('Copy blocked by the browser. Select the text and copy it.', 'Close', { duration: 4000 });
    }
  }
}
