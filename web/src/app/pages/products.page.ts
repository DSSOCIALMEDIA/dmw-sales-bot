import { Component, computed, ElementRef, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AuthService, errorText } from '../core/auth';
import { BrandFilter } from '../core/brand-filter';
import { Brand, brandFormOf, BrandsApi } from '../core/brands-api';
import { productImageUrl } from '../core/campaigns-api';
import { CatalogApi, CatalogForm, CatalogItem } from '../core/catalog-api';

const EMPTY: CatalogForm = { name: '', description: '', price: null, options: '', in_stock: true };

/**
 * Phase 13: products of a brand that sells products and services. The bot shows these,
 * quotes only these prices and takes cash on delivery orders.
 */
@Component({
  selector: 'app-products-page',
  imports: [FormsModule, RouterLink],
  template: `
    <div class="page-head">
      <div class="row-between">
        <div>
          <h1>Products</h1>
          <p>The bot shows these products, says only these prices and takes cash on delivery orders. Each product has a code such as P1.</p>
        </div>
        @if (goods().length) {
          <label class="brand-select">
            <span class="brand-dot" aria-hidden="true" [style.background]="brand()?.color"></span>
            <select class="input" aria-label="Brand" [ngModel]="brandId()" (ngModelChange)="pick($event)">
              @for (b of goods(); track b.id) { <option [value]="b.id">{{ b.name }}</option> }
            </select>
          </label>
        }
      </div>
    </div>

    @if (loaded() && !goods().length) {
      <section class="card"><div class="card-body empty-state">
        <span class="icon" aria-hidden="true">shopping_bag</span>
        <p>No brand sells products yet. On the Brands page, press Edit and choose "Products and services".</p>
        <a class="btn btn-secondary" routerLink="/brands">Open Brands</a>
      </div></section>
    } @else if (brand(); as b) {
      <div class="stack">
        <section class="card">
          <div class="card-header"><div><h2>Delivery and payment</h2><p>Cash on delivery. The bot adds the delivery charge to every order.</p></div></div>
          <form class="card-body form-grid" (ngSubmit)="saveDelivery(b)">
            <label class="field"><span>Currency</span><input class="input" name="currency" maxlength="3" [(ngModel)]="delivery.currency" required /></label>
            <label class="field"><span>Delivery charge</span><input class="input" name="fee" type="number" min="0" step="1" [(ngModel)]="delivery.delivery_fee" /></label>
            <label class="field"><span>Free delivery from (optional)</span><input class="input" name="free" type="number" min="0" step="1" placeholder="5000" [(ngModel)]="delivery.free_delivery_over" /></label>
            @if (isAdmin()) { <div class="field field-end"><button class="btn btn-secondary" type="submit" [disabled]="busy()">Save</button></div> }
          </form>
        </section>

        @if (isAdmin()) {
          <section class="card">
            <div class="card-body stack">
              <div class="row-between wrap">
                <h2>Add products</h2>
                @if (!editingId()) { <button class="btn btn-primary" type="button" (click)="startNew()"><span class="icon" aria-hidden="true">add</span>New product</button> }
              </div>
              <form class="row wrap import-row" (ngSubmit)="importFrom(b)">
                <label class="field grow"><span>Or bring them from your shop page</span>
                  <input class="input" name="url" type="url" maxlength="500" placeholder="https://noorkolhu.com.pk/collections/all" [(ngModel)]="importUrl" /></label>
                <button class="btn btn-secondary" type="submit" [disabled]="busy() || importUrl.trim().length < 8"><span class="icon" aria-hidden="true">download</span>Import</button>
              </form>
              <small class="muted">Works best with a Shopify collection or product page. Products with the same name are skipped. Check the prices after import.</small>
            </div>
          </section>
        }

        @if (editingId(); as editing) {
          <section class="card" #formCard tabindex="-1">
            <div class="card-header"><div><h2>{{ editing === 'new' ? 'New product' : 'Edit product' }}</h2></div></div>
            <form class="card-body stack" (ngSubmit)="save(b)">
              <div class="form-grid">
                <label class="field"><span>Name</span><input class="input" name="name" maxlength="150" placeholder="Kolhu hair oil 200 ml" [(ngModel)]="form.name" required /></label>
                <label class="field"><span>Price ({{ b.currency }})</span><input class="input" name="price" type="number" min="0" step="1" [(ngModel)]="form.price" required /></label>
                <label class="field"><span>Sizes or colours (optional)</span><input class="input" name="options" maxlength="200" placeholder="100 ml, 200 ml" [(ngModel)]="form.options" /></label>
              </div>
              <label class="field"><span>Short description (optional)</span><input class="input" name="description" maxlength="500" placeholder="Cold pressed mustard and coconut oil" [(ngModel)]="form.description" /></label>
              <label class="row"><input type="checkbox" name="stock" [(ngModel)]="form.in_stock" /> In stock</label>
              <div class="row">
                <button class="btn btn-primary" type="submit" [disabled]="busy() || form.name.trim().length < 2 || form.price === null">Save</button>
                <button class="btn btn-secondary" type="button" (click)="editingId.set(null)">Cancel</button>
              </div>
            </form>
          </section>
        }

        <div class="product-grid">
          @for (p of items(); track p.id) {
            <article class="card product-card" [class.sold-out]="!p.in_stock">
              <div class="product-pic">
                @if (picture(p); as src) { <img [src]="src" [alt]="p.name" loading="lazy" /> } @else { <span class="icon" aria-hidden="true">image</span> }
                <span class="chip product-code">{{ p.code }}</span>
              </div>
              <div class="card-body stack-tight">
                <strong>{{ p.name }}</strong>
                <span class="product-price">{{ b.currency }} {{ p.price.toLocaleString('en-US') }}</span>
                @if (p.options) { <small class="muted">{{ p.options }}</small> }
                @if (p.description) { <small class="muted">{{ p.description }}</small> }
                @if (isAdmin()) {
                  <div class="row wrap product-actions">
                    <label class="switch"><input type="checkbox" [checked]="p.in_stock" (change)="toggleStock(p, $any($event.target).checked)" /><span>{{ p.in_stock ? 'In stock' : 'Sold out' }}</span></label>
                  </div>
                  <div class="row wrap product-actions">
                    <label class="btn btn-ghost btn-small file-btn"><span class="icon" aria-hidden="true">upload</span>Picture
                      <input type="file" accept="image/jpeg,image/png,image/webp" (change)="upload(p, $any($event.target))" /></label>
                    <button class="btn btn-ghost btn-small" type="button" (click)="edit(p)">Edit</button>
                    <button class="btn btn-ghost btn-small" type="button" (click)="remove(p)">Delete</button>
                  </div>
                } @else if (!p.in_stock) {
                  <span class="chip chip-neutral">Sold out</span>
                }
              </div>
            </article>
          } @empty {
            @if (itemsLoaded()) {
              <section class="card"><div class="card-body empty-state"><span class="icon" aria-hidden="true">inventory_2</span><p>No products yet. Without products the bot answers from the notes and gives the order to the team.</p></div></section>
            }
          }
        </div>
      </div>
    }
  `,
})
export class ProductsPage {
  private readonly api = inject(CatalogApi);
  private readonly brandsApi = inject(BrandsApi);
  private readonly filter = inject(BrandFilter);
  private readonly toast = inject(MatSnackBar);
  private readonly auth = inject(AuthService);
  private readonly askedBrand = inject(ActivatedRoute).snapshot.queryParamMap.get('brand');
  private readonly formCard = viewChild<ElementRef<HTMLElement>>('formCard');

