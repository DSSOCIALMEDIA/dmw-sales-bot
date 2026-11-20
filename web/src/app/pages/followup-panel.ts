import { DatePipe } from '@angular/common';
import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { RouterLink } from '@angular/router';
import { errorText } from '../core/auth';
import { FollowupsApi, LeadFollowups, relative } from '../core/followups-api';
import { LeadDetail } from '../core/leads-api';

/** Follow-ups of one lead, in the lead panel: what is next, and a pause switch. */
@Component({
  selector: 'app-followup-panel',
  imports: [DatePipe, RouterLink],
  template: `
    <section class="panel-section">
      <div class="row-between">
        <h3>Follow-ups</h3>
        @if (data(); as d) {
          <button class="btn btn-secondary btn-small" type="button" [disabled]="busy()" (click)="toggle(!d.paused)">
            <span class="icon" aria-hidden="true">{{ d.paused ? 'play_arrow' : 'pause' }}</span>{{ d.paused ? 'Resume' : 'Pause' }}
          </button>
        }
      </div>
      @if (data(); as d) {
        @if (d.opted_out) { <div class="alert alert-warning"><span class="icon" aria-hidden="true">block</span>The client asked to stop. No follow-ups are sent.</div> }
        @if (d.paused) { <p class="muted">Paused for this client. Nothing is sent until you resume.</p> }
        @for (t of upcoming(); track t.id) {
          <div class="payment-row">
            <span class="chip" [class.chip-warning]="t.status === 'manual'">{{ t.status === 'manual' ? 'Manual' : t.touch_no + ' of ' + total() }}</span>
            <span>{{ t.label }}</span>
            <span class="muted">{{ t.status === 'manual' ? 'send by hand' : rel(t.scheduled_at) }}</span>
          </div>
        } @empty {
          <p class="muted">{{ d.opted_out ? '' : 'Nothing planned. A plan starts when the chat waits for the client.' }}</p>
        }
        @if (lastSent(); as s) { <p class="muted">Last touch: {{ s.label }}, {{ s.sent_at | date: 'short' }}</p> }
        <a class="link" routerLink="/follow-ups">All follow-ups</a>
      }
    </section>
  `,
})
export class FollowupPanel {
  private readonly api = inject(FollowupsApi);
  private readonly toast = inject(MatSnackBar);
  readonly lead = input.required<LeadDetail>();
  readonly data = signal<LeadFollowups | null>(null);
  readonly busy = signal(false);
  readonly upcoming = computed(() => (this.data()?.touches ?? []).filter((t) => t.status === 'scheduled' || t.status === 'manual').sort((a, b) => a.touch_no - b.touch_no).slice(0, 5));
  readonly total = computed(() => {
    const open = this.upcoming()[0];
    return open ? (this.data()?.touches ?? []).filter((t) => t.anchor_at === open.anchor_at && t.stage === open.stage).length : 0;
  });
  readonly lastSent = computed(() => (this.data()?.touches ?? []).filter((t) => t.status === 'sent').sort((a, b) => (b.sent_at ?? '').localeCompare(a.sent_at ?? ''))[0] ?? null);

  constructor() {
    effect(() => {
      const id = this.lead().id;
      this.lead();
      untracked(() => this.api.forLead(id).subscribe({ next: (d) => this.data.set(d), error: () => this.data.set(null) }));
    });
  }

  rel(iso: string) {
    return relative(iso);
  }

  toggle(paused: boolean) {
    this.busy.set(true);
    this.api.pause(this.lead().id, paused).subscribe({
      next: (d) => {
        this.data.set(d);
        this.busy.set(false);
        this.toast.open(paused ? 'Follow-ups paused for this client' : 'Follow-ups resumed');
      },
      error: (error) => {
        this.busy.set(false);
        this.toast.open(errorText(error)[0]);
      },
    });
  }
}
