import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { errorText } from '../../core/auth';
import { QuotesApi, ShopifyStatus } from '../../core/quotes-api';

/** Shopify store connection for Draft Orders and payment links. */
@Component({
  selector: 'app-shopify-card',
  imports: [FormsModule, DatePipe],
  template: `
    @if (status(); as s) {
      <form class="card" (ngSubmit)="save()">
        <div class="card-header">
          <div><h2>Shopify payments</h2><p>Each quote becomes a Shopify Draft Order. Its invoice link is the client's payment link.</p></div>
          @if (s.ready) {
            <span class="chip chip-success"><span class="icon" aria-hidden="true">check_circle</span>Connected</span>
          } @else {
            <span class="chip chip-neutral"><span class="icon" aria-hidden="true">radio_button_unchecked</span>Off</span>
          }
        </div>
        <div class="card-body stack">
          <div class="form-grid">
            <label class="field"><span>Store address</span><input class="input" name="shop" placeholder="your-store.myshopify.com" [(ngModel)]="form.shop_domain" /></label>
            <label class="field"><span>API version</span><input class="input" name="apiVersion" [(ngModel)]="form.api_version" /></label>
            <label class="field"><span>Client ID</span><input class="input" name="clientId" autocomplete="off" [(ngModel)]="form.client_id" /></label>
            <label class="field"><span>Client secret</span><input class="input" type="password" name="clientSecret" autocomplete="off" [placeholder]="s.has_client_secret ? 'Saved' : 'From the Dev Dashboard'" [(ngModel)]="form.client_secret" /></label>
            <label class="field"><span>Admin API token (only for an older store app)</span><input class="input" type="password" name="adminToken" autocomplete="off" [placeholder]="s.has_admin_token ? 'Saved' : 'shpat_... (optional)'" [(ngModel)]="form.admin_token" /></label>
          </div>
          <p class="muted">The app needs the scopes write_draft_orders and read_orders. Payments are checked with Shopify every 2 minutes, so it works before the bot is online.</p>
          <label class="row"><input type="checkbox" name="enabled" [(ngModel)]="form.enabled" /> Make Shopify payment links for quotes</label>
          <dl class="facts">
            <dt>Last success</dt><dd>{{ s.last_ok_at ? (s.last_ok_at | date: 'medium') : 'None yet' }}</dd>
            <dt>Last problem</dt><dd>{{ s.last_error || 'None' }}</dd>
            <dt>Webhook path</dt><dd><code>{{ s.webhook_path }}</code> (orders/paid, after the bot is online)</dd>
          </dl>
          @if (error()) { <div class="alert alert-danger" role="alert">{{ error() }}</div> }
          <div class="row">
            <button class="btn btn-primary" type="submit" [disabled]="busy()">Save</button>
            <button class="btn btn-secondary" type="button" [disabled]="busy() || !s.ready" (click)="test()">Test connection</button>
          </div>
        </div>
      </form>
    }
  `,
})
export class ShopifyCard {
  private readonly api = inject(QuotesApi);
  private readonly toast = inject(MatSnackBar);
  readonly status = signal<ShopifyStatus | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  form = { enabled: false, shop_domain: '', api_version: '2026-10', client_id: '', client_secret: '', admin_token: '' };

  constructor() {
    this.api.shopify().subscribe({ next: (s) => this.apply(s), error: (error) => this.error.set(errorText(error)[0]) });
  }

  private apply(s: ShopifyStatus) {
    this.status.set(s);
    this.form = { enabled: s.enabled, shop_domain: s.shop_domain, api_version: s.api_version, client_id: s.client_id, client_secret: '', admin_token: '' };
  }

  save() {
    this.busy.set(true);
    this.error.set('');
    this.api.saveShopify(this.form).subscribe({
      next: (s) => {
        this.apply(s);
        this.busy.set(false);
        this.toast.open('Shopify settings saved');
      },
      error: (error) => {
        this.error.set(errorText(error)[0]);
        this.busy.set(false);
      },
    });
  }

  test() {
    this.busy.set(true);
    this.error.set('');
    this.api.testShopify().subscribe({
      next: (shop) => {
        this.busy.set(false);
        this.toast.open(`Connected to ${shop.name} (${shop.currencyCode})`);
        this.api.shopify().subscribe((s) => this.status.set(s));
      },
      error: (error) => {
        this.error.set(errorText(error)[0]);
        this.busy.set(false);
        this.api.shopify().subscribe((s) => this.status.set(s));
      },
    });
  }
}
