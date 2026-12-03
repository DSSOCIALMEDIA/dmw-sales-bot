import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Subject, debounceTime } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AuthService, errorText } from '../core/auth';
import { BrandFilter } from '../core/brand-filter';
import { ACTION_LABELS, CatalogApi, CodOrder, CodStatus, STATUS_LABELS } from '../core/catalog-api';
import { BrandSelect } from '../layout/brand-select';

const TABS: CodStatus[] = ['PLACED', 'CONFIRMED', 'SHIPPED', 'DELIVERED', 'CANCELLED'];

/** Phase 13: cash on delivery orders taken by the bot. The team calls, confirms, sends and closes them. */
@Component({
  selector: 'app-orders-page',
  imports: [DatePipe, FormsModule, RouterLink, BrandSelect],
  template: `
    <div class="page-head">
      <div class="row-between">
        <div>
          <h1>Orders</h1>
          <p>Cash on delivery orders the bot took. Call the client, then confirm, send and close each order.</p>
        </div>
        <div class="row wrap">
          <app-brand-select (changed)="load()" />
          <button class="btn btn-secondary" type="button" (click)="download()"><span class="icon" aria-hidden="true">download</span>Export CSV</button>
        </div>
      </div>
    </div>

    <div class="stack">
      <div class="row wrap orders-bar">
        <div class="tabs" role="tablist">
          @for (t of tabs; track t) {
            <button class="tab" type="button" role="tab" [attr.aria-selected]="status() === t" [class.active]="status() === t" (click)="setStatus(t)">
              {{ labels[t] }} <span class="tab-count">{{ counts()[t] ?? 0 }}</span>
            </button>
          }
        </div>
        <input class="input orders-search" type="search" placeholder="Search number, name, phone or city" aria-label="Search orders" [(ngModel)]="q" (ngModelChange)="search.next()" />
      </div>

      @for (o of orders(); track o.id) {
        <section class="card cod-card">
          <div class="card-header row-between">
            <div class="row wrap">
              <h2>#{{ o.number }}</h2>
              <span class="chip" [class]="'chip status-' + o.status.toLowerCase()">{{ labels[o.status] }}</span>
              @if (o.brand; as b) { <span class="chip brand-chip"><span class="brand-dot" aria-hidden="true" [style.background]="b.color"></span>{{ b.name }}</span> }
              <small class="muted">{{ (o.placed_at || o.created_at) | date: 'short' }}</small>
            </div>
            <strong class="cod-total">{{ money(o.total, o.currency) }}</strong>
          </div>
          <div class="card-body cod-body">
            <div class="stack-tight">
              <strong>{{ o.customer_name }}</strong>
              <a [href]="'tel:+' + o.phone">+{{ o.phone }}</a>
              <span>{{ o.address }}, {{ o.city }}</span>
              @if (o.lead) { <a class="muted" [routerLink]="['/inbox', o.lead.id]"><span class="icon" aria-hidden="true">forum</span> Open chat</a> }
            </div>
            <div class="stack-tight">
              <ul class="cod-items">
                @for (item of o.items; track $index) {
                  <li><span>{{ item.quantity }} x {{ item.name }}{{ item.option ? ' (' + item.option + ')' : '' }}</span><span>{{ money(item.line_total, o.currency) }}</span></li>
                }
                <li class="muted"><span>Delivery</span><span>{{ o.delivery_fee ? money(o.delivery_fee, o.currency) : 'Free' }}</span></li>
              </ul>
              @if (o.tracking) { <small>Tracking: {{ o.tracking }}</small> }
              @if (o.cancel_reason) { <small class="muted">Cancelled: {{ o.cancel_reason }}</small> }
              @if (o.notes) { <small class="muted">Note: {{ o.notes }}</small> }
            </div>
          </div>
          @if (canAct() && o.next.length) {
            <div class="card-body cod-actions">
              @if (acting() === o.id) {
                <form class="stack" (ngSubmit)="apply(o)">
                  @if (action() === 'SHIPPED') {
                    <label class="field"><span>Tracking number (optional)</span><input class="input" name="tracking" maxlength="100" placeholder="TCS 123456789" [(ngModel)]="tracking" /></label>
                  }
                  @if (action() === 'CANCELLED') {
                    <label class="field"><span>Why is it cancelled?</span><input class="input" name="reason" maxlength="300" placeholder="The client did not answer the call." [(ngModel)]="reason" required /></label>
                  }
                  <label class="row"><input type="checkbox" name="notify" [(ngModel)]="notify" /> Send the update to the client in the chat</label>
                  <div class="row">
                    <button class="btn" [class.btn-primary]="action() !== 'CANCELLED'" [class.btn-danger]="action() === 'CANCELLED'" type="submit" [disabled]="busy() || (action() === 'CANCELLED' && !reason.trim())">{{ actionLabels[action()!] }}</button>
                    <button class="btn btn-ghost" type="button" (click)="acting.set(null)">Back</button>
                  </div>
                </form>
              } @else {
                <div class="row wrap">
                  @for (next of o.next; track next) {
                    <button class="btn btn-small" [class.btn-primary]="next !== 'CANCELLED'" [class.btn-secondary]="next === 'CANCELLED'" type="button" [disabled]="busy()" (click)="start(o, next)">{{ actionLabels[next] }}</button>
                  }
                </div>
              }
            </div>
          }
        </section>
      } @empty {
        @if (loaded()) {
          <section class="card"><div class="card-body empty-state"><span class="icon" aria-hidden="true">local_shipping</span><p>No {{ labels[status()].toLowerCase() }} orders.</p></div></section>
        } @else {
          <div class="skeleton"></div>
        }
      }
    </div>
  `,
})
export class OrdersPage {
  private readonly api = inject(CatalogApi);
  private readonly filter = inject(BrandFilter);
  private readonly toast = inject(MatSnackBar);
  private readonly auth = inject(AuthService);
  readonly canAct = computed(() => this.auth.role() === 'SUPER_ADMIN' || this.auth.role() === 'SELLER');
  readonly tabs = TABS;
  readonly labels = STATUS_LABELS;
  readonly actionLabels = ACTION_LABELS;
  readonly status = signal<CodStatus>('PLACED');
  readonly orders = signal<CodOrder[]>([]);
  readonly counts = signal<Partial<Record<CodStatus, number>>>({});
  readonly loaded = signal(false);
  readonly busy = signal(false);
  readonly acting = signal<string | null>(null);
  readonly action = signal<CodStatus | null>(null);
  readonly search = new Subject<void>();
  q = '';
  tracking = '';
  reason = '';
  notify = true;

