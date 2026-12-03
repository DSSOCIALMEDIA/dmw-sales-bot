import { DatePipe } from '@angular/common';
import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AuthService, errorText } from '../core/auth';
import { CHANNELS, LeadDetail, LeadsApi, STAGES } from '../core/leads-api';
import { DesignReports } from './design-reports';
import { QuotePanel } from './quote-panel';
import { FollowupPanel } from './followup-panel';
import { GrowthPanel } from './growth-panel';

@Component({
  selector: 'app-lead-panel',
  imports: [FormsModule, DatePipe, DesignReports, QuotePanel, FollowupPanel, GrowthPanel],
  template: `
    @if (lead(); as l) {
      <div class="panel-stack">
        <section class="panel-section">
          <div class="row-between">
            <h3>Client</h3>
            <span class="chip">{{ stages[l.stage] }}</span>
          </div>
          <form class="panel-form" (ngSubmit)="save()">
            <label class="field"><span>Name</span><input class="input" name="name" [(ngModel)]="form.name" /></label>
            <label class="field"><span>Phone with country code</span><input class="input" name="phone" [(ngModel)]="form.phone" /></label>
            <label class="field"><span>Email</span><input class="input" type="email" name="email" [(ngModel)]="form.email" /></label>
            <label class="field"><span>Country code</span><input class="input" name="country" maxlength="2" [(ngModel)]="form.country" /></label>
            <label class="field"><span>Language</span><input class="input" name="language" [(ngModel)]="form.language" /></label>
            <label class="field">
              <span>Assigned seller</span>
              <select class="input" name="seller" [(ngModel)]="form.assigned_seller_id">
                <option [ngValue]="null">Not assigned</option>
                @for (seller of sellerOptions(); track seller.id) { <option [ngValue]="seller.id">{{ seller.name }}</option> }
              </select>
            </label>
            @if (error()) { <div class="alert alert-danger" role="alert">{{ error() }}</div> }
            <button class="btn btn-secondary" type="submit" [disabled]="busy()">Save changes</button>
          </form>
        </section>

        <section class="panel-section">
          <div class="row-between">
            <h3>Score</h3>
            <span class="chip" [class.chip-danger]="l.temperature === 'HOT'" [class.chip-warning]="l.temperature === 'WARM'" [class.chip-neutral]="l.temperature === 'COLD' || !l.temperature">{{ l.score }} {{ l.temperature ? temperature[l.temperature] : '' }}</span>
          </div>
          <dl class="facts score-facts">
            @for (item of scoreRows; track item[0]) {
              <dt>{{ item[1] }}</dt><dd>{{ l.score_breakdown[item[0]] || 0 }} / {{ item[2] }}</dd>
            }
          </dl>
        </section>

        <section class="panel-section">
          <h3>Brief</h3>
          @if (l.brief; as b) {
            <dl class="facts">
              <dt>Art type</dt><dd>{{ b.art_type || 'Not given' }}</dd>
              <dt>Purpose</dt><dd>{{ b.purpose || 'Not given' }}</dd>
              <dt>For</dt><dd>{{ b.recipient || 'Not given' }}</dd>
              <dt>Occasion</dt><dd>{{ b.occasion || 'Not given' }}</dd>
              <dt>Style</dt><dd>{{ b.style || 'Not given' }}</dd>
              <dt>Budget</dt><dd>{{ b.budget_tier || 'Not given' }}</dd>
              <dt>Deadline</dt><dd>{{ b.deadline ? (b.deadline | date: 'mediumDate') : 'Not given' }}</dd>
              <dt>Notes</dt><dd>{{ b.notes || 'None' }}</dd>
            </dl>
            @for (link of links(b.references); track link) { <a class="ref-link" [href]="link" target="_blank" rel="noopener noreferrer">{{ link }}</a> }
            @if (b.references.length > links(b.references).length) {
              <p class="muted">{{ b.references.length - links(b.references).length }} reference image(s) in the chat.</p>
            }
          } @else {
            <p class="muted">No brief yet.</p>
          }
        </section>

        <app-design-reports [lead]="l" />

        <app-quote-panel [lead]="l" />

        <app-followup-panel [lead]="l" />
        <app-growth-panel [lead]="l" />

        <section class="panel-section">
          <h3>Source</h3>
          <dl class="facts">
            <dt>Channel</dt><dd>{{ channels[l.channel].label }}</dd>
            <dt>Tag</dt><dd>{{ l.source_tag || 'None' }}</dd>
            <dt>Partner</dt><dd>{{ l.partner?.name || 'None' }}</dd>
            <dt>Created</dt><dd>{{ l.created_at | date: 'medium' }}</dd>
          </dl>
        </section>

        <section class="panel-section">
          <h3>Timeline</h3>
          @for (item of l.history; track item.id) {
            <p class="timeline-item"><strong>{{ item.action }}</strong><br />{{ item.actor?.name || 'System' }}, {{ item.created_at | date: 'short' }}</p>
          } @empty {
            <p class="muted">No changes yet.</p>
          }
        </section>

        @if (isAdmin() && l.name !== 'Deleted client') {
          <section class="panel-section danger-zone">
            <h3>Delete client data</h3>
            <p class="muted">Removes name, number, email, chat text, photos and payment screenshots. Amounts and orders stay for the accounts. This cannot be undone.</p>
            <label class="field"><span>Type DELETE to confirm</span><input class="input" name="confirmDelete" autocomplete="off" [ngModel]="confirmDelete()" (ngModelChange)="confirmDelete.set($event)" /></label>
            <button class="btn btn-danger" type="button" [disabled]="busy() || confirmDelete() !== 'DELETE'" (click)="deleteData(l.id)">Delete client data</button>
          </section>
        }
      </div>
    }
  `,
})
export class LeadPanel {
  private readonly api = inject(LeadsApi);
  private readonly toast = inject(MatSnackBar);
  private readonly auth = inject(AuthService);
  readonly lead = input.required<LeadDetail | null>();
  readonly saved = output<LeadDetail>();
  readonly channels = CHANNELS;
  readonly stages = STAGES;
  readonly temperature: Record<string, string> = { HOT: 'Hot', WARM: 'Warm', NURTURE: 'Nurture', COLD: 'Cold' };
  readonly scoreRows: [string, string, number][] = [
    ['budget', 'Budget', 25], ['clear_brief', 'Brief', 20], ['timeline', 'Timeline', 15], ['commercial_use', 'Commercial', 10],
    ['reply_speed', 'Reply speed', 10], ['source', 'Source', 10], ['policy_safe', 'Policy safe', 10],
  ];
  readonly sellers = signal<{ id: string; name: string }[]>([]);
  readonly busy = signal(false);
  readonly confirmDelete = signal('');
  readonly isAdmin = computed(() => this.auth.role() === 'SUPER_ADMIN');
  readonly error = signal('');
  readonly sellerOptions = computed(() => {
    if (this.auth.role() === 'SUPER_ADMIN') return this.sellers();
    const me = this.auth.user();
    const current = this.lead()?.assigned_seller;
    return [...(me ? [{ id: me.id, name: me.name }] : []), ...(current && current.id !== me?.id ? [current] : [])];
  });
  form = { name: '', phone: '', email: '', country: '', language: '', assigned_seller_id: null as string | null };

