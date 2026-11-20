import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AuthService, errorText } from '../core/auth';
import { DesignReport, LeadDetail, LeadsApi, Risk } from '../core/leads-api';
import { MessageAttachment } from './conversation';

const FRAMING: Record<string, string> = { headshot: 'Headshot', half_body: 'Half body', full_body: 'Full body' };
const BACKGROUND: Record<string, string> = { none: 'No background', simple: 'Simple background', detailed: 'Detailed background' };
const RISK_LABEL: Record<Risk, string> = { NONE: 'none', LOW: 'low', MEDIUM: 'medium', HIGH: 'high' };
const POLICY_LABEL: Record<DesignReport['policy_flag'], string> = { CLEAR: 'clear', REVIEW: 'needs review', BLOCKED: 'blocked' };

interface EditForm {
  style: string;
  subjects: string;
  framing: string;
  background: string;
  complexity: number;
  photo_quality: string;
  suggested_tier: string;
  suggested_days: number | null;
  plain_reading: string;
  notes: string;
  ip_risk: string;
  copy_risk: string;
  policy_flag: string;
}

/** Design report view (PDF screen 4): the image, what the AI saw, and risk badges. Staff can correct it. */
@Component({
  selector: 'app-design-reports',
  imports: [FormsModule, MessageAttachment],
  template: `
    <section class="panel-section">
      <div class="row-between">
        <h3>Design check</h3>
        @if (reports().length) {
          <span class="chip" [class.chip-success]="allClear()" [class.chip-warning]="!allClear()">{{ allClear() ? 'Clear for quote' : 'Needs review' }}</span>
        }
      </div>

      @for (report of reports(); track report.id) {
        <article class="design-report">
          @if (report.message_id !== null && report.attachment_index !== null) {
            <div class="design-thumb">
              <app-message-attachment [leadId]="lead().id" [messageId]="report.message_id" [index]="report.attachment_index" [isImage]="true" />
            </div>
          }

          @if (report.error) {
            <div class="alert alert-warning">
              <span class="icon" aria-hidden="true">warning</span>
              <span>This image could not be read: {{ report.error }} Please look at it yourself, or press Analyse again.</span>
            </div>
          } @else if (editing() === report.id) {
            <form class="stack design-edit" (ngSubmit)="save(report)">
              <label class="field"><span>What the client sees</span><textarea class="input" name="reading" rows="3" maxlength="400" required [(ngModel)]="form.plain_reading"></textarea></label>
              <label class="field"><span>Style</span><input class="input" name="style" maxlength="120" [(ngModel)]="form.style" /></label>
              <label class="field"><span>Subjects, comma separated</span><input class="input" name="subjects" [(ngModel)]="form.subjects" /></label>
              <div class="design-edit-grid">
                <label class="field">
                  <span>Framing</span>
                  <select class="input" name="framing" [(ngModel)]="form.framing">
                    <option value="">Not sure</option>
                    <option value="headshot">Headshot</option>
                    <option value="half_body">Half body</option>
                    <option value="full_body">Full body</option>
                  </select>
                </label>
                <label class="field">
                  <span>Background</span>
                  <select class="input" name="background" [(ngModel)]="form.background">
                    <option value="">Not sure</option>
                    <option value="none">None</option>
                    <option value="simple">Simple</option>
                    <option value="detailed">Detailed</option>
                  </select>
                </label>
                <label class="field">
                  <span>Complexity</span>
                  <select class="input" name="complexity" [(ngModel)]="form.complexity">
                    @for (level of [1, 2, 3, 4, 5]; track level) { <option [ngValue]="level">{{ level }} of 5</option> }
                  </select>
                </label>
                <label class="field">
                  <span>Photo quality</span>
                  <select class="input" name="quality" [(ngModel)]="form.photo_quality">
                    <option value="good">Good</option>
                    <option value="ok">OK</option>
                    <option value="poor">Poor</option>
                  </select>
                </label>
                <label class="field">
                  <span>Suggested tier</span>
                  <select class="input" name="tier" [(ngModel)]="form.suggested_tier">
                    <option value="basic">Basic</option>
                    <option value="standard">Standard</option>
                    <option value="premium">Premium</option>
                  </select>
                </label>
                <label class="field"><span>Suggested days</span><input class="input" type="number" name="days" min="1" max="120" [(ngModel)]="form.suggested_days" /></label>
              </div>
              <label class="field"><span>Notes for the artist</span><textarea class="input" name="notes" rows="2" maxlength="600" [(ngModel)]="form.notes"></textarea></label>
              @if (isAdmin()) {
                <div class="design-edit-grid">
                  <label class="field">
                    <span>IP risk</span>
                    <select class="input" name="ip" [(ngModel)]="form.ip_risk">
                      @for (level of riskLevels; track level) { <option [value]="level">{{ level }}</option> }
                    </select>
                  </label>
                  <label class="field">
                    <span>Copy risk</span>
                    <select class="input" name="copy" [(ngModel)]="form.copy_risk">
                      @for (level of riskLevels; track level) { <option [value]="level">{{ level }}</option> }
                    </select>
                  </label>
                  <label class="field">
                    <span>Policy</span>
                    <select class="input" name="policy" [(ngModel)]="form.policy_flag">
                      <option value="clear">clear</option>
                      <option value="review">needs review</option>
                      <option value="blocked">blocked</option>
                    </select>
                  </label>
                </div>
              } @else {
                <p class="muted">Only the super admin can change the risk badges.</p>
              }
              <div class="row">
                <button class="btn btn-primary btn-small" type="submit" [disabled]="busy()">Save</button>
                <button class="btn btn-secondary btn-small" type="button" (click)="editing.set(null)">Cancel</button>
              </div>
            </form>
          } @else {
            @if (report.report_json.plain_reading) {
              <p class="design-reading">{{ report.report_json.plain_reading }}</p>
            }
            <div class="chip-row" aria-label="Risk">
              <span class="chip" [class]="riskClass(report.ip_risk)">IP {{ riskLabel[report.ip_risk] }}</span>
              <span class="chip" [class]="riskClass(report.copy_risk)">Copy {{ riskLabel[report.copy_risk] }}</span>
              <span class="chip" [class]="policyClass(report.policy_flag)">Policy {{ policyLabel[report.policy_flag] }}</span>
            </div>
            @if (report.report_json.risk_reason) { <p class="muted">{{ report.report_json.risk_reason }}</p> }
            <div class="chip-row" aria-label="What the AI saw">
              @for (item of detected(report); track item) { <span class="chip chip-neutral">{{ item }}</span> }
            </div>
            @if (report.report_json.text_in_image) { <p class="muted">Text in image: {{ report.report_json.text_in_image }}</p> }
            @if (report.report_json.notes) { <p class="muted">{{ report.report_json.notes }}</p> }
            <div class="row-between">
              <span class="muted">{{ report.reviewed_at ? 'Checked by staff' : 'Read by AI' }}</span>
              <button class="btn btn-secondary btn-small" type="button" (click)="edit(report)">Edit</button>
            </div>
          }
        </article>
      } @empty {
        <p class="muted">{{ loading() ? 'Loading...' : 'No reference images read yet. The bot reads each image the client sends.' }}</p>
      }

      @if (error()) { <div class="alert alert-danger" role="alert">{{ error() }}</div> }
      <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="analyse()">
        <span class="icon" aria-hidden="true">image_search</span>{{ busy() ? 'Reading images...' : reports().length ? 'Analyse again' : 'Analyse images' }}
      </button>
    </section>
  `,
})
export class DesignReports {
  private readonly api = inject(LeadsApi);
  private readonly auth = inject(AuthService);
  private readonly toast = inject(MatSnackBar);
  readonly lead = input.required<LeadDetail>();
  readonly reports = signal<DesignReport[]>([]);
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly editing = signal<string | null>(null);
  readonly isAdmin = computed(() => this.auth.role() === 'SUPER_ADMIN');
  readonly allClear = computed(() =>
    this.reports().every((r) => r.policy_flag === 'CLEAR' && !['MEDIUM', 'HIGH'].includes(r.ip_risk) && !['MEDIUM', 'HIGH'].includes(r.copy_risk)),
  );
  readonly riskLevels = ['none', 'low', 'medium', 'high'];
  readonly riskLabel = RISK_LABEL;
  readonly policyLabel = POLICY_LABEL;
  form: EditForm = this.blank();

