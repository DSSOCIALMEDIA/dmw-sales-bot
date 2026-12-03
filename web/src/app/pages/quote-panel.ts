import { DatePipe, TitleCasePipe } from '@angular/common';
import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Subject, debounceTime, switchMap, catchError, of } from 'rxjs';
import { errorText } from '../core/auth';
import { LeadDetail } from '../core/leads-api';
import { METHOD_LABEL, money, QUOTE_STATUS, QuoteBuilder, QuoteInput, QuotePreview, QuoteRow, QuotesApi } from '../core/quotes-api';

const QUOTABLE = ['ANALYSING', 'QUOTED', 'AWAITING_PAYMENT'];

/** Quote builder (PDF screen 5) and the quote and payments of one lead. */
@Component({
  selector: 'app-quote-panel',
  imports: [FormsModule, DatePipe, TitleCasePipe],
  template: `
    <section class="panel-section">
      <div class="row-between">
        <h3>Quote</h3>
        @if (canBuild()) {
          <button class="btn btn-primary btn-small" type="button" (click)="open()"><span class="icon" aria-hidden="true">request_quote</span>{{ current() ? 'New quote' : 'Build quote' }}</button>
        }
      </div>

      @if (current(); as q) {
        <article class="quote-card">
          <div class="row-between">
            <span [class]="status(q).tone">{{ status(q).label }}</span>
            <span class="muted">{{ q.created_at | date: 'short' }}</span>
          </div>
          <p class="quote-summary">{{ q.summary }}</p>
          <dl class="facts">
            <dt>Total</dt><dd><strong>{{ fmt(q.total, q.currency) }}</strong></dd>
            <dt>Pay now</dt><dd>{{ fmt(q.upfront_amount, q.currency) }} ({{ q.upfront_percent }}%)</dd>
            <dt>Delivery</dt><dd>{{ q.delivery_date ? (q.delivery_date | date: 'mediumDate') : 'Not set' }}</dd>
            <dt>Valid until</dt><dd>{{ q.valid_until | date: 'medium' }}</dd>
            @if (q.agreed_at) { <dt>Agreed</dt><dd>{{ q.agreed_at | date: 'short' }} by {{ q.agreed_via }}</dd> }
          </dl>
          <details>
            <summary>Price lines</summary>
            <table class="quote-lines">
              @for (line of q.line_items_json; track line.key) { <tr><td>{{ line.label }}</td><td class="num">{{ fmt(line.amount, q.currency) }}</td></tr> }
            </table>
          </details>
          <div class="chip-row">
            @if (q.public_token) {
              <button class="btn btn-secondary btn-small" type="button" (click)="copy(portal(q.public_token))"><span class="icon" aria-hidden="true">link</span>Copy client link</button>
              <a class="btn btn-secondary btn-small" [href]="portal(q.public_token)" target="_blank" rel="noopener">Open</a>
            }
            @if (q.invoice_url && (q.status === 'SENT' || q.status === 'AGREED')) {
              <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="check(q)"><span class="icon" aria-hidden="true">sync</span>Check Shopify payment</button>
            }
            @if (q.status === 'SENT' || q.status === 'AGREED') {
              <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="cancel(q)">Cancel quote</button>
            }
          </div>
          @if (!q.invoice_url) { <p class="muted">No Shopify payment link. The client pays by bank or Easypaisa and sends a screenshot.</p> }

          @for (p of q.payments; track p.id) {
            <div class="payment-row">
              <span class="chip" [class.chip-success]="p.status === 'VERIFIED'" [class.chip-warning]="p.status === 'PENDING'" [class.chip-danger]="p.status === 'REJECTED'">{{ p.status | titlecase }}</span>
              <span>{{ fmt(p.amount, p.currency || q.currency) }}, {{ methodLabel[p.method] || p.method }}</span>
              @if (failed(p) > 0) { <span class="muted">{{ failed(p) }} check(s) red</span> }
            </div>
          }
          @if (hasPending(q)) { <p class="muted">Payments are checked on the Quotes and Payments page by the super admin or finance.</p> }
        </article>
      } @else if (!canBuild()) {
        <p class="muted">A quote can be built once the lead reaches the Design check.</p>
      } @else {
        <p class="muted">No quote yet.</p>
      }
      @if (older().length) { <p class="muted">{{ older().length }} older quote(s) cancelled or replaced.</p> }
    </section>

    @if (builder(); as b) {
      <div class="dialog-scrim">
        <form class="dialog dialog-wide" role="dialog" aria-modal="true" aria-label="Quote builder" (ngSubmit)="send(b)">
          <div class="row-between"><h2>Quote builder</h2><button class="btn btn-secondary btn-small" type="button" (click)="builder.set(null)">Close</button></div>
          @if (!b.design_cleared) {
            <div class="alert alert-warning"><span class="icon" aria-hidden="true">warning</span>The design check is not clear yet. A quote can only be sent when every reference image is read and has no IP, copy or policy risk.</div>
          }
          <div class="builder-grid">
            <div class="stack">
              <div class="design-edit-grid">
                <label class="field"><span>Art type</span>
                  <select class="input" name="art" [(ngModel)]="form.art_type" (ngModelChange)="changed()">
                    @for (t of b.art_types; track t.key) { <option [value]="t.key">{{ t.label }}</option> }
                  </select></label>
                <label class="field"><span>Tier</span>
                  <select class="input" name="tier" [(ngModel)]="form.tier" (ngModelChange)="changed()">
                    <option value="basic">Basic</option><option value="standard">Standard</option><option value="premium">Premium</option>
                  </select></label>
                <label class="field"><span>Currency</span>
                  <select class="input" name="currency" [(ngModel)]="form.currency" (ngModelChange)="changed()">
                    @for (c of b.currencies; track c) { <option [value]="c">{{ c }}</option> }
                  </select></label>
                <label class="field"><span>Framing</span>
                  <select class="input" name="framing" [(ngModel)]="form.framing" (ngModelChange)="changed()">
                    <option value="headshot">Headshot (x{{ b.framing['headshot'] }})</option>
                    <option value="half_body">Half body (x{{ b.framing['half_body'] }})</option>
                    <option value="full_body">Full body (x{{ b.framing['full_body'] }})</option>
                  </select></label>
                <label class="field"><span>Extra characters</span><input class="input" type="number" min="0" max="20" name="extra" [(ngModel)]="form.extra_characters" (ngModelChange)="changed()" /></label>
                <label class="field"><span>Background</span>
                  <select class="input" name="bg" [(ngModel)]="form.background" (ngModelChange)="changed()">
                    <option value="none">None</option>
                    <option value="simple">Simple (+{{ b.background_percent['simple'] }}%)</option>
                    <option value="detailed">Detailed (+{{ b.background_percent['detailed'] }}%)</option>
                  </select></label>
                <label class="field"><span>Commercial license (%)</span>
                  <select class="input" name="commercial" [(ngModel)]="form.commercial_percent" (ngModelChange)="changed()">
                    <option [ngValue]="0">Personal use only</option>
                    @for (p of steps(b.commercial_range); track p) { <option [ngValue]="p">Commercial +{{ p }}%</option> }
                  </select></label>
                <label class="field"><span>Rush (%)</span>
                  <select class="input" name="rush" [(ngModel)]="form.rush_percent" (ngModelChange)="changed()">
                    <option [ngValue]="0">No rush</option>
                    @for (p of steps(b.rush_range); track p) { <option [ngValue]="p">Rush +{{ p }}%</option> }
                  </select></label>
              </div>
              <label class="row"><input type="checkbox" name="source" [(ngModel)]="form.source_file" (ngModelChange)="changed()" /> Include source file</label>
              @if (b.partner) { <p class="muted">Partner client of {{ b.partner.name }}: {{ b.partner.percent }}% partner price is applied.</p> }
              @if (b.referral || form.referral_percent) {
                <div class="design-edit-grid">
                  <label class="field"><span>{{ b.referral?.kind === 'reward' ? 'Referral reward' : 'Referral discount' }} (%)</span><input class="input" type="number" min="0" max="50" name="referral" [(ngModel)]="form.referral_percent" (ngModelChange)="changed()" /></label>
                  @if (b.referral) { <p class="muted">{{ b.referral.note }}. Set 0 to leave it out.</p> }
                </div>
              }
              <label class="field"><span>Summary the client sees</span><input class="input" name="summary" maxlength="300" [(ngModel)]="summary" /></label>
              <div class="design-edit-grid">
                <label class="field"><span>Size and format</span><input class="input" name="size" maxlength="200" [(ngModel)]="sizeFormat" /></label>
                <label class="field"><span>Delivery date</span><input class="input" type="date" name="delivery" required [(ngModel)]="delivery" /></label>
              </div>
              @if (b.client_deadline) { <p class="muted">Client asked for: {{ b.client_deadline }}</p> }
            </div>

            <aside class="quote-preview" aria-live="polite">
              @if (preview(); as p) {
                <table class="quote-lines">
                  @for (line of p.lines; track line.key) { <tr><td>{{ line.label }}</td><td class="num">{{ fmt(line.amount, p.currency) }}</td></tr> }
                  <tr class="total"><td>Total</td><td class="num">{{ p.total_text }}</td></tr>
                </table>
                <label class="field"><span>Pay now</span>
                  <select class="input" name="upfront" [(ngModel)]="form.upfront_percent" (ngModelChange)="changed()" [disabled]="p.upfront_options.length < 2">
                    @for (o of p.upfront_options; track o) { <option [ngValue]="o">{{ o }}% upfront</option> }
                  </select></label>
                <p class="quote-upfront">Client pays now: <strong>{{ p.upfront_text }}</strong></p>
                @for (w of p.warnings; track w) { <div class="alert alert-warning"><span class="icon" aria-hidden="true">warning</span>{{ w }}</div> }
                <p class="muted">Valid for 48 hours. Policy version {{ b.policy_version }}. {{ b.shopify_ready ? 'A Shopify payment link is made.' : 'Shopify is not connected: no online payment link.' }}</p>
              } @else {
                <div class="skeleton"></div>
              }
              @if (previewError()) { <div class="alert alert-danger" role="alert">{{ previewError() }}</div> }
            </aside>
          </div>
          @if (error()) { <div class="alert alert-danger" role="alert">{{ error() }}</div> }
          <div class="dialog-actions">
            <button class="btn btn-secondary" type="button" (click)="builder.set(null)">Cancel</button>
            <button class="btn btn-primary" type="submit" [disabled]="busy() || !preview() || !b.design_cleared || !!previewError()">{{ busy() ? 'Sending...' : 'Send quote to client' }}</button>
          </div>
        </form>
      </div>
    }
  `,
})
export class QuotePanel {
  private readonly api = inject(QuotesApi);
  private readonly toast = inject(MatSnackBar);
  readonly lead = input.required<LeadDetail>();
  readonly methodLabel = METHOD_LABEL;
  readonly quotes = signal<QuoteRow[]>([]);
  readonly builder = signal<QuoteBuilder | null>(null);
  readonly preview = signal<QuotePreview | null>(null);
  readonly previewError = signal('');
  readonly busy = signal(false);
  readonly error = signal('');
  readonly current = computed(() => this.quotes().find((q) => q.status !== 'CANCELLED') ?? null);
  readonly older = computed(() => this.quotes().filter((q) => q.status === 'CANCELLED'));
  readonly canBuild = computed(() => QUOTABLE.includes(this.lead().stage) && this.current()?.status !== 'PAID');
  form: QuoteInput = { art_type: '', tier: 'standard', currency: 'USD', framing: 'headshot', extra_characters: 0, background: 'none', source_file: false, commercial_percent: 0, rush_percent: 0, partner_percent: 0, referral_percent: 0, upfront_percent: 100 };
  summary = '';
  sizeFormat = '';
  delivery = '';
  private readonly changes = new Subject<void>();