  constructor() {
    this.api.sellers().subscribe((sellers) => this.sellers.set(sellers));
    effect(() => {
      const lead = this.lead();
      if (!lead) return;
      this.error.set('');
      this.form = {
        name: lead.name ?? '',
        phone: lead.phone ?? '',
        email: lead.email ?? '',
        country: lead.country ?? '',
        language: lead.language ?? '',
        assigned_seller_id: lead.assigned_seller_id,
      };
    });
  }

  links(references: string[]) {
    return references.filter((item) => item.startsWith('http'));
  }

  save() {
    const lead = this.lead();
    if (!lead) return;
    this.busy.set(true);
    this.error.set('');
    this.api.update(lead.id, this.form).subscribe({
      next: (updated) => {
        this.toast.open('Lead saved');
        this.busy.set(false);
        this.saved.emit(updated);
      },
      error: (error) => {
        this.error.set(errorText(error)[0]);
        this.busy.set(false);
      },
    });
  }

  deleteData(id: string) {
    this.busy.set(true);
    this.api.deletePersonalData(id).subscribe({
      next: () => {
        this.busy.set(false);
        this.confirmDelete.set('');
        this.toast.open('Client data deleted');
        this.api.get(id).subscribe((lead) => this.saved.emit(lead));
      },
      error: (e) => {
        this.busy.set(false);
        this.toast.open(errorText(e)[0]);
      },
    });
  }
}
