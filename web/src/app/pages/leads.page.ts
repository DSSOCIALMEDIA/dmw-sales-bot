import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { debounceTime, Subject } from 'rxjs';
import { errorText } from '../core/auth';
import { CHANNELS, InboxLive, LeadRow, LeadsApi, STAGES } from '../core/leads-api';

@Component({
  selector: 'app-leads-page',
  imports: [FormsModule, DatePipe, RouterLink],
  template: `
    <div class="page-head"><h1>Leads</h1><p>Every enquiry from every channel, as one record per client.</p></div>
    <section class="card">
      <div class="card-header leads-tools">
        <input class="input" placeholder="Search name, handle, email or phone" aria-label="Search leads" [(ngModel)]="q" (ngModelChange)="changes.next()" />
        <select class="input" aria-label="Channel" [(ngModel)]="channel" (ngModelChange)="load()">
          <option value="">All channels</option>
          @for (item of channelList; track item[0]) { <option [value]="item[0]">{{ item[1].label }}</option> }
        </select>
        <select class="input" aria-label="Stage" [(ngModel)]="stage" (ngModelChange)="load()">
          <option value="">All stages</option>
          @for (item of stageList; track item[0]) { <option [value]="item[0]">{{ item[1] }}</option> }
        </select>
      </div>
      @if (error()) { <div class="card-body"><div class="alert alert-danger" role="alert">{{ error() }}</div></div> }
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>Client</th><th>Channel</th><th>Contact</th><th>Stage</th><th>Assigned</th><th>Last message</th></tr></thead>
          <tbody>
            @for (lead of leads(); track lead.id) {
              <tr>
                <td><a [routerLink]="['/leads', lead.id]"><strong>{{ lead.name || lead.handle || 'Unknown client' }}</strong></a></td>
                <td><span class="row"><span class="icon" aria-hidden="true">{{ channels[lead.channel].icon }}</span>{{ channels[lead.channel].label }}</span></td>
                <td>{{ lead.phone ? '+' + lead.phone : lead.email }}</td>
                <td><span class="chip">{{ stages[lead.stage] }}</span></td>
                <td>{{ lead.assigned_seller?.name || 'Not assigned' }}</td>
                <td>{{ lead.last_message_at | date: 'short' }}</td>
              </tr>
            } @empty {
              <tr><td colspan="6" class="muted">{{ loaded() ? 'No leads found.' : 'Loading...' }}</td></tr>
            }
          </tbody>
        </table>
      </div>
    </section>
  `,
})
export class LeadsPage {
  private readonly api = inject(LeadsApi);
  readonly changes = new Subject<void>();
  readonly channels = CHANNELS;
  readonly stages = STAGES;
  readonly channelList = Object.entries(CHANNELS);
  readonly stageList = Object.entries(STAGES);
  readonly leads = signal<LeadRow[]>([]);
  readonly loaded = signal(false);
  readonly error = signal('');
  q = '';
  channel = '';
  stage = '';

  constructor() {
    const live = inject(InboxLive);
    live.connect();
    this.changes.pipe(debounceTime(250), takeUntilDestroyed()).subscribe(() => this.load());
    live.changed.pipe(takeUntilDestroyed()).subscribe(() => this.changes.next());
    inject(ActivatedRoute).queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      this.q = params.get('q') ?? '';
      this.load();
    });
  }

  load() {
    this.api.list({ q: this.q, channel: this.channel, stage: this.stage }).subscribe({
      next: (leads) => {
        this.leads.set(leads);
        this.loaded.set(true);
      },
      error: (error) => {
        this.error.set(errorText(error)[0]);
        this.loaded.set(true);
      },
    });
  }
}