  constructor() {
    this.search.pipe(debounceTime(300), takeUntilDestroyed()).subscribe(() => this.load());
    this.load();
  }

  private filters() {
    return { brand_id: this.filter.selected(), status: this.status(), q: this.q.trim() };
  }

  load() {
    this.api.orders(this.filters()).subscribe({
      next: ({ orders, counts }) => {
        this.orders.set(orders);
        this.counts.set(counts);
        this.loaded.set(true);
      },
      error: (error: unknown) => {
        this.loaded.set(true);
        this.toast.open(errorText(error)[0]);
      },
    });
  }

  setStatus(status: CodStatus) {
    this.status.set(status);
    this.acting.set(null);
    this.loaded.set(false);
    this.load();
  }

  money(value: number, currency: string) {
    return `${currency} ${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
  }

  start(o: CodOrder, next: CodStatus) {
    this.action.set(next);
    this.tracking = o.tracking ?? '';
    this.reason = '';
    this.notify = true;
    this.acting.set(o.id);
  }

  apply(o: CodOrder) {
    const status = this.action();
    if (!status) return;
    this.busy.set(true);
    this.api.setStatus(o.id, { status, tracking: this.tracking.trim() || undefined, reason: this.reason.trim() || undefined, notify: this.notify }).subscribe({
      next: ({ order, notice }) => {
        this.busy.set(false);
        this.acting.set(null);
        this.toast.open(notice ? `Order #${order.number} is ${this.labels[order.status].toLowerCase()}. The client was not messaged: ${notice}` : `Order #${order.number} is ${this.labels[order.status].toLowerCase()}`, undefined, { duration: notice ? 8000 : 4000 });
        this.load();
      },
      error: (error: unknown) => {
        this.busy.set(false);
        this.toast.open(errorText(error)[0]);
      },
    });
  }

  download() {
    this.api.exportCsv(this.filters()).subscribe({
      next: (blob) => {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `orders-${this.status().toLowerCase()}.csv`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      },
      error: (error: unknown) => this.toast.open(errorText(error)[0]),
    });
  }
}
