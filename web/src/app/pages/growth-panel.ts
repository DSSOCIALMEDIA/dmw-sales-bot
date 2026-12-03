import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { RouterLink } from '@angular/router';
import { errorText } from '../core/auth';
import { GrowthApi, LeadGrowth, MONTHS, Occasion } from '../core/growth-api';
import { LeadDetail } from '../core/leads-api';

/** Lead panel: referral code, who referred this client, and the dates to remind them about. */
@Component({
  selector: 'app-growth-panel',
  imports: [FormsModule, RouterLink],
  template: `
    <section class="panel-section">
      <h3>Referrals and occasions</h3>
      @if (data(); as d) {
        @if (d.code) { <p>Referral code: <code>{{ d.code }}</code><span class="muted">, sent 30 days after delivery</span></p> }
        @if (d.referred_by; as r) {
          <p>Referred by <a [routerLink]="['/inbox', r.referrer?.id]">{{ r.referrer?.name || r.referrer?.handle || 'a client' }}</a> with <code>{{ r.code }}</code>.
            {{ r.status === 'CONVERTED' ? 'Booked.' : r.discount_percent + '% discount waits in the quote builder.' }}</p>
        }
        @if (d.referrals.length) {
          <p>Brought {{ d.referrals.length }} new client{{ d.referrals.length > 1 ? 's' : '' }}:
            @for (r of d.referrals; track r.id; let last = $last) {
              <a [routerLink]="['/inbox', r.referred?.id]">{{ r.referred?.name || r.referred?.handle || 'Client' }}</a>{{ r.status === 'CONVERTED' ? ' (booked)' : '' }}{{ last ? '' : ', ' }}
            }
          </p>
        }
        @if (d.quote_offer; as o) { <p class="muted"><span class="icon" aria-hidden="true">sell</span> {{ o.note }}: {{ o.percent }}% in the next quote.</p> }
        @if (d.upsell_clicks) { <p class="muted">Clicked Buy on merch {{ d.upsell_clicks }} time{{ d.upsell_clicks > 1 ? 's' : '' }}.</p> }

        <h4>Occasions</h4>
        @for (o of d.occasions; track o.id) {
          <div class="payment-row">
            <span class="chip" [class.chip-neutral]="!o.active">{{ o.day }} {{ months[o.month - 1].slice(0, 3) }}</span>
            <span>{{ o.label }}{{ o.active ? '' : ' (off)' }}</span>
            <span class="muted">{{ o.source === 'brief' ? 'from brief' : '' }}</span>
            <span class="row push-right">
              <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="toggle(o)">{{ o.active ? 'Turn off' : 'Turn on' }}</button>
              <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="remove(o)" aria-label="Delete occasion"><span class="icon" aria-hidden="true">delete</span></button>
            </span>
          </div>
        } @empty {
          <p class="muted">None saved. A reminder goes out 3 weeks before each date.</p>
        }
        <form class="occasion-form" (ngSubmit)="add()">
          <input class="input" name="label" placeholder="Wife's birthday" maxlength="120" [(ngModel)]="label" aria-label="Occasion" />
          <select class="input" name="day" [(ngModel)]="day" aria-label="Day">
            @for (n of days; track n) { <option [ngValue]="n">{{ n }}</option> }
          </select>
          <select class="input" name="month" [(ngModel)]="month" aria-label="Month">
            @for (m of months; track m; let i = $index) { <option [ngValue]="i + 1">{{ m }}</option> }
          </select>
          <button class="btn btn-secondary btn-small" type="submit" [disabled]="busy() || label.trim().length < 2">Add</button>
        </form>
      } @else {
        <div class="skeleton"></div>
      }
    </section>
  `,
})
export class GrowthPanel {
  private readonly api = inject(GrowthApi);
  private readonly toast = inject(MatSnackBar);
  readonly lead = input.required<LeadDetail>();
  readonly data = signal<LeadGrowth | null>(null);
  readonly busy = signal(false);
  readonly months = MONTHS;
  readonly days = Array.from({ length: 31 }, (_, i) => i + 1);
  label = '';
  day = 1;
  month = new Date().getMonth() + 1;

  constructor() {
    effect(() => {
      const id = this.lead().id;
      this.lead();
      untracked(() => this.api.forLead(id).subscribe({ next: (d) => this.data.set(d), error: () => this.data.set(null) }));
    });
  }

  private setOccasions(occasions: Occasion[]) {
    const d = this.data();
    if (d) this.data.set({ ...d, occasions });
    this.busy.set(false);
  }

  private fail = (error: unknown) => {
    this.busy.set(false);
    this.toast.open(errorText(error)[0]);
  };

  add() {
    this.busy.set(true);
    this.api.addOccasion(this.lead().id, { label: this.label.trim(), month: Number(this.month), day: Number(this.day) }).subscribe({
      next: (rows) => {
        this.setOccasions(rows);
        this.label = '';
        this.toast.open('Occasion saved');
      },
      error: this.fail,
    });
  }

  toggle(o: Occasion) {
    this.busy.set(true);
    this.api.updateOccasion(o.id, { label: o.label, month: o.month, day: o.day, active: !o.active }).subscribe({ next: (rows) => this.setOccasions(rows), error: this.fail });
  }

  remove(o: Occasion) {
    if (!confirm(`Delete ${o.label}?`)) return;
    this.busy.set(true);
    this.api.deleteOccasion(o.id).subscribe({ next: (rows) => this.setOccasions(rows), error: this.fail });
  }
}