  constructor() {
    effect(() => {
      const id = this.lead().id;
      this.lead();
      untracked(() => this.load(id));
    });
    this.changes
      .pipe(
        debounceTime(250),
        switchMap(() =>
          this.api.preview(this.lead().id, { ...this.form, extra_characters: Number(this.form.extra_characters) || 0 }).pipe(
            catchError((error) => {
              this.previewError.set(errorText(error)[0]);
              return of(null);
            }),
          ),
        ),
      )
      .subscribe((result) => {
        if (!result) return;
        this.previewError.set('');
        this.preview.set(result);
        this.form.upfront_percent = result.upfront_percent;
      });
  }

  private load(id: string) {
    this.api.list(id).subscribe({ next: (list) => this.quotes.set(list), error: () => this.quotes.set([]) });
  }

  fmt(amount: number | string, currency: string) {
    return money(amount, currency);
  }

  status(q: QuoteRow) {
    const expired = q.status === 'SENT' && new Date(q.valid_until).getTime() < Date.now();
    return QUOTE_STATUS[expired ? 'EXPIRED' : q.status];
  }

  failed(p: QuoteRow['payments'][number]) {
    return (p.checks_json.checks ?? []).filter((c) => !c.ok).length;
  }

  hasPending(q: QuoteRow) {
    return q.payments.some((p) => p.status === 'PENDING');
  }

