import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { errorText } from '../core/auth';
import { ProductionApi } from '../core/production-api';
import { money, PortalQuote, QuotesApi } from '../core/quotes-api';
import { ShopOffers } from './shop-offers';

const METHODS = [
  { value: 'BANK_TRANSFER', label: 'Bank transfer' },
  { value: 'EASYPAISA', label: 'Easypaisa or JazzCash' },
  { value: 'PAYPAL', label: 'PayPal' },
  { value: 'CRYPTO', label: 'Crypto wallet' },
  { value: 'OTHER', label: 'Other' },
];

/** The client's quote page: read the quote and terms, agree, then pay (PDF screen 14, quote part). */
@Component({
  selector: 'app-pay-page',
  imports: [DatePipe, FormsModule, ShopOffers],
  template: `
    <main class="portal-page">
      @if (quote(); as q) {
        <header class="portal-head">
          <span class="brand-mark"><span class="icon" aria-hidden="true">palette</span></span>
          <div><strong>{{ q.brand }}</strong><span class="muted">Your artwork quote</span></div>
        </header>

        <ol class="portal-steps" aria-label="Progress">
          @for (step of steps; track step.key; let i = $index) {
            <li [class.done]="i < stepIndex()" [class.current]="i === stepIndex()">
              <span class="step-dot" aria-hidden="true">{{ i < stepIndex() ? '✓' : i + 1 }}</span>{{ step.label }}
            </li>
          }
        </ol>

        @if (q.status === 'EXPIRED') {
          <div class="alert alert-warning"><span class="icon" aria-hidden="true">schedule</span>This quote has expired. Please reply in the chat and the team will send a fresh one.</div>
        }
        @if (q.status === 'CANCELLED') {
          <div class="alert alert-warning"><span class="icon" aria-hidden="true">info</span>This quote was replaced. Please use the newest link from the chat.</div>
        }
        @if (q.status === 'PAID') {
          <div class="alert alert-success"><span class="icon" aria-hidden="true">check_circle</span>Payment received. Your order is booked{{ q.delivery_date ? ', expected by ' + (q.delivery_date | date: 'mediumDate') : '' }}.</div>
        }

        <section class="portal-card">
          <h1>{{ q.summary }}</h1>
          @if (q.client_name && q.client_name !== 'Website visitor') { <p class="muted">Prepared for {{ q.client_name }}</p> }
          <table class="quote-lines">
            @for (line of q.lines; track line.key) { <tr><td>{{ line.label }}</td><td class="num">{{ fmt(line.amount) }}</td></tr> }
            <tr class="total"><td>Total</td><td class="num">{{ fmt(q.total) }}</td></tr>
          </table>
          <dl class="facts">
            <dt>Pay now</dt><dd><strong>{{ fmt(q.upfront_amount) }}</strong> ({{ q.upfront_percent }}% upfront)</dd>
            <dt>Delivery by</dt><dd>{{ q.delivery_date ? (q.delivery_date | date: 'mediumDate') : 'As agreed' }}, counted from payment and complete references</dd>
            <dt>Size and format</dt><dd>{{ q.size_format || 'Digital file' }}</dd>
            <dt>Revisions</dt><dd>{{ q.revisions || 'As in the terms below' }}</dd>
            <dt>License</dt><dd>{{ q.license === 'commercial' ? 'Commercial use' : 'Personal use' }}</dd>
            @if (q.status === 'SENT') { <dt>Price held until</dt><dd>{{ q.valid_until | date: 'medium' }}</dd> }
          </dl>
        </section>

        <section class="portal-card">
          <h2>Terms (version {{ q.policy_version }})</h2>
          @for (item of q.policies; track item.title) {
            <details><summary>{{ item.title }}</summary><p>{{ item.body }}</p></details>
          }
          @if (q.status === 'SENT') {
            <label class="row agree-row"><input type="checkbox" name="terms" [(ngModel)]="ticked" /> I have read and agree to these terms.</label>
            <button class="btn btn-primary btn-block" type="button" [disabled]="!ticked || busy()" (click)="agree()">I agree, continue to payment</button>
          } @else if (q.agreed_at) {
            <p class="muted"><span class="icon" aria-hidden="true">task_alt</span> You agreed on {{ q.agreed_at | date: 'medium' }}.</p>
          }
        </section>

        @if (q.status === 'AGREED' || balanceDue()) {
          <section class="portal-card">
            <h2>Pay {{ fmt(balanceDue() || q.upfront_amount) }}{{ balanceDue() ? ' balance' : '' }}</h2>
            @if (q.pay_online_url && !balanceDue()) {
              <a class="btn btn-primary btn-block" [href]="q.pay_online_url" target="_blank" rel="noopener"><span class="icon" aria-hidden="true">credit_card</span>Pay online</a>
              <p class="muted">Card payments are confirmed automatically.</p>
            }
            @if (q.payment_instructions) {
              <h3>Bank transfer or Easypaisa</h3>
              <p class="pay-info">{{ q.payment_instructions }}</p>
              <form class="stack" (ngSubmit)="upload()">
                <h3>Send your payment screenshot</h3>
                <div class="form-grid">
                  <label class="field"><span>How did you pay?</span>
                    <select class="input" name="method" [(ngModel)]="proof.method">
                      @for (m of methods; track m.value) { <option [value]="m.value">{{ m.label }}</option> }
                    </select></label>
                  <label class="field"><span>Amount paid</span><input class="input" type="number" min="0" step="any" name="amount" [(ngModel)]="proof.amount" /></label>
                  <label class="field"><span>Transaction ID</span><input class="input" name="reference" maxlength="120" [(ngModel)]="proof.reference" /></label>
                  <label class="field"><span>Date paid</span><input class="input" type="date" name="paidOn" [(ngModel)]="proof.paid_on" /></label>
                </div>
                <label class="field"><span>Screenshot (JPG, PNG or WebP, up to 5 MB)</span><input class="input" type="file" accept="image/jpeg,image/png,image/webp" (change)="pick($any($event.target))" /></label>
                <button class="btn btn-secondary btn-block" type="submit" [disabled]="busy() || !file()">{{ busy() ? 'Sending...' : 'Send screenshot' }}</button>
              </form>
            }
          </section>
        }

        @if (q.production; as pr) {
          <section class="portal-card">
            <h2>Your artwork</h2>
            <ol class="portal-steps" aria-label="Artwork progress">
              @for (s of artSteps; track s.key; let i = $index) {
                <li [class.done]="i < artIndex()" [class.current]="i === artIndex()"><span class="step-dot" aria-hidden="true">{{ i < artIndex() ? '✓' : i + 1 }}</span>{{ s.label }}</li>
              }
            </ol>
            @if (!pr.files.length) { <p class="muted">The artist is working on your {{ pr.step === 'brief' ? 'brief' : pr.step }}. You will get a message here and in the chat when there is something to see.</p> }
            @for (f of pr.files; track f.id) {
              <article class="preview-card">
                <img [src]="previewUrl(f.id)" [alt]="f.kind + ' preview'" loading="lazy" />
                <div class="stack">
                  <div class="row-between"><strong>{{ kindLabel[f.kind] }}, version {{ f.version }}</strong><span class="chip" [class.chip-success]="f.status === 'APPROVED'" [class.chip-warning]="f.status === 'REVISION_REQUESTED'">{{ fileLabel[f.status] }}</span></div>
                  @if (f.status === 'AWAITING_CLIENT' && f.kind !== 'final') {
                    <p class="muted">Revisions used: {{ pr.revisions[f.kind].used }} of {{ pr.revisions[f.kind].included }} included. If we do not hear from you in 7 days, this counts as approved.</p>
                    <label class="field"><span>What would you like to change? (only for a revision)</span><textarea class="input" rows="3" maxlength="1000" [name]="'note' + f.id" [(ngModel)]="notes[f.id]"></textarea></label>
                    <div class="row">
                      <button class="btn btn-primary" type="button" [disabled]="busy()" (click)="decide(f.id, true)">Approve</button>
                      <button class="btn btn-secondary" type="button" [disabled]="busy() || pr.revisions[f.kind].used >= pr.revisions[f.kind].included || !notes[f.id]?.trim()" (click)="decide(f.id, false)">Ask for a revision</button>
                    </div>
                    @if (pr.revisions[f.kind].used >= pr.revisions[f.kind].included) { <p class="muted">The included revisions are used. Write in the chat for more changes.</p> }
                  }
                  @if (f.client_note) { <p class="muted">You asked: {{ f.client_note }}</p> }
                  @if (f.decided_by === 'silence') { <p class="muted">Approved after 7 days without changes.</p> }
                </div>
              </article>
            }
            @if (pr.balance > 0 && pr.final_file_id) {
              <div class="alert alert-warning"><span class="icon" aria-hidden="true">payments</span>Your final artwork is ready. Please pay the balance of {{ fmt(pr.balance) }} to download the full files.</div>
            }
            @if (pr.downloads.length) {
              <h3>Download your files</h3>
              <div class="row">
                @for (d of pr.downloads; track d.type) { <a class="btn btn-secondary" [href]="downloadUrl(d.type)" [attr.download]="d.name"><span class="icon" aria-hidden="true">download</span>{{ d.type === 'source' ? 'Source file' : d.type.toUpperCase() }}</a> }
              </div>
              @if (!pr.accepted_at) {
                <button class="btn btn-primary btn-block" type="button" [disabled]="busy()" (click)="accept()">I have my files, accept delivery</button>
              } @else {
                <p class="muted"><span class="icon" aria-hidden="true">task_alt</span> Accepted on {{ pr.accepted_at | date: 'medium' }}. Thank you!</p>
              }
            }
          </section>
        }

        @if (q.production?.delivered_at) { <app-shop-offers [token]="token" [version]="q.production?.accepted_at ?? q.production?.delivered_at ?? null" /> }

        @if (q.payments.length) {
          <section class="portal-card">
            <h2>Your payments</h2>
            @for (p of q.payments; track p.id) {
              <div class="payment-row">
                <span class="chip" [class.chip-success]="p.status === 'VERIFIED'" [class.chip-warning]="p.status === 'PENDING'" [class.chip-danger]="p.status === 'REJECTED'">{{ label[p.status] }}</span>
                <span>{{ p.amount ? fmt(p.amount) : 'Screenshot' }}, {{ p.created_at | date: 'short' }}</span>
                @if (p.reject_reason) { <span class="muted">{{ p.reject_reason }}</span> }
              </div>
            }
          </section>
        }
        @if (error()) { <div class="alert alert-danger" role="alert">{{ error() }}</div> }
        <p class="muted portal-foot">All artwork is hand-made by real artists. Questions? Reply in the chat.</p>
      } @else if (error()) {
        <div class="alert alert-danger" role="alert">{{ error() }}</div>
      } @else {
        <div class="skeleton"></div>
      }
    </main>
  `,
})
export class PayPage {
  private readonly api = inject(QuotesApi);
  private readonly production = inject(ProductionApi);
  readonly token = inject(ActivatedRoute).snapshot.paramMap.get('token') ?? '';
  readonly quote = signal<PortalQuote | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly file = signal<File | null>(null);
  readonly methods = METHODS;
  readonly label: Record<string, string> = { PENDING: 'Being checked', VERIFIED: 'Received', REJECTED: 'Not matched' };
  readonly steps = [
    { key: 'quote', label: 'Quote' },
    { key: 'terms', label: 'Terms agreed' },
    { key: 'pay', label: 'Payment' },
    { key: 'booked', label: 'Booked' },
  ];
  readonly stepIndex = computed(() => {
    const q = this.quote();
    if (!q) return 0;
    if (q.status === 'PAID') return 4;
    if (q.status === 'AGREED') return 2;
    return q.status === 'SENT' ? 1 : 0;
  });
  readonly balanceDue = computed(() => {
    const pr = this.quote()?.production;
    return pr && pr.balance > 0 && pr.final_file_id ? pr.balance : 0;
  });
  readonly kindLabel: Record<string, string> = { sketch: 'Sketch', colour: 'Colour', final: 'Final artwork' };
  readonly fileLabel: Record<string, string> = { AWAITING_CLIENT: 'Waiting for you', APPROVED: 'Approved', REVISION_REQUESTED: 'Revision asked' };
  readonly artSteps = [
    { key: 'brief', label: 'Brief' },
    { key: 'sketch', label: 'Sketch' },
    { key: 'colour', label: 'Colour' },
    { key: 'final', label: 'Final' },
    { key: 'delivered', label: 'Delivered' },
  ];
  readonly artIndex = computed(() => {
    const step = this.quote()?.production?.step ?? 'brief';
    return step === 'accepted' ? 5 : this.artSteps.findIndex((s) => s.key === step);
  });
  notes: Record<string, string> = {};
  ticked = false;
  proof = { method: 'BANK_TRANSFER', amount: null as number | null, reference: '', paid_on: new Date().toISOString().slice(0, 10) };