  readonly isAdmin = computed(() => this.auth.role() === 'SUPER_ADMIN');
  readonly brands = signal<Brand[]>([]);
  readonly goods = computed(() => this.brands().filter((b) => b.sells === 'GOODS'));
  readonly brandId = signal('');
  readonly brand = computed(() => this.goods().find((b) => b.id === this.brandId()) ?? null);
  readonly items = signal<CatalogItem[]>([]);
  readonly loaded = signal(false);
  readonly itemsLoaded = signal(false);
  readonly busy = signal(false);
  readonly editingId = signal<string | null>(null);
  form: CatalogForm = { ...EMPTY };
  delivery = { currency: 'PKR', delivery_fee: 0, free_delivery_over: null as number | null };
  importUrl = '';

  constructor() {
    this.loadBrands();
  }

  private fail = (error: unknown) => {
    this.busy.set(false);
    this.toast.open(errorText(error)[0]);
  };

  private loadBrands(keep = false) {
    this.brandsApi.list().subscribe({
      next: (rows) => {
        this.brands.set(rows);
        this.filter.brands.set(rows);
        this.loaded.set(true);
        if (!keep) {
          const goods = this.goods();
          const wanted = [this.askedBrand, this.filter.selected()].find((id) => id && goods.some((b) => b.id === id));
          if (goods.length) this.pick(wanted ?? goods[0].id);
        }
      },
      error: (error: unknown) => {
        this.loaded.set(true);
        this.fail(error);
      },
    });
  }

