import { DatePipe } from '@angular/common';
import { Component, computed, inject, OnDestroy, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { AuthService, errorText } from '../core/auth';
import { FILE_STATUS, OrderDetail, OrderFileRow, ProductionApi, STEP_LABEL, watermarkedPreview } from '../core/production-api';
import { money } from '../core/quotes-api';

const STEPS = ['brief', 'sketch', 'colour', 'final', 'delivered'];

/** One order: brief, references, uploads, QC gate and history. */
@Component({
  selector: 'app-order-page',
  imports: [DatePipe, FormsModule, RouterLink],
  template: `
    @if (order(); as o) {
      <div class="page-head">
        <div>
          <a routerLink="/qc" class="muted">Back to QC</a>
          <h1>{{ o.client || 'Client' }}: {{ o.summary }}</h1>
          <p class="muted">Delivery by {{ o.delivery_date ? (o.delivery_date | date: 'mediumDate') : 'not set' }}. QC points {{ o.qc_points }}.@if (o.balance > 0) { Balance due {{ fmt(o.balance) }}. }</p>
        </div>
      </div>

      <ol class="portal-steps order-steps" aria-label="Progress">
        @for (s of stepList; track s; let i = $index) {
          <li [class.done]="i < stepIndex()" [class.current]="i === stepIndex()"><span class="step-dot" aria-hidden="true">{{ i < stepIndex() ? '✓' : i + 1 }}</span>{{ steps[s] }}</li>
        }
      </ol>

      <div class="order-grid">
        <div class="stack">
          @if (o.gate; as g) {
            <section class="card">
              <div class="card-header"><div><h2>Gate {{ g.gate }}: {{ g.title }}</h2><p>{{ g.can_check ? 'Every item must be true to pass. A fail goes back to the artist with your notes.' : g.gate <= 2 ? 'Waiting for the PM.' : 'Waiting for the super admin.' }}</p></div></div>
              <div class="card-body stack">
                <ul class="check-list">
                  @for (item of g.items; track item.key) {
                    @if (item.auto) {
                      <li [class.check-ok]="g.auto[item.key]?.ok" [class.check-bad]="!g.auto[item.key]?.ok">
                        <span class="icon" aria-hidden="true">{{ g.auto[item.key]?.ok ? 'check_circle' : 'cancel' }}</span><strong>{{ item.label }}</strong><span>{{ g.auto[item.key]?.detail || 'Checked by the system' }}</span>
                      </li>
                    } @else {
                      <li class="check-manual"><input type="checkbox" [id]="'t' + item.key" [disabled]="!g.can_check" [(ngModel)]="ticked[item.key]" [name]="item.key" /><label [for]="'t' + item.key"><strong>{{ item.label }}</strong></label></li>
                    }
                  }
                </ul>
                @if (g.gate === 4 && o.late) {
                  <form class="row" (ngSubmit)="saveLate()">
                    <input class="input grow" name="late" placeholder="Why is this order late?" [(ngModel)]="lateReason" />
                    <button class="btn btn-secondary" type="submit" [disabled]="busy()">Save reason</button>
                  </form>
                }
                @if (g.can_check) {
                  <label class="field"><span>Notes for the artist (needed for a fail)</span><textarea class="input" name="notes" rows="3" maxlength="1000" [(ngModel)]="notes"></textarea></label>
                  <div class="row">
                    <button class="btn btn-primary" type="button" [disabled]="busy()" (click)="check(g.gate, true)"><span class="icon" aria-hidden="true">verified</span>Pass gate {{ g.gate }}</button>
                    <button class="btn btn-danger" type="button" [disabled]="busy()" (click)="check(g.gate, false)">Fail and send back</button>
                  </div>
                }
              </div>
            </section>
          }

          @if (o.can_upload; as kind) {
            <section class="card">
              <div class="card-header"><div><h2>Upload {{ kind === 'final' ? 'final files' : kind }}</h2><p>A watermarked, low resolution preview is made in your browser. The client never gets the full file before payment.</p></div></div>
              <form class="card-body stack" (ngSubmit)="upload(kind)">
                @if (kind === 'final') {
                  <label class="field"><span>Final PNG (300 DPI for print, or at least 2000 px)</span><input class="input" type="file" accept="image/png" (change)="pick('original', $any($event.target))" /></label>
                  <label class="field"><span>Final JPG</span><input class="input" type="file" accept="image/jpeg" (change)="pick('jpg', $any($event.target))" /></label>
                  @if (o.quote.source_file) { <label class="field"><span>Source file (PSD or AI), bought by the client</span><input class="input" type="file" (change)="pick('source', $any($event.target))" /></label> }
                } @else {
                  <label class="field"><span>{{ kind === 'sketch' ? 'Sketch' : 'Colour version' }} image (JPG or PNG)</span><input class="input" type="file" accept="image/jpeg,image/png,image/webp" (change)="pick('original', $any($event.target))" /></label>
                }
                @if (latestNote(kind); as note) { <div class="alert alert-warning"><span class="icon" aria-hidden="true">feedback</span>{{ note }}</div> }
                <button class="btn btn-primary" type="submit" [disabled]="busy() || !picked['original'] || (kind === 'final' && !picked['jpg'])">{{ busy() ? 'Uploading...' : 'Upload for QC' }}</button>
              </form>
            </section>
          }

          <section class="card">
            <div class="card-header"><div><h2>Files</h2></div></div>
            <div class="card-body file-grid">
              @for (f of o.files; track f.id) {
                <article class="file-card">
                  <button class="proof-thumb" type="button" (click)="zoom.set(previews()[f.id] || null)" [attr.aria-label]="'Open ' + f.kind + ' version ' + f.version">
                    @if (previews()[f.id]; as src) { <img [src]="src" alt="" /> } @else { <span class="skeleton"></span> }
                  </button>
                  <div class="row-between"><strong>{{ f.kind }} v{{ f.version }}</strong><span [class]="fileStatus[f.status].tone">{{ fileStatus[f.status].label }}</span></div>
                  <span class="muted">{{ f.created_at | date: 'short' }}@if (f.decided_by === 'silence') { , approved by silence }</span>
                  @if (f.client_note) { <p class="task-text">Client: {{ f.client_note }}</p> }
                  @if (f.meta_json.png; as p) { <span class="muted">{{ p.width }} x {{ p.height }} px, {{ p.dpi ?? 'no' }} DPI</span> }
                  <div class="row">
                    @if (f.has_original) { <button class="btn btn-ghost btn-small" type="button" (click)="download(f, 'original')">Original</button> }
                    @if (f.has_jpg) { <button class="btn btn-ghost btn-small" type="button" (click)="download(f, 'jpg')">JPG</button> }
                    @if (f.has_source) { <button class="btn btn-ghost btn-small" type="button" (click)="download(f, 'source')">Source</button> }
                  </div>
                </article>
              } @empty {
                <p class="muted">No files yet.</p>
              }
            </div>
          </section>

          <section class="card">
            <div class="card-header"><div><h2>QC history</h2></div></div>
            <div class="card-body stack">
              @for (c of o.checks; track c.id) {
                <div class="payment-row">
                  <span class="chip" [class.chip-success]="c.passed" [class.chip-danger]="!c.passed">Gate {{ c.gate }} {{ c.passed ? 'passed' : 'failed' }}</span>
                  <span class="muted">{{ c.checker?.name || 'System' }}, {{ c.created_at | date: 'short' }}</span>
                  @if (c.notes) { <span>{{ c.notes }}</span> }
                </div>
              } @empty {
                <p class="muted">No checks yet.</p>
              }
            </div>
          </section>
        </div>

        <aside class="stack">
          @if (o.can_assign) {
            <section class="card">
              <div class="card-header"><div><h2>Team</h2></div></div>
              <form class="card-body stack" (ngSubmit)="assign()">
                <label class="field"><span>Project manager</span>
                  <select class="input" name="pm" [(ngModel)]="pmId"><option [ngValue]="null">Not assigned</option>@for (p of pms(); track p.id) { <option [ngValue]="p.id">{{ p.name }}</option> }</select></label>
                <label class="field"><span>Artist</span>
                  <select class="input" name="artist" [(ngModel)]="artistId"><option [ngValue]="null">Not assigned</option>@for (p of artists(); track p.id) { <option [ngValue]="p.id">{{ p.name }}</option> }</select></label>
                <button class="btn btn-secondary" type="submit" [disabled]="busy()">Save team</button>
              </form>
            </section>
          } @else {
            <section class="card card-body"><p><strong>Artist:</strong> {{ o.artist?.name || 'Not assigned' }}<br /><strong>PM:</strong> {{ o.pm?.name || 'Not assigned' }}</p></section>
          }

          <section class="card">
            <div class="card-header"><div><h2>Brief</h2></div></div>
            <div class="card-body stack">
              @if (o.brief; as b) {
                <dl class="facts">
                  <dt>Art type</dt><dd>{{ b.art_type || 'Not given' }}</dd>
                  <dt>Style</dt><dd>{{ b.style || 'Not given' }}</dd>
                  <dt>For</dt><dd>{{ b.recipient || b.purpose || 'Not given' }}</dd>
                  <dt>Size</dt><dd>{{ o.quote.size_format || 'Digital' }}</dd>
                  <dt>License</dt><dd>{{ o.quote.license }}</dd>
                  <dt>Notes</dt><dd>{{ b.notes || 'None' }}</dd>
                </dl>
              }
              <p class="muted">Revisions used: sketch {{ o.revisions.sketch.used }} of {{ o.revisions.sketch.included }}, colour {{ o.revisions.colour.used }} of {{ o.revisions.colour.included }}.</p>
              @for (r of o.references; track r.id) {
                <figure class="ref-figure">
                  @if (refs()[r.id]; as src) { <img [src]="src" alt="Client reference" /> }
                  <figcaption>{{ r.reading.plain_reading || 'Reference' }}</figcaption>
                </figure>
              }
            </div>
          </section>
        </aside>
      </div>

      @if (zoom(); as src) {
        <div class="dialog-scrim" (click)="zoom.set(null)" role="presentation"><div class="zoom" role="dialog" aria-modal="true" aria-label="Preview"><img [src]="src" alt="Preview" /></div></div>
      }
    } @else if (error()) {
      <div class="alert alert-danger" role="alert">{{ error() }}</div>
    } @else {
      <div class="skeleton"></div>
    }
  `,
})
export class OrderPage implements OnDestroy {
  private readonly api = inject(ProductionApi);
  private readonly auth = inject(AuthService);
  private readonly toast = inject(MatSnackBar);
  private readonly id = inject(ActivatedRoute).snapshot.paramMap.get('id') ?? '';
  readonly order = signal<OrderDetail | null>(null);
  readonly error = signal('');
  readonly busy = signal(false);
  readonly previews = signal<Record<string, string>>({});
  readonly refs = signal<Record<string, string>>({});
  readonly zoom = signal<string | null>(null);
  readonly people = signal<{ id: string; name: string; role: string }[]>([]);
  readonly pms = computed(() => this.people().filter((p) => p.role === 'PM' || p.role === 'SUPER_ADMIN'));
  readonly artists = computed(() => this.people().filter((p) => p.role === 'ARTIST'));
  readonly steps = STEP_LABEL;
  readonly fileStatus = FILE_STATUS;
  readonly stepList = STEPS;
  readonly stepIndex = computed(() => {
    const step = this.order()?.step ?? 'brief';
    return step === 'accepted' ? STEPS.length : STEPS.indexOf(step);
  });
  ticked: Record<string, boolean> = {};
  notes = '';
  lateReason = '';
  pmId: string | null = null;
  artistId: string | null = null;
  picked: Record<string, File | null> = {};

  constructor() {
    this.load();
    if (this.auth.role() !== 'ARTIST') this.api.people().subscribe((rows) => this.people.set(rows));
  }

  ngOnDestroy() {
    [...Object.values(this.previews()), ...Object.values(this.refs())].forEach((url) => URL.revokeObjectURL(url));
  }

  private load() {
    this.api.detail(this.id).subscribe({ next: (o) => this.set(o), error: (e) => this.error.set(errorText(e)[0]) });
  }

  private set(o: OrderDetail) {
    this.order.set(o);
    this.pmId = o.pm?.id ?? null;
    this.artistId = o.artist?.id ?? null;
    this.lateReason = o.late_reason ?? '';
    this.ticked = {};
    this.notes = '';
    o.files.filter((f) => !this.previews()[f.id]).forEach((f) =>
      this.api.file(o.id, f.id, 'preview').subscribe((blob) => this.previews.update((all) => ({ ...all, [f.id]: URL.createObjectURL(blob) }))),
    );
    o.references.filter((r) => !this.refs()[r.id]).forEach((r) =>
      this.api.reference(o.id, r.id).subscribe({ next: (blob) => this.refs.update((all) => ({ ...all, [r.id]: URL.createObjectURL(blob) })) }),
    );
  }

  fmt(amount: number) {
    return money(amount, this.order()?.currency ?? 'USD');
  }

  latestNote(kind: string) {
    const o = this.order();
    const file = o?.files.find((f) => f.kind === kind);
    if (!o || !file) return null;
    if (file.status === 'REVISION_REQUESTED') return `Client asked: ${file.client_note}`;
    if (file.status === 'QC_FAILED') return `QC notes: ${o.checks.find((c) => !c.passed)?.notes ?? ''}`;
    return null;
  }

  pick(part: string, input: HTMLInputElement) {
    this.picked[part] = input.files?.[0] ?? null;
  }

  private run(call: ReturnType<ProductionApi['detail']>, message: string) {
    this.busy.set(true);
    call.subscribe({
      next: (o) => {
        this.set(o);
        this.busy.set(false);
        this.toast.open(message);
      },
      error: (e) => {
        this.busy.set(false);
        this.toast.open(errorText(e)[0]);
      },
    });
  }

  async upload(kind: string) {
    const original = this.picked['original'];
    if (!original) return;
    this.busy.set(true);
    try {
      const body = new FormData();
      body.append('preview', await watermarkedPreview(original, 'Digital Maker World'), 'preview.jpg');
      body.append('original', original, original.name);
      if (this.picked['jpg']) body.append('jpg', this.picked['jpg'], this.picked['jpg'].name);
      if (this.picked['source']) body.append('source', this.picked['source'], this.picked['source'].name);
      this.picked = {};
      this.run(this.api.upload(this.id, kind, body), 'Uploaded. It is now waiting for QC.');
    } catch (e) {
      this.busy.set(false);
      this.toast.open(e instanceof Error ? e.message : 'Upload failed');
    }
  }

  check(gate: number, pass: boolean) {
    this.run(this.api.gate(this.id, gate, { pass, ticked: this.ticked, notes: this.notes.trim() || undefined }), pass ? `Gate ${gate} passed` : 'Sent back to the artist');
  }

  assign() {
    this.run(this.api.assign(this.id, { pm_id: this.pmId, artist_id: this.artistId }), 'Team saved');
  }

  saveLate() {
    if (this.lateReason.trim().length < 3) return;
    this.run(this.api.lateReason(this.id, this.lateReason.trim()), 'Reason saved');
  }

  download(f: OrderFileRow, part: 'original' | 'jpg' | 'source') {
    this.api.file(this.id, f.id, part).subscribe((blob) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${f.kind}-v${f.version}-${part}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }
}
