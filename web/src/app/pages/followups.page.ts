import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { RouterLink } from '@angular/router';
import { errorText } from '../core/auth';
import { FollowupRow, FollowupsApi, relative } from '../core/followups-api';
import { CHANNELS, STAGES } from '../core/leads-api';

/** PDF screen 7: scheduled touches, pause and cancel, and the manual tasks a person must send. */
@Component({
  selector: 'app-followups-page',
  imports: [DatePipe, RouterLink],
  template: `
    <div class="page-head">
      <div><h1>Follow-ups</h1><p class="muted">Touches stop the moment the client replies, pays or says stop. They are sent only between the send times in Settings, in the client's time zone.</p></div>
    </div>
    <nav class="tabs" aria-label="Sections">
      <button type="button" class="tab" [class.active]="tab() === 'manual'" (click)="tab.set('manual')">Manual tasks ({{ manual().length }})</button>
      <button type="button" class="tab" [class.active]="tab() === 'scheduled'" (click)="tab.set('scheduled')">Scheduled ({{ scheduled().length }})</button>
      <button type="button" class="tab" [class.active]="tab() === 'history'" (click)="tab.set('history')">History</button>
    </nav>

    @if (tab() === 'manual') {
      <div class="stack">
        @for (t of manual(); track t.id) {
          <article class="card">
            <div class="card-body stack">
              <div class="row-between">
                <div>
                  <h2><a [routerLink]="['/inbox', t.lead_id]">{{ name(t) }}</a></h2>
                  <p class="muted">{{ channel(t) }}, {{ stages[t.stage] || t.stage }}, touch {{ t.touch_no }}: {{ t.label }}, due {{ rel(t.scheduled_at) }}</p>
                </div>
                <span class="chip chip-warning">Send by hand</span>
              </div>
              @if (t.cancel_reason) { <p class="muted"><span class="icon" aria-hidden="true">info</span> {{ t.cancel_reason }}</p> }
              <p class="task-text">{{ t.text }}</p>
              <div class="row">
                <button class="btn btn-secondary" type="button" (click)="copy(t.text || '')"><span class="icon" aria-hidden="true">content_copy</span>Copy text</button>
                <a class="btn btn-secondary" [routerLink]="['/inbox', t.lead_id]">Open chat</a>
                <button class="btn btn-primary" type="button" [disabled]="busy()" (click)="done(t)">I sent it</button>
                <button class="btn btn-ghost" type="button" [disabled]="busy()" (click)="cancel(t)">Skip</button>
              </div>
            </div>
          </article>
        } @empty {
          <div class="card card-body empty"><span class="icon" aria-hidden="true">task_alt</span><p>No manual tasks. Touches that cannot be sent automatically appear here.</p></div>
        }
      </div>
    }

    @if (tab() === 'scheduled') {
      <div class="card table-wrap">
        <table class="table">
          <thead><tr><th>Client</th><th>Stage</th><th>Touch</th><th>When</th><th></th></tr></thead>
          <tbody>
            @for (t of scheduled(); track t.id) {
              <tr>
                <td><a [routerLink]="['/inbox', t.lead_id]">{{ name(t) }}</a>@if (t.lead?.followups_paused) { <span class="chip chip-neutral">Paused</span> }</td>
                <td>{{ stages[t.stage] || t.stage }}</td>
                <td>{{ t.touch_no }}. {{ t.label }}</td>
                <td>{{ t.scheduled_at | date: 'medium' }} <span class="muted">({{ rel(t.scheduled_at) }})</span></td>
                <td class="num"><button class="btn btn-ghost btn-small" type="button" [disabled]="busy()" (click)="cancel(t)">Cancel</button></td>
              </tr>
            } @empty {
              <tr><td colspan="5" class="muted">Nothing scheduled. A plan starts when a chat is waiting for the client.</td></tr>
            }
          </tbody>
        </table>
      </div>
    }

    @if (tab() === 'history') {
      <div class="card table-wrap">
        <table class="table">
          <thead><tr><th>Client</th><th>Touch</th><th>Result</th><th>When</th></tr></thead>
          <tbody>
            @for (t of history(); track t.id) {
              <tr>
                <td><a [routerLink]="['/inbox', t.lead_id]">{{ name(t) }}</a></td>
                <td>{{ stages[t.stage] || t.stage }}, {{ t.touch_no }}. {{ t.label }}</td>
                <td>
                  @if (t.status === 'sent') { <span class="chip chip-success">{{ t.done_by ? 'Sent by hand' : 'Sent' }}</span> }
                  @else if (t.status === 'cancelled') { <span class="chip chip-neutral">Stopped</span> <span class="muted">{{ t.cancel_reason }}</span> }
                  @else { <span class="chip">{{ t.status }}</span> }
                </td>
                <td>{{ (t.sent_at || t.cancelled_at || t.scheduled_at) | date: 'short' }}</td>
              </tr>
            } @empty {
              <tr><td colspan="4" class="muted">No follow-ups yet.</td></tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
})
export class FollowupsPage {
  private readonly api = inject(FollowupsApi);
  private readonly toast = inject(MatSnackBar);
  readonly stages = STAGES as Record<string, string>;
  readonly tab = signal<'manual' | 'scheduled' | 'history'>('manual');
  readonly manual = signal<FollowupRow[]>([]);
  readonly scheduled = signal<FollowupRow[]>([]);
  readonly history = signal<FollowupRow[]>([]);
  readonly busy = signal(false);

  constructor() {
    this.load();
  }

  private load() {
    this.api.manual().subscribe((rows) => {
      this.manual.set(rows);
      if (!rows.length && this.tab() === 'manual') this.tab.set('scheduled');
    });
    this.api.scheduled().subscribe((rows) => this.scheduled.set(rows));
    this.api.recent().subscribe((rows) => this.history.set(rows.filter((row) => row.status === 'sent' || row.status === 'cancelled')));
  }

  name(t: FollowupRow) {
    return t.lead?.name || t.lead?.handle || 'Client';
  }

  channel(t: FollowupRow) {
    return t.lead ? CHANNELS[t.lead.channel].label : '';
  }

  rel(iso: string) {
    return relative(iso);
  }

  copy(text: string) {
    void navigator.clipboard.writeText(text).then(
      () => this.toast.open('Text copied'),
      () => this.toast.open(text),
    );
  }

  private act(call: ReturnType<FollowupsApi['done']>, message: string) {
    this.busy.set(true);
    call.subscribe({
      next: () => {
        this.busy.set(false);
        this.toast.open(message);
        this.load();
      },
      error: (error) => {
        this.busy.set(false);
        this.toast.open(errorText(error)[0]);
      },
    });
  }

  done(t: FollowupRow) {
    this.act(this.api.done(t.id), 'Marked as sent');
  }

  cancel(t: FollowupRow) {
    this.act(this.api.cancel(t.id), 'Touch cancelled');
  }
}