  pick(id: string) {
    this.brandId.set(id);
    this.editingId.set(null);
    const b = this.brand();
    if (b) this.delivery = { currency: b.currency, delivery_fee: b.delivery_fee, free_delivery_over: b.free_delivery_over };
    this.loadItems();
  }

  private loadItems() {
    const id = this.brandId();
    if (!id) return;
    this.itemsLoaded.set(false);
    this.api.list(id).subscribe({
      next: (rows) => {
        this.items.set(rows);
        this.itemsLoaded.set(true);
      },
      error: this.fail,
    });
  }

  picture(p: CatalogItem) {
    return productImageUrl(p.image);
  }

  private replace(row: CatalogItem) {
    this.items.update((rows) => (rows.some((item) => item.id === row.id) ? rows.map((item) => (item.id === row.id ? row : item)) : [...rows, row]));
    this.busy.set(false);
  }

  private showForm() {
    setTimeout(() => {
      const card = this.formCard()?.nativeElement;
      card?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      card?.focus({ preventScroll: true });
    });
  }

  startNew() {
    this.form = { ...EMPTY };
    this.editingId.set('new');
    this.showForm();
  }

  edit(p: CatalogItem) {
    this.form = { name: p.name, description: p.description ?? '', price: p.price, options: p.options ?? '', in_stock: p.in_stock };
    this.editingId.set(p.id);
    this.showForm();
  }

  save(b: Brand) {
    const id = this.editingId();
    if (!id) return;
    this.busy.set(true);
    const call = id === 'new' ? this.api.create(b.id, this.form) : this.api.update(id, this.form);
    call.subscribe({
      next: (row) => {
        this.replace(row);
        this.editingId.set(null);
        this.toast.open(`Saved as ${row.code}`);
      },
      error: this.fail,
    });
  }

  toggleStock(p: CatalogItem, inStock: boolean) {
    this.api.update(p.id, { name: p.name, description: p.description ?? '', price: p.price, options: p.options ?? '', in_stock: inStock }).subscribe({
      next: (row) => this.replace(row),
      error: (error: unknown) => {
        this.fail(error);
        this.loadItems();
      },
    });
  }

  upload(p: CatalogItem, input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      this.toast.open('The picture is too large. The limit is 5 MB.');
      return;
    }
    this.busy.set(true);
    this.api.setImage(p.id, file).subscribe({ next: (row) => this.replace(row), error: this.fail });
  }

  remove(p: CatalogItem) {
    if (!confirm(`Delete ${p.code} ${p.name}? Orders already taken keep it.`)) return;
    this.busy.set(true);
    this.api.remove(p.id).subscribe({
      next: () => {
        this.items.update((rows) => rows.filter((item) => item.id !== p.id));
        this.busy.set(false);
      },
      error: this.fail,
    });
  }

  importFrom(b: Brand) {
    this.busy.set(true);
    this.api.importFrom(b.id, this.importUrl.trim()).subscribe({
      next: (result) => {
        this.busy.set(false);
        this.importUrl = '';
        this.toast.open(`${result.added} products added${result.skipped ? `, ${result.skipped} skipped` : ''}${result.currency && result.currency !== b.currency ? `. The shop shows prices in ${result.currency}` : ''}`);
        this.loadItems();
        this.loadBrands(true);
      },
      error: this.fail,
    });
  }

  saveDelivery(b: Brand) {
    this.busy.set(true);
    const form = {
      ...brandFormOf(b),
      currency: this.delivery.currency.trim().toUpperCase(),
      delivery_fee: Number(this.delivery.delivery_fee) || 0,
      free_delivery_over: this.delivery.free_delivery_over ? Number(this.delivery.free_delivery_over) : null,
    };
    this.brandsApi.update(b.id, form).subscribe({
      next: () => {
        this.busy.set(false);
        this.toast.open('Delivery saved');
        this.loadBrands(true);
      },
      error: this.fail,
    });
  }
}