  constructor() {
    // Reload whenever the lead is refreshed, for example after a live update.
    effect(() => {
      const id = this.lead().id;
      this.lead();
      untracked(() => this.load(id));
    });
  }

  private blank(): EditForm {
    return {
      style: '', subjects: '', framing: '', background: '', complexity: 3, photo_quality: 'ok',
      suggested_tier: 'standard', suggested_days: null, plain_reading: '', notes: '', ip_risk: 'none', copy_risk: 'none', policy_flag: 'clear',
    };
  }

  private load(id: string) {
    this.api.designReports(id).subscribe({
      next: (reports) => {
        // Do not throw away an edit in progress when a live update arrives.
        if (!this.editing()) this.reports.set(reports);
        this.loading.set(false);
      },
      error: () => this.loading.set(false),
    });
  }

  detected(report: DesignReport) {
    const r = report.report_json;
    return [
      r.style,
      r.subjects?.length ? r.subjects.join(', ') : null,
      r.framing ? FRAMING[r.framing] : null,
      r.background ? BACKGROUND[r.background] : null,
      report.complexity ? `Complexity ${report.complexity} of 5` : null,
      r.photo_quality ? `Photo ${r.photo_quality}` : null,
      r.suggested_tier ? `Suggested ${r.suggested_tier}` : null,
      r.suggested_days ? `About ${r.suggested_days} days` : null,
      r.ai_made_signs ? 'Looks AI-made' : null,
    ].filter((item): item is string => Boolean(item));
  }

