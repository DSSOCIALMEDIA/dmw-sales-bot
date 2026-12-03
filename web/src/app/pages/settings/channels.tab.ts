import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { errorText } from '../../core/auth';
import { LeadsApi, WhatsAppStatus } from '../../core/leads-api';
import { MetaCard } from './meta-card';
import { ShopifyCard } from './shopify-card';
import { PlatformsCard } from './platforms-card';

@Component({
  selector: 'app-channels-tab',
  imports: [FormsModule, DatePipe, ShopifyCard, MetaCard, PlatformsCard],
  template: `
    @if (status(); as s) {
      <form class="stack" (ngSubmit)="save()">
        <section class="card">
          <div class="card-header">
            <div><h2>WhatsApp Cloud API</h2><p>Tokens are stored encrypted and are never shown again.</p></div>
            @if (s.enabled) {
              <span class="chip chip-success"><span class="icon" aria-hidden="true">check_circle</span>Connected</span>
            } @else {
              <span class="chip chip-neutral"><span class="icon" aria-hidden="true">radio_button_unchecked</span>Off</span>
            }
          </div>
          <div class="card-body stack">
            <div class="form-grid">
              <label class="field"><span>Phone number ID</span><input class="input" name="phone" [(ngModel)]="form.phone_number_id" /></label>
              <label class="field"><span>WhatsApp business account ID</span><input class="input" name="business" [(ngModel)]="form.business_account_id" /></label>
              <label class="field"><span>Graph API version</span><input class="input" name="version" [(ngModel)]="form.graph_version" /></label>
              <label class="field"><span>Access token</span><input class="input" type="password" name="token" autocomplete="off" [placeholder]="s.has_access_token ? 'Saved' : ''" [(ngModel)]="form.access_token" /></label>
              <label class="field"><span>App secret</span><input class="input" type="password" name="secret" autocomplete="off" [placeholder]="s.has_app_secret ? 'Saved' : ''" [(ngModel)]="form.app_secret" /></label>
              <label class="field"><span>Webhook verify token</span><input class="input" type="password" name="verify" autocomplete="off" [placeholder]="s.has_verify_token ? 'Saved' : 'Make up a long private word'" [(ngModel)]="form.verify_token" /></label>
            </div>
            <label class="row"><input type="checkbox" name="enabled" [(ngModel)]="form.enabled" /> Use this channel</label>
            @if (errors().length) {
              <div class="alert alert-danger" role="alert"><div>@for (e of errors(); track e) { <div>{{ e }}</div> }</div></div>
            }
            <div class="row">
              <button class="btn btn-primary" type="submit" [disabled]="busy()">Save</button>
              <button class="btn btn-secondary" type="button" [disabled]="busy()" (click)="test()">Test connection</button>
            </div>
          </div>
        </section>
        <section class="card">
          <div class="card-header"><h2>Webhook health</h2></div>
          <div class="card-body stack">
            <dl class="facts">
              <dt>Callback path</dt><dd><code>{{ s.webhook_path }}</code></dd>
              <dt>Last event</dt><dd>{{ s.last_webhook_at ? (s.last_webhook_at | date: 'medium') : 'None yet' }}</dd>
              <dt>Last problem</dt><dd>{{ s.last_error || 'None' }}</dd>
            </dl>
            <p class="muted">Meta needs a public HTTPS address. Add this path after your live API address.</p>
          </div>
        </section>
      </form>
      <app-meta-card name="instagram" />
      <app-meta-card name="messenger" />
      <app-platforms-card />
      <app-shopify-card />
    } @else {
      <div class="stack"><div class="skeleton"></div><div class="skeleton"></div></div>
    }
  `,
})
export class ChannelsTab {
  private readonly api = inject(LeadsApi);
  private readonly toast = inject(MatSnackBar);
  readonly status = signal<WhatsAppStatus | null>(null);
  readonly busy = signal(false);
  readonly errors = signal<string[]>([]);
  form = { enabled: false, phone_number_id: '', business_account_id: '', graph_version: 'v24.0', access_token: '', app_secret: '', verify_token: '' };

  constructor() {
    this.api.whatsappStatus().subscribe({ next: (status) => this.apply(status), error: (error) => this.errors.set(errorText(error)) });
  }

  private apply(status: WhatsAppStatus) {
    this.status.set(status);
    this.form = {
      enabled: status.enabled,
      phone_number_id: status.phone_number_id,
      business_account_id: status.business_account_id,
      graph_version: status.graph_version,
      access_token: '',
      app_secret: '',
      verify_token: '',
    };
  }

  save() {
    this.busy.set(true);
    this.errors.set([]);
    this.api.saveWhatsapp(this.form).subscribe({
      next: (status) => {
        this.apply(status);
        this.toast.open('WhatsApp settings saved');
        this.busy.set(false);
      },
      error: (error) => {
        this.errors.set(errorText(error));
        this.busy.set(false);
      },
    });
  }

  test() {
    this.busy.set(true);
    this.errors.set([]);
    this.api.testWhatsapp().subscribe({
      next: (result) => {
        this.toast.open(`Connected: ${result.verified_name ?? ''} ${result.display_phone_number ?? ''}`.trim());
        this.busy.set(false);
      },
      error: (error) => {
        this.errors.set(errorText(error));
        this.busy.set(false);
      },
    });
  }
}