  portal(token: string) {
    return `${location.origin}/pay/${token}`;
  }

  steps(range: { min: number; max: number }) {
    const list: number[] = [];
    for (let p = range.min; p <= range.max; p += 10) list.push(p);
    if (list.at(-1) !== range.max) list.push(range.max);
    return list;
  }

  open() {
    this.error.set('');
    this.preview.set(null);
    this.api.builder(this.lead().id).subscribe({
      next: (b) => {
        this.form = { ...b.input };
        this.summary = b.summary;
        this.sizeFormat = b.size_format;
        this.delivery = b.delivery_date;
        this.builder.set(b);
        this.changed();
      },
      error: (error) => this.toast.open(errorText(error)[0]),
    });
  }

  changed() {
    this.changes.next();
  }

  send(b: QuoteBuilder) {
    if (!b.design_cleared) return;
    this.busy.set(true);
    this.error.set('');
    this.api
      .send(this.lead().id, { ...this.form, extra_characters: Number(this.form.extra_characters) || 0, summary: this.summary, size_format: this.sizeFormat, delivery_date: this.delivery })
      .subscribe({
        next: (list) => {
          this.quotes.set(list);
          this.builder.set(null);
          this.busy.set(false);
          this.toast.open('Quote sent to the client');
        },
        error: (error) => {
          this.error.set(errorText(error)[0]);
          this.busy.set(false);
        },
      });
  }

  cancel(q: QuoteRow) {
    this.busy.set(true);
    this.api.cancel(q.id).subscribe({
      next: () => {
        this.busy.set(false);
        this.toast.open('Quote cancelled');
        this.load(this.lead().id);
      },
      error: (error) => {
        this.busy.set(false);
        this.toast.open(errorText(error)[0]);
      },
    });
  }

  check(q: QuoteRow) {
    this.busy.set(true);
    this.api.checkPayment(q.id).subscribe({
      next: ({ paid }) => {
        this.busy.set(false);
        this.toast.open(paid ? 'Paid on Shopify. The order is booked.' : 'Not paid on Shopify yet.');
        this.load(this.lead().id);
      },
      error: (error) => {
        this.busy.set(false);
        this.toast.open(errorText(error)[0]);
      },
    });
  }

  copy(text: string) {
    void navigator.clipboard.writeText(text).then(
      () => this.toast.open('Link copied'),
      () => this.toast.open(text),
    );
  }
}
