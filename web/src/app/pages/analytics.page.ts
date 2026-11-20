import { DatePipe, DecimalPipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../core/auth';
import { CHANNELS } from '../core/leads-api';

interface Ratio {
  pct: number | null;
  part: number;
  whole: number;
}
interface Report {
  range: { from: string; to: string; weeks: number };
  weeks: { start: string; leads: number; qualified: number; paid: number; first_reply_median_seconds: number | null; revenue: Partial<Record<string, number>> }[];
  kpis: {
    first_reply: { median_seconds: number | null; under_minute_pct: number | null; n: number };
    lead_to_qualified: Ratio;
    qualified_to_paid: Ratio;
    average_order_value: { art_type: string; currency: string; average: number; orders: number }[];
    followup_win: Ratio;
    lost_reasons: { reason: string; count: number }[];
    upfront_collection_hours: { median: number | null; n: number };
    qc_first_pass: Ratio;
    revisions_per_order: { average: number | null; n: number };
    on_time_delivery: Ratio;
    repeat_rate: Ratio;
    upsell_rate: Ratio;
    refund_rate: null;
    review_score: null;
  };
  by_channel: { channel: string; leads: number; paid: number }[];
}

/** PDF Section 12: the weekly numbers. Every figure is counted from real chats, quotes, payments and orders. */
@Component({
  selector: 'app-analytics-page',
  imports: [DatePipe, DecimalPipe, FormsModule],
  template: `
    <div class="page-head">
      <div><h1>Analytics</h1><p class="muted">Weeks start on Monday. Test conversations are never counted.</p></div>
      <select class="input" aria-label="Period" [(ngModel)]="weeks" (ngModelChange)="load()">
        <option [ngValue]="4">Last 4 weeks</option><option [ngValue]="8">Last 8 weeks</option><option [ngValue]="12">Last 12 weeks</option><option [ngValue]="26">Last 26 weeks</option>
      </select>
    </div>
    @if (error()) { <div class="alert alert-danger" role="alert">{{ error() }}</div> }
    @if (report(); as r) {
      <h2 class="section-title">Sales</h2>
      <div class="kpi-grid">
        <div class="kpi"><span>First reply time</span><strong>{{ duration(r.kpis.first_reply.median_seconds) }}</strong><small>{{ r.kpis.first_reply.under_minute_pct ?? 0 }}% under a minute. Goal: under 1 minute.</small></div>
        <div class="kpi"><span>Lead to qualified</span><strong>{{ show(r.kpis.lead_to_qualified) }}</strong><small>{{ r.kpis.lead_to_qualified.part }} of {{ r.kpis.lead_to_qualified.whole }} leads</small></div>
        <div class="kpi"><span>Qualified to paid</span><strong>{{ show(r.kpis.qualified_to_paid) }}</strong><small>{{ r.kpis.qualified_to_paid.part }} of {{ r.kpis.qualified_to_paid.whole }}</small></div>
        <div class="kpi"><span>Follow-up win rate</span><strong>{{ show(r.kpis.followup_win) }}</strong><small>Client replied within 3 days of {{ r.kpis.followup_win.whole }} touches</small></div>
        <div class="kpi"><span>Upfront collected in</span><strong>{{ hours(r.kpis.upfront_collection_hours.median) }}</strong><small>Median from quote agreed to first payment ({{ r.kpis.upfront_collection_hours.n }})</small></div>
        <div class="kpi"><span>Upsell rate</span><strong>{{ show(r.kpis.upsell_rate) }}</strong><small>Orders with source file, commercial use, rush or premium</small></div>
        <div class="kpi"><span>Repeat clients</span><strong>{{ show(r.kpis.repeat_rate) }}</strong><small>{{ r.kpis.repeat_rate.part }} of {{ r.kpis.repeat_rate.whole }} buyers ordered again</small></div>
      </div>

      <h2 class="section-title">Quality and delivery</h2>
      <div class="kpi-grid">
        <div class="kpi"><span>QC first-pass</span><strong>{{ show(r.kpis.qc_first_pass) }}</strong><small>{{ r.kpis.qc_first_pass.part }} of {{ r.kpis.qc_first_pass.whole }} gate checks</small></div>
        <div class="kpi"><span>Revisions per order</span><strong>{{ r.kpis.revisions_per_order.average ?? 'No data' }}</strong><small>{{ r.kpis.revisions_per_order.n }} delivered orders</small></div>
        <div class="kpi"><span>On-time delivery</span><strong>{{ show(r.kpis.on_time_delivery) }}</strong><small>{{ r.kpis.on_time_delivery.part }} of {{ r.kpis.on_time_delivery.whole }}</small></div>
        <div class="kpi kpi-muted"><span>Refund rate</span><strong>Not tracked</strong><small>Refunds are handled outside the app for now</small></div>
        <div class="kpi kpi-muted"><span>Review score</span><strong>Not tracked</strong><small>Reviews are collected on the shop</small></div>
      </div>

      <div class="analytics-grid">
        <section class="card">
          <div class="card-header"><div><h2>Leads and paid orders per week</h2><p>Light bar: new leads. Dark bar: leads that paid.</p></div></div>
          <div class="card-body">
            <svg class="bar-chart" [attr.viewBox]="'0 0 ' + chartWidth() + ' 180'" role="img" [attr.aria-label]="chartLabel()">
              @for (w of r.weeks; track w.start; let i = $index) {
                <rect [attr.x]="i * 48 + 6" [attr.y]="150 - bar(w.leads)" width="18" [attr.height]="bar(w.leads)" class="bar-leads"><title>{{ w.leads }} leads</title></rect>
                <rect [attr.x]="i * 48 + 26" [attr.y]="150 - bar(w.paid)" width="18" [attr.height]="bar(w.paid)" class="bar-paid"><title>{{ w.paid }} paid</title></rect>
                <text [attr.x]="i * 48 + 25" y="146" class="bar-value" text-anchor="middle" [attr.dy]="-bar(w.leads) - 2">{{ w.leads || '' }}</text>
                <text [attr.x]="i * 48 + 25" y="168" class="bar-label" text-anchor="middle">{{ w.start | date: 'd MMM' }}</text>
              }
              <line x1="0" y1="150" [attr.x2]="chartWidth()" y2="150" class="bar-axis" />
            </svg>
          </div>
        </section>

        <section class="card">
          <div class="card-header"><h2>Money received per week</h2></div>
          <div class="card-body table-wrap">
            <table class="table">
              <thead><tr><th>Week of</th>@for (c of currencies(); track c) { <th class="num">{{ c }}</th> }<th class="num">First reply</th></tr></thead>
              <tbody>
                @for (w of r.weeks; track w.start) {
                  <tr><td>{{ w.start | date: 'd MMM' }}</td>@for (c of currencies(); track c) { <td class="num">{{ (w.revenue[c] ?? 0) | number: '1.0-2' }}</td> }<td class="num">{{ duration(w.first_reply_median_seconds) }}</td></tr>
                }
              </tbody>
            </table>
          </div>
        </section>

        <section class="card">
          <div class="card-header"><h2>Average order value by art type</h2></div>
          <div class="card-body table-wrap">
            <table class="table">
              <thead><tr><th>Art type</th><th class="num">Average</th><th class="num">Orders</th></tr></thead>
              <tbody>
                @for (a of r.kpis.average_order_value; track a.art_type + a.currency) { <tr><td>{{ a.art_type }}</td><td class="num">{{ a.currency }} {{ a.average | number: '1.0-2' }}</td><td class="num">{{ a.orders }}</td></tr> }
                @empty { <tr><td colspan="3" class="muted">No orders in this period.</td></tr> }
              </tbody>
            </table>
          </div>
        </section>

        <section class="card">
          <div class="card-header"><h2>Why leads were lost</h2></div>
          <div class="card-body stack">
            @for (l of r.kpis.lost_reasons; track l.reason) {
              <div class="meter-row"><span>{{ l.reason }}</span><span class="meter"><span [style.width.%]="(l.count / maxLost()) * 100"></span></span><strong>{{ l.count }}</strong></div>
            } @empty { <p class="muted">No lost leads in this period.</p> }
          </div>
        </section>

        <section class="card">
          <div class="card-header"><h2>By channel</h2></div>
          <div class="card-body table-wrap">
            <table class="table">
              <thead><tr><th>Channel</th><th class="num">Leads</th><th class="num">Paid</th><th class="num">Rate</th></tr></thead>
              <tbody>
                @for (c of r.by_channel; track c.channel) { <tr><td>{{ channels[c.channel]?.label || c.channel }}</td><td class="num">{{ c.leads }}</td><td class="num">{{ c.paid }}</td><td class="num">{{ c.leads ? ((c.paid / c.leads) * 100 | number: '1.0-0') + '%' : '' }}</td></tr> }
                @empty { <tr><td colspan="4" class="muted">No leads in this period.</td></tr> }
              </tbody>
            </table>
          </div>
        </section>
      </div>
    } @else if (!error()) {
      <div class="stack"><div class="skeleton"></div><div class="skeleton"></div></div>
    }
  `,
})
export class AnalyticsPage {
  private readonly http = inject(HttpClient);
  readonly channels = CHANNELS as Record<string, { label: string }>;
  readonly report = signal<Report | null>(null);
  readonly error = signal('');
  weeks = 8;
  readonly currencies = computed(() => [...new Set((this.report()?.weeks ?? []).flatMap((w) => Object.keys(w.revenue)))].sort());
  readonly maxLeads = computed(() => Math.max(1, ...(this.report()?.weeks ?? []).map((w) => w.leads)));
  readonly maxLost = computed(() => Math.max(1, ...(this.report()?.kpis.lost_reasons ?? []).map((l) => l.count)));
  readonly chartWidth = computed(() => Math.max(1, this.report()?.weeks.length ?? 1) * 48);
  readonly chartLabel = computed(() => (this.report()?.weeks ?? []).map((w) => `${w.leads} leads, ${w.paid} paid`).join('; '));

  constructor() {
    this.load();
  }

  load() {
    this.error.set('');
    this.http.get<Report>('/api/analytics', { params: { weeks: this.weeks } }).subscribe({
      next: (r) => this.report.set(r),
      error: (e) => this.error.set(errorText(e)[0]),
    });
  }

  bar(value: number) {
    return Math.round((value / this.maxLeads()) * 120);
  }

  show(r: Ratio) {
    return r.pct === null ? 'No data' : `${r.pct}%`;
  }

  duration(seconds: number | null) {
    if (seconds === null) return 'No data';
    if (seconds < 60) return `${Math.round(seconds)} sec`;
    if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
    return `${Math.round((seconds / 3600) * 10) / 10} h`;
  }

  hours(value: number | null) {
    if (value === null) return 'No data';
    return value < 1 ? `${Math.round(value * 60)} min` : `${Math.round(value * 10) / 10} h`;
  }
}
