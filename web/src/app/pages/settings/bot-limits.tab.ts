import { KeyValuePipe } from '@angular/common';
import { Component, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { errorText } from '../../core/auth';
import { BotSettings } from '../../core/models';
import { SettingsApi } from '../../core/settings-api';

@Component({
  selector: 'app-bot-limits-tab',
  imports: [FormsModule, KeyValuePipe],
  template: `
    @if (settings(); as s) {
      <form class="stack" (input)="dirty.set(true)" (ngSubmit)="save(s)">
        <section class="card">
          <div class="card-header">
            <div><h2>Bot price limit</h2><p>Above this total, the chat goes to a person.</p></div>
          </div>
          <div class="card-body form-grid">
            @for (entry of s.max_bot_total | keyvalue; track entry.key) {
              <label class="field"><span>Maximum total ({{ entry.key }})</span><input class="input" type="number" min="0" [name]="'max' + entry.key" [(ngModel)]="s.max_bot_total[entry.key]" /></label>
            }
          </div>
        </section>

        <section class="card">
          <div class="card-header"><div><h2>Upfront payment</h2><p>Split payment is only switched on by the super admin.</p></div></div>
          <div class="card-body form-grid">
            <label class="field"><span>Default upfront (percent)</span><input class="input" type="number" name="upfront" [(ngModel)]="s.upfront_default_percent" /></label>
            <label class="field"><span>Split first payment (percent)</span><input class="input" type="number" name="split" [(ngModel)]="s.split_payment_percent" /></label>
            @for (entry of s.split_payment_above | keyvalue; track entry.key) {
              <label class="field"><span>Split allowed above ({{ entry.key }})</span><input class="input" type="number" min="0" [name]="'split' + entry.key" [(ngModel)]="s.split_payment_above[entry.key]" /></label>
            }
          </div>
        </section>

        <section class="card">
          <div class="card-header"><div><h2>Payment details for clients</h2><p>Shown on the quote page after the client agrees. Write your bank and Easypaisa details here.</p></div></div>
          <div class="card-body">
            <label class="field"><span>Payment instructions</span><textarea class="input" name="payInfo" rows="5" maxlength="2000" placeholder="Bank: ... Account title: ... IBAN: ...&#10;Easypaisa: 03xx xxxxxxx (Account name)" [(ngModel)]="s.payment_instructions"></textarea></label>
          </div>
        </section>

        <section class="card">
          <div class="card-header"><div><h2>Follow-ups and handover</h2><p>Times use the client's own time zone.</p></div></div>
          <div class="card-body form-grid">
            <label class="field"><span>Send from</span><input class="input" type="time" name="start" [(ngModel)]="s.send_window_start" /></label>
            <label class="field"><span>Send until</span><input class="input" type="time" name="end" [(ngModel)]="s.send_window_end" /></label>
            <label class="field"><span>Maximum touches per stage</span><input class="input" type="number" name="touches" [(ngModel)]="s.max_touches_per_stage" /></label>
            <label class="field"><span>Qualified from score</span><input class="input" type="number" name="score" [(ngModel)]="s.qualified_min_score" /></label>
            <label class="field"><span>Team replies within (hours)</span><input class="input" type="number" name="reply" [(ngModel)]="s.handover_reply_hours" /></label>
            <label class="field"><span>Portfolio link (for follow-ups)</span><input class="input" type="url" name="portfolio" placeholder="https://..." [(ngModel)]="s.portfolio_url" /></label>
            <label class="field"><span>Reviews link</span><input class="input" type="url" name="reviews" placeholder="https://..." [(ngModel)]="s.reviews_url" /></label>
            <label class="field"><span>Shop link</span><input class="input" type="url" name="shop" placeholder="https://digitalmaker.world" [(ngModel)]="s.shop_url" /></label>
          </div>
          <div class="card-body">
            <label class="row"><input type="checkbox" name="fuAuto" [ngModel]="s.followups_auto !== false" (ngModelChange)="s.followups_auto = $event" /> Send follow-ups automatically. When off, every touch becomes a manual task.</label>
            <label class="row"><input type="checkbox" name="tiktok" [ngModel]="s.tiktok_enabled === true" (ngModelChange)="s.tiktok_enabled = $event" /> Turn on TikTok chats (beta). The client must write first. Paste the chat with Add chat in the Inbox; replies are sent by hand in TikTok.</label>
            <p class="muted">A touch that needs a link you have not filled in is skipped.</p>
          </div>
        </section>

        <section class="card">
          <div class="card-header"><div><h2>Growth</h2><p>Merch and prints, referral codes, occasion and cart reminders. Prices always come from Shopify.</p></div></div>
          <div class="card-body form-grid">
            <label class="field"><span>Friend's referral discount (percent)</span><input class="input" type="number" min="0" max="50" name="refDiscount" [ngModel]="s.referral_discount_percent ?? 10" (ngModelChange)="s.referral_discount_percent = $event" /></label>
            <label class="field"><span>Referrer's reward on next order (percent)</span><input class="input" type="number" min="0" max="50" name="refReward" [ngModel]="s.referral_reward_percent ?? 10" (ngModelChange)="s.referral_reward_percent = $event" /></label>
            <label class="field"><span>Occasion reminder (days before)</span><input class="input" type="number" min="7" max="60" name="occDays" [ngModel]="s.occasion_reminder_days ?? 21" (ngModelChange)="s.occasion_reminder_days = $event" /></label>
            <label class="field"><span>Cart reminder after (minutes)</span><input class="input" type="number" min="30" max="1440" name="cartMin" [ngModel]="s.checkout_reminder_minutes ?? 60" (ngModelChange)="s.checkout_reminder_minutes = $event" /></label>
          </div>
          <div class="card-body">
            <label class="row"><input type="checkbox" name="upsell" [ngModel]="s.upsell_enabled !== false" (ngModelChange)="s.upsell_enabled = $event" /> Show merch and prints on the client's page after delivery.</label>
          </div>
        </section>

        @if (errors().length) {
          <div class="alert alert-danger" role="alert">
            <span class="icon" aria-hidden="true">error</span>
            <div>Could not save:<ul>@for (text of errors(); track text) { <li>{{ text }}</li> }</ul></div>
          </div>
        }
        <div class="publish-bar">
          <span class="muted">Every change is written to the audit log.</span>
          <button class="btn btn-primary push-right" type="submit" [disabled]="!dirty() || busy()">Save limits</button>
        </div>
      </form>
    } @else {
      <div class="stack"><div class="skeleton"></div><div class="skeleton"></div></div>
    }
  `,
})
export class BotLimitsTab implements OnInit {
  private readonly api = inject(SettingsApi);
  private readonly toast = inject(MatSnackBar);
  readonly settings = signal<BotSettings | null>(null);
  readonly dirty = signal(false);
  readonly busy = signal(false);
  readonly errors = signal<string[]>([]);

  ngOnInit() {
    this.api.botSettings().subscribe({
      next: (row) => this.settings.set(row.data),
      error: (error) => this.errors.set(errorText(error)),
    });
  }

  save(settings: BotSettings) {
    this.busy.set(true);
    this.errors.set([]);
    this.api.saveBotSettings(settings).subscribe({
      next: () => {
        this.toast.open('Bot limits saved');
        this.dirty.set(false);
        this.busy.set(false);
      },
      error: (error) => {
        this.errors.set(errorText(error));
        this.busy.set(false);
      },
    });
  }
}