  constructor() {
    this.api.portal(this.token).subscribe({ next: (q) => this.set(q), error: (error) => this.error.set(errorText(error)[0]) });
  }

  private set(q: PortalQuote) {
    this.quote.set(q);
    if (this.proof.amount === null || (this.balanceDue() && this.proof.amount === q.upfront_amount)) this.proof.amount = this.balanceDue() || q.upfront_amount;
  }

  previewUrl(fileId: string) {
    return `/api/public/quotes/${this.token}/previews/${fileId}`;
  }

  downloadUrl(type: string) {
    return `/api/public/quotes/${this.token}/download/${type}`;
  }

  private reload() {
    this.api.portal(this.token).subscribe({
      next: (q) => {
        this.set(q);
        this.busy.set(false);
      },
      error: (error) => {
        this.error.set(errorText(error)[0]);
        this.busy.set(false);
      },
    });
  }

  decide(fileId: string, approve: boolean) {
    this.busy.set(true);
    this.error.set('');
    this.production.decide(this.token, fileId, approve, approve ? undefined : this.notes[fileId]?.trim()).subscribe({
      next: () => this.reload(),
      error: (error) => {
        this.error.set(errorText(error)[0]);
        this.busy.set(false);
      },
    });
  }

  accept() {
    this.busy.set(true);
    this.error.set('');
    this.production.accept(this.token).subscribe({
      next: () => this.reload(),
      error: (error) => {
        this.error.set(errorText(error)[0]);
        this.busy.set(false);
      },
    });
  }

