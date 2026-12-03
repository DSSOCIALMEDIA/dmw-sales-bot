import { DatePipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, inject, input, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { errorText } from '../../core/auth';

interface MetaStatus {
  enabled: boolean;
  account_id: string;
  graph_version: string;
  human_agent_approved: boolean;
  has_access_token: boolean;
  has_app_secret: boolean;
  has_verify_token: boolean;
  token_refreshable: boolean;
  token_expires_at: string | null;
  token_days_left: number | null;
  last_webhook_at: string | null;
  last_error: string | null;
  webhook_path: string;
}

/** Instagram or Messenger connection. Secrets are write-only: blank keeps the saved value. */
@Component({
  selector: 'app-meta-card',
  imports: [FormsModule, DatePipe],
  template: `
    <section class="card">
      <div class="card-header">
        <div>
          <h2>{{ name() === 'instagram' ? 'Instagram' : 'Facebook Messenger' }}</h2>
          <p>{{ name() === 'instagram' ? 'Instagram API with Unified Login (EAA token) or Instagram Login (IG token). Professional account needed. App secret: App settings, Basic.' : 'Messenger Platform with a Page access token.' }}</p>
        </div>
        @if (status()?.enabled) {
          <span class="chip chip-success"><span class="icon" aria-hidden="true">check_circle</span>Connected</span>
        } @else {
          <span class="chip chip-neutral"><span class="icon" aria-hidden="true">radio_button_unchecked</span>Off</span>
        }
      </div>
      @if (status(); as s) {
        <form class="card-body stack" (ngSubmit)="save()">
          <div class="form-grid">
            <label class="field"><span>{{ name() === 'instagram' ? 'Instagram account ID' : 'Facebook Page ID' }}</span><input class="input" name="account" inputmode="numeric" [(ngModel)]="form.account_id" /></label>
            <label class="field"><span>Graph API version</span><input class="input" name="version" [(ngModel)]="form.graph_version" /></label>
            <label class="field"><span>{{ name() === 'instagram' ? 'Instagram access token' : 'Page access token' }}</span><input class="input" type="password" name="token" autocomplete="off" [placeholder]="s.has_access_token ? 'Saved' : ''" [(ngModel)]="form.access_token" /></label>
            <label class="field"><span>App secret</span><input class="input" type="password" name="secret" autocomplete="off" [placeholder]="s.has_app_secret ? 'Saved' : ''" [(ngModel)]="form.app_secret" /></label>
            <label class="field"><span>Webhook verify token</span><input class="input" type="password" name="verify" autocomplete="off" [placeholder]="s.has_verify_token ? 'Saved' : 'Make up a long private word'" [(ngModel)]="form.verify_token" /></label>
          </div>
          <label class="row"><input type="checkbox" name="enabled" [(ngModel)]="form.enabled" /> Use this channel</label>
          <label class="row"><input type="checkbox" name="human" [(ngModel)]="form.human_agent_approved" /> Meta approved the human agent tag (a person may reply up to 7 days, the bot never does)</label>
          <dl class="facts">
            <dt>Callback path</dt><dd><code>{{ s.webhook_path }}</code></dd>
            <dt>Last event</dt><dd>{{ s.last_webhook_at ? (s.last_webhook_at | date: 'medium') : 'None yet' }}</dd>
            @if (s.token_refreshable) {
              <dt>Token</dt><dd>{{ s.token_expires_at ? 'Valid until ' + (s.token_expires_at | date: 'mediumDate') + ' (' + s.token_days_left + ' days). Renewed by itself.' : s.has_access_token ? 'Renewed by itself one day after saving.' : 'Not saved' }}</dd>
            }
            <dt>Last problem</dt><dd>{{ s.last_error || 'None' }}</dd>
          </dl>
          @if (errors().length) {
            <div class="alert alert-danger" role="alert"><div>@for (e of errors(); track e) { <div>{{ e }}</div> }</div></div>
          }
          <div class="row">
            <button class="btn btn-primary" type="submit" [disabled]="busy()">Save</button>
            <button class="btn btn-secondary" type="button" [disabled]="busy()" (click)="test()">Test connection</button>
            @if (s.token_refreshable && s.has_access_token) { <button class="btn btn-ghost" type="button" [disabled]="busy()" (click)="refresh()">Renew token now</button> }
          </div>
        </form>
      } @else if (errors().length) {
        <div class="card-body"><div class="alert alert-danger" role="alert"><div>@for (e of errors(); track e) { <div>{{ e }}</div> }</div></div></div>
      } @else {
        <div class="card-body"><div class="skeleton"></div></div>
      }
    </section>
  `,
})
export class MetaCard implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly toast = inject(MatSnackBar);
  readonly name = input.required<'instagram' | 'messenger'>();
  readonly status = signal<MetaStatus | null>(null);
  readonly busy = signal(false);
  readonly errors = signal<string[]>([]);
  form = { enabled: false, account_id: '', graph_version: 'v24.0', human_agent_approved: false, access_token: '', app_secret: '', verify_token: '' };

  ngOnInit() {
    this.http.get<MetaStatus>(this.url()).subscribe({ next: (s) => this.apply(s), error: (e) => this.errors.set(errorText(e)) });
  }

  private url(extra = '') {
    return `/api/admin/channels/meta/${this.name()}${extra}`;
  }

  private apply(s: MetaStatus) {
    this.status.set(s);
    this.form = { enabled: s.enabled, account_id: s.account_id, graph_version: s.graph_version, human_agent_approved: s.human_agent_approved, access_token: '', app_secret: '', verify_token: '' };
  }

  private run<T>(call: ReturnType<HttpClient['post']>, done: (result: T) => void) {
    this.busy.set(true);
    this.errors.set([]);
    call.subscribe({
      next: (result) => {
        this.busy.set(false);
        done(result as T);
      },
      error: (e) => {
        this.busy.set(false);
        this.errors.set(errorText(e));
      },
    });
  }

  save() {
    const body = { ...this.form, access_token: this.form.access_token || undefined, app_secret: this.form.app_secret || undefined, verify_token: this.form.verify_token || undefined };
    this.run<MetaStatus>(this.http.put(this.url(), body), (s) => {
      this.apply(s);
      this.toast.open('Saved');
    });
  }

  test() {
    this.run<{ name?: string; username?: string }>(this.http.post(this.url('/test'), {}), (r) => this.toast.open(`Connected: ${r.username ?? r.name ?? 'OK'}`));
  }

  refresh() {
    this.run<MetaStatus>(this.http.post(this.url('/refresh'), {}), (s) => {
      this.apply(s);
      this.toast.open('Token renewed');
    });
  }
}