  riskClass(level: Risk) {
    return level === 'HIGH' ? 'chip chip-danger' : level === 'MEDIUM' ? 'chip chip-warning' : 'chip chip-success';
  }

  policyClass(flag: DesignReport['policy_flag']) {
    return flag === 'BLOCKED' ? 'chip chip-danger' : flag === 'REVIEW' ? 'chip chip-warning' : 'chip chip-success';
  }

  edit(report: DesignReport) {
    const r = report.report_json;
    this.error.set('');
    this.form = {
      style: r.style ?? '',
      subjects: (r.subjects ?? []).join(', '),
      framing: r.framing ?? '',
      background: r.background ?? '',
      complexity: report.complexity ?? 3,
      photo_quality: r.photo_quality ?? 'ok',
      suggested_tier: r.suggested_tier ?? 'standard',
      suggested_days: r.suggested_days ?? null,
      plain_reading: r.plain_reading ?? '',
      notes: r.notes ?? '',
      ip_risk: report.ip_risk.toLowerCase(),
      copy_risk: report.copy_risk.toLowerCase(),
      policy_flag: report.policy_flag.toLowerCase(),
    };
    this.editing.set(report.id);
  }

  save(report: DesignReport) {
    const f = this.form;
    const patch: Record<string, unknown> = {
      style: f.style.trim() || null,
      subjects: f.subjects.split(',').map((item) => item.trim()).filter(Boolean).slice(0, 12),
      framing: f.framing || null,
      background: f.background || null,
      complexity: Number(f.complexity),
      photo_quality: f.photo_quality,
      suggested_tier: f.suggested_tier,
      suggested_days: f.suggested_days ? Number(f.suggested_days) : null,
      plain_reading: f.plain_reading.trim(),
      notes: f.notes.trim(),
    };
    // Risk fields are sent only when the super admin changed them.
    if (this.isAdmin()) {
      if (f.ip_risk !== report.ip_risk.toLowerCase()) patch['ip_risk'] = f.ip_risk;
      if (f.copy_risk !== report.copy_risk.toLowerCase()) patch['copy_risk'] = f.copy_risk;
      if (f.policy_flag !== report.policy_flag.toLowerCase()) patch['policy_flag'] = f.policy_flag;
    }
    this.busy.set(true);
    this.error.set('');
    this.api.updateDesign(report.id, patch).subscribe({
      next: (saved) => {
        this.reports.update((list) => list.map((item) => (item.id === saved.id ? saved : item)));
        this.editing.set(null);
        this.busy.set(false);
        this.toast.open('Design report saved');
      },
      error: (error) => {
        this.error.set(errorText(error)[0]);
        this.busy.set(false);
      },
    });
  }

  analyse() {
    this.busy.set(true);
    this.error.set('');
    this.editing.set(null);
    this.api.analyseDesign(this.lead().id).subscribe({
      next: (reports) => {
        this.reports.set(reports);
        this.busy.set(false);
        this.toast.open('Images read again');
      },
      error: (error) => {
        this.error.set(errorText(error)[0]);
        this.busy.set(false);
      },
    });
  }
}
