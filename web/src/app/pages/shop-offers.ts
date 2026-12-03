import { Component, effect, ElementRef, inject, input, signal, untracked, viewChildren } from '@angular/core';
import { errorText } from '../core/auth';
import { drawMockup, GrowthApi, loadImage, PortalShop } from '../core/growth-api';

/**
 * Client quote page, after delivery (PDF Phase 2): the client's own artwork on merch and prints,
 * with Shopify prices and a Buy button that opens Shopify checkout. Also asks, once, whether we
 * may sell prints of the artwork to others.
 */
@Component({
  selector: 'app-shop-offers',
  template: `
    @if (shop(); as s) {
      @if (s.available) {
        @if (s.products.length) {
          <section class="portal-card" id="shop">
            <h2>Your artwork on products</h2>
            <p class="muted">See how your artwork looks on these products. Prices and payment are on our Shopify store.</p>
            <div class="offer-grid">
              @for (p of s.products; track p.id) {
                <article class="offer-card">
                  @if (p.mockup_url) {
                    <canvas #mock [attr.data-id]="p.id" [attr.aria-label]="'Your artwork on ' + p.title" role="img"></canvas>
                  } @else if (p.image_url) {
                    <img [src]="p.image_url" [alt]="p.title" loading="lazy" />
                  }
                  <div class="stack">
                    <strong>{{ p.title }}{{ p.variant_title ? ', ' + p.variant_title : '' }}</strong>
                    <span>{{ p.price_text }}</span>
                    <a class="btn btn-primary" [href]="p.buy_url" target="_blank" rel="noopener"><span class="icon" aria-hidden="true">shopping_bag</span>Buy</a>
                  </div>
                </article>
              }
            </div>
            <p class="muted">Your artwork is printed from the file of this order. You will see the final price, shipping and tax at checkout.</p>
          </section>
        }
        <section class="portal-card">
          <h2>Prints for others</h2>
          @if (s.resale_allowed === null) {
            <p>May we sell prints of this artwork in our shop? Your name and photos are never shown. You can say no, and nothing changes for your order.</p>
            <div class="row">
              <button class="btn btn-secondary" type="button" [disabled]="busy()" (click)="answer(true)">Yes, you may</button>
              <button class="btn btn-secondary" type="button" [disabled]="busy()" (click)="answer(false)">No, keep it private</button>
            </div>
          } @else {
            <p class="muted"><span class="icon" aria-hidden="true">task_alt</span> {{ s.resale_allowed ? 'Thank you. We may sell prints of this artwork.' : 'Understood. This artwork stays private.' }}</p>
          }
        </section>
      }
      @if (error()) { <div class="alert alert-danger" role="alert">{{ error() }}</div> }
    }
  `,
})
export class ShopOffers {
  private readonly api = inject(GrowthApi);
  readonly token = input.required<string>();
  /** Changes when the order changes (for example after delivery), so the offers load again. */
  readonly version = input<string | null>(null);
  readonly shop = signal<PortalShop | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  private readonly canvases = viewChildren<ElementRef<HTMLCanvasElement>>('mock');

  constructor() {
    effect(() => {
      const token = this.token();
      this.version();
      untracked(() => this.api.portalShop(token).subscribe({ next: (s) => this.shop.set(s), error: () => this.shop.set(null) }));
    });
    effect(() => {
      const list = this.canvases();
      const shop = this.shop();
      if (shop?.available && list.length) untracked(() => void this.paint(shop, list));
    });
  }

  private async paint(shop: PortalShop, list: readonly ElementRef<HTMLCanvasElement>[]) {
    if (!shop.art_url) return;
    let art: HTMLImageElement;
    try {
      art = await loadImage(shop.art_url);
    } catch {
      return;
    }
    for (const ref of list) {
      const product = shop.products.find((p) => p.id === ref.nativeElement.dataset['id']);
      if (product?.mockup_url) await drawMockup(ref.nativeElement, product.mockup_url, art, product.print_area).catch(() => undefined);
    }
    // The merch reminder links here with #shop.
    if (location.hash === '#shop') document.getElementById('shop')?.scrollIntoView({ behavior: 'smooth' });
  }

  answer(allowed: boolean) {
    this.busy.set(true);
    this.error.set('');
    this.api.setResale(this.token(), allowed).subscribe({
      next: (s) => {
        this.shop.set(s);
        this.busy.set(false);
      },
      error: (error) => {
        this.error.set(errorText(error)[0]);
        this.busy.set(false);
      },
    });
  }
}