  fmt(amount: number) {
    return money(amount, this.quote()?.currency ?? 'USD');
  }

  agree() {
    this.busy.set(true);
    this.error.set('');
    this.api.agree(this.token).subscribe({
      next: (q) => {
        this.set(q);
        this.busy.set(false);
      },
      error: (error) => {
        this.error.set(errorText(error)[0]);
        this.busy.set(false);
      },
    });
  }

  pick(input: HTMLInputElement) {
    const file = input.files?.[0] ?? null;
    this.error.set('');
    if (file && file.size > 5 * 1024 * 1024) {
      this.error.set('This image is too large. The limit is 5 MB.');
      this.file.set(null);
      return;
    }
    this.file.set(file);
  }

  upload() {
    const file = this.file();
    if (!file) return;
    const body = new FormData();
    body.append('method', this.proof.method);
    if (this.proof.amount) body.append('amount', String(this.proof.amount));
    if (this.proof.reference.trim()) body.append('reference', this.proof.reference.trim());
    if (this.proof.paid_on) body.append('paid_on', this.proof.paid_on);
    body.append('image', file);
    this.busy.set(true);
    this.error.set('');
    this.api.uploadProof(this.token, body).subscribe({
      next: (q) => {
        this.set(q);
        this.file.set(null);
        this.busy.set(false);
      },
      error: (error) => {
        this.error.set(errorText(error)[0]);
        this.busy.set(false);
      },
    });
  }
}
