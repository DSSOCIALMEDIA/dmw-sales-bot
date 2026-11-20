import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AuthService } from '../core/auth';
import { ArtistScore, FILE_STATUS, OrderSummary, ProductionApi, STEP_LABEL } from '../core/production-api';
import { money } from '../core/quotes-api';

/** PDF screen 8: every order with its step and QC state, and the artist scores. */
@Component({
  selector: 'app-qc-page',
  imports: [DatePipe, RouterLink],
  template: `
    <div class="page-head">
      <div>
        <h1>QC and production</h1>
        <p class="muted">{{ isArtist() ? 'Your orders. Upload each step here and read the QC notes.' : 'Four gates per order. The client sees nothing until a gate passes.' }}</p>
      </div>
    </div>

    <div class="card table-wrap">
      <table class="table">
        <thead><tr><th>Client</th><th>Order</th><th>Step</th><th>Latest file</th><th>Artist</th><th>Delivery</th><th class="num">QC</th></tr></thead>
        <tbody>
          @for (o of orders(); track o.id) {
            <tr>
              <td><a [routerLink]="['/qc', o.id]">{{ o.client || 'Client' }}</a></td>
              <td>{{ o.summary }}@if (o.balance > 0) { <br /><span class="muted">Balance {{ fmt(o.balance, o.currency) }}</span> }</td>
              <td><span class="chip">{{ steps[o.step] }}</span></td>
              <td>@if (o.latest_file; as f) { <span [class]="status[f.status].tone">{{ f.kind }} v{{ f.version }}: {{ status[f.status].label }}</span> } @else { <span class="muted">None</span> }</td>
              <td>{{ o.artist?.name || 'Not assigned' }}</td>
              <td [class.text-danger]="o.late">{{ o.delivery_date ? (o.delivery_date | date: 'mediumDate') : 'Not set' }}@if (o.late) { <br /><strong>Late</strong> }</td>
              <td class="num">{{ o.qc_points }}</td>
            </tr>
          } @empty {
            <tr><td colspan="7" class="muted">{{ loading() ? 'Loading...' : isArtist() ? 'No orders are assigned to you yet.' : 'No booked orders yet. An order appears here once a payment is verified.' }}</td></tr>
          }
        </tbody>
      </table>
    </div>

    @if (!isArtist()) {
      <section class="card">
        <div class="card-header"><div><h2>Artist scores this month</h2><p>Each failed gate costs 10 points. An average under 80 is reviewed by the super admin.</p></div></div>
        <div class="card-body">
          @for (a of scores(); track a.artist_id) {
            <div class="payment-row">
              <strong>{{ a.name }}</strong>
              <span class="chip" [class.chip-success]="!a.needs_review" [class.chip-danger]="a.needs_review">{{ a.average }}</span>
              <span class="muted">{{ a.orders }} order(s){{ a.needs_review ? ', needs review' : '' }}</span>
            </div>
          } @empty {
            <p class="muted">No scores yet.</p>
          }
        </div>
      </section>
    }
  `,
})
export class QcPage {
  private readonly api = inject(ProductionApi);
  private readonly auth = inject(AuthService);
  readonly steps = STEP_LABEL;
  readonly status = FILE_STATUS;
  readonly orders = signal<OrderSummary[]>([]);
  readonly scores = signal<ArtistScore[]>([]);
  readonly loading = signal(true);
  readonly isArtist = computed(() => this.auth.role() === 'ARTIST');

  constructor() {
    this.api.list().subscribe({ next: (rows) => { this.orders.set(rows); this.loading.set(false); }, error: () => this.loading.set(false) });
    if (!this.isArtist()) this.api.scores().subscribe((rows) => this.scores.set(rows));
  }

  fmt(amount: number, currency: string) {
    return money(amount, currency);
  }
}
