import { DatePipe } from '@angular/common';
import { Component, computed, inject, OnDestroy, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { RouterLink } from '@angular/router';
import { AuthService, errorText } from '../core/auth';
import { CHANNELS, STAGES } from '../core/leads-api';
import { METHOD_LABEL, money, PendingPayment, QUOTE_STATUS, QuoteListRow, QuotesApi } from '../core/quotes-api';

/** PDF screen 6: payments waiting for a person, with the automatic checks, and every recent quote. */
@Component({
  selector: 'app-quotes-payments-page',
  imports: [DatePipe, FormsModule, RouterLink],
  template: `
    <div class="page-head">
      <div><h1>Quotes and Payments</h1><p class="muted">Only Shopify, or the super admin or finance after checking, can mark a payment as received.</p></div>
    </div>
    <nav class="tabs" aria-label="Sections">
      @if (canVerify()) {
        <button type="button" class="tab" [class.active]="tab() === 'payments'" (click)="tab.set('payments')">Payments to check ({{ pending().length }})</button>
      }
      <button type="button" class="tab" [class.active]="tab() === 'quotes'" (click)="tab.set('quotes')">Quotes</button>
    </nav>

    @if (tab() === 'payments' && canVerify()) {
      <div class="stack">
        @for (p of pending(); track p.id) {
          <article class="card payment-card">
            <div class="card-body payment-layout">
              <button class="proof-thumb" type="button" (click)="zoom.set(proofs()[p.id] || null)" [attr.aria-label]="'Open screenshot from ' + (p.quote.lead.name || 'client')">
                @if (proofs()[p.id]; as src) { <img [src]="src" alt="Payment screenshot" /> } @else { <span class="skeleton"></span> }
              </button>
              <div class="stack">
                <div class="row-between">
                  <div>
                    <h2>{{ p.quote.lead.name || p.quote.lead.handle || 'Client' }}</h2>
                    <p class="muted">{{ channels[p.quote.lead.channel].label }}, {{ stages[p.quote.lead.stage] }}, sent {{ p.created_at | date: 'short' }} by {{ p.submitted_via === 'portal' ? 'quote page' : 'chat' }}</p>
                  </div>
                  <span class="chip chip-warning">Pending</span>
                </div>
                <dl class="facts">
                  <dt>Expected</dt><dd><strong>{{ fmt(p.quote.upfront_amount, p.quote.currency) }}</strong> for {{ p.quote.summary }}</dd>
                  <dt>Client says</dt><dd>{{ fmt(p.amount, p.currency || p.quote.currency) }}, {{ methodLabel[p.method] || p.method }}, ref {{ p.reference || 'none' }}</dd>
                </dl>
                <ul class="check-list">
                  @for (c of p.checks_json.checks ?? []; track c.key) {
                    <li [class.check-ok]="c.ok" [class.check-bad]="!c.ok">
                      <span class="icon" aria-hidden="true">{{ c.ok ? 'check_circle' : 'cancel' }}</span>
                      <strong>{{ c.label }}</strong><span>{{ c.detail }}</span>
                    </li>
                  }
                </ul>
                @if (p.checks_json.ai) { <p class="muted">Read from the screenshot by AI. Always look at the image yourself.</p> }
                @if (rejecting() === p.id) {
                  <form class="row" (ngSubmit)="reject(p)">
                    <input class="input grow" name="reason" required minlength="3" maxlength="300" placeholder="Reason the client will see" [(ngModel)]="reason" />
                    <button class="btn btn-danger" type="submit" [disabled]="busy()">Reject</button>
                    <button class="btn btn-secondary" type="button" (click)="rejecting.set(null)">Cancel</button>
                  </form>
                } @else {
                  <div class="row">
                    <button class="btn btn-primary" type="button" [disabled]="busy()" (click)="verify(p)"><span class="icon" aria-hidden="true">verified</span>Verify payment</button>
                    <button class="btn btn-secondary" type="button" [disabled]="busy()" (click)="rejecting.set(p.id); reason = ''">Reject</button>
                    @if (isAdmin()) { <a class="btn btn-secondary" [routerLink]="['/inbox', p.quote.lead.id]">Open chat</a> }
                  </div>
                }
              </div>
            </div>
          </article>
        } @empty {
          <div class="card card-body empty"><span class="icon" aria-hidden="true">task_alt</span><p>No payments waiting. Shopify payments confirm themselves.</p></div>
        }
      </div>
    }

    @if (tab() === 'quotes') {
      <div class="card table-wrap">
        <table class="table">
          <thead><tr><th>Client</th><th>Quote</th><th class="num">Total</th><th class="num">Pay now</th><th>Status</th><th>Valid until</th><th>Payments</th></tr></thead>
          <tbody>
            @for (q of quotes(); track q.id) {
              <tr>
                <td>@if (isSales()) { <a [routerLink]="['/inbox', q.lead.id]">{{ q.lead.name || q.lead.handle || 'Client' }}</a> } @else { {{ q.lead.name || q.lead.handle || 'Client' }} }</td>
                <td>{{ q.summary }}</td>
                <td class="num">{{ fmt(q.total, q.currency) }}</td>
                <td class="num">{{ fmt(q.upfront_amount, q.currency) }}</td>
                <td><span [class]="status(q).tone">{{ status(q).label }}</span></td>
                <td>{{ q.valid_until | date: 'short' }}</td>
                <td>{{ q.payments.length ? q.payments.length + ' (' + verified(q) + ' verified)' : 'None' }}</td>
              </tr>
            } @empty {
              <tr><td colspan="7" class="muted">No quotes yet. Build one from a lead in the Design check stage.</td></tr>
            }
          </tbody>
        </table>
      </div>
    }

    @if (zoom(); as src) {
      <div class="dialog-scrim" (click)="zoom.set(null)" role="presentation">
        <div class="zoom" role="dialog" aria-modal="true" aria-label="Payment screenshot"><img [src]="src" alt="Payment screenshot" /></div>
      </div>
    }
  `,
})
export class QuotesPaymentsPage implements OnDestroy {
  private readonly api = inject(QuotesApi);
  private readonly auth = inject(AuthService);
  private readonly toast = inject(MatSnackBar);
  readonly channels = CHANNELS;
  readonly stages = STAGES;
  readonly methodLabel = METHOD_LABEL;
  readonly isAdmin = computed(() => this.auth.role() === 'SUPER_ADMIN');
  readonly isSales = computed(() => this.auth.role() === 'SUPER_ADMIN' || this.auth.role() === 'SELLER');
  readonly canVerify = computed(() => this.auth.role() === 'SUPER_ADMIN' || this.auth.role() === 'FINANCE');
  readonly tab = signal<'payments' | 'quotes'>(this.canVerify() ? 'payments' : 'quotes');
  readonly pending = signal<PendingPayment[]>([]);
  readonly quotes = signal<QuoteListRow[]>([]);
  readonly proofs = signal<Record<string, string>>({});
  readonly zoom = signal<string | null>(null);
  readonly rejecting = signal<string | null>(null);
  readonly busy = signal(false);
  reason = '';

  constructor() {
    this.load();
  }

  ngOnDestroy() {
    Object.values(this.proofs()).forEach((url) => URL.revokeObjectURL(url));
  }

  private load() {
    if (this.canVerify()) {
      this.api.pending().subscribe((list) => {
        this.pending.set(list);
        list.filter((p) => !this.proofs()[p.id]).forEach((p) =>
          this.api.proof(p.id).subscribe({ next: (blob) => this.proofs.update((all) => ({ ...all, [p.id]: URL.createObjectURL(blob) })) }),
        );
      });
    }
    this.api.recent().subscribe((list) => this.quotes.set(list));
  }

  fmt(amount: number | string, currency: string) {
    return money(amount, currency);
  }

  status(q: QuoteListRow) {
    const expired = q.status === 'SENT' && new Date(q.valid_until).getTime() < Date.now();
    return QUOTE_STATUS[expired ? 'EXPIRED' : q.status];
  }

  verified(q: QuoteListRow) {
    return q.payments.filter((p) => p.status === 'VERIFIED').length;
  }

  verify(p: PendingPayment) {
    this.busy.set(true);
    this.api.verify(p.id).subscribe({
      next: () => {
        this.busy.set(false);
        this.toast.open('Payment verified. The client has been told.');
        this.load();
      },
      error: (error) => {
        this.busy.set(false);
        this.toast.open(errorText(error)[0]);
      },
    });
  }

  reject(p: PendingPayment) {
    if (this.reason.trim().length < 3) return;
    this.busy.set(true);
    this.api.reject(p.id, this.reason.trim()).subscribe({
      next: () => {
        this.busy.set(false);
        this.rejecting.set(null);
        this.toast.open('Payment rejected. The client has been asked to send it again.');
        this.load();
      },
      error: (error) => {
        this.busy.set(false);
        this.toast.open(errorText(error)[0]);
      },
    });
  }
}
