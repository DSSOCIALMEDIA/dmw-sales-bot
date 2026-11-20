import { Component, inject, OnDestroy, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatSnackBar } from '@angular/material/snack-bar';
import { RouterLink } from '@angular/router';
import { errorText } from '../core/auth';
import { CHANNELS, HandoverRow, InboxLive, LeadsApi } from '../core/leads-api';

@Component({
  selector: 'app-handovers-page',
  imports: [RouterLink],
  template: `
    <div class="page-head"><h1>Handovers</h1><p>Chats waiting for a person. The most urgent are first.</p></div>
    <section class="card">
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>Time left</th><th>Client</th><th>Reason</th><th>For</th><th>Assigned</th><th>Actions</th></tr></thead>
          <tbody>
            @for (row of rows(); track row.id) {
              <tr>
                <td>
                  <span class="chip" [class.chip-danger]="left(row) < 0" [class.chip-warning]="left(row) >= 0 && left(row) < 30">
                    <span class="icon" aria-hidden="true">schedule</span>{{ leftText(row) }}
                  </span>
                </td>
                <td><span class="row"><span class="icon" aria-hidden="true">{{ channels[row.lead.channel].icon }}</span><strong>{{ row.lead.name || row.lead.handle || 'Unknown client' }}</strong></span></td>
                <td>{{ row.reason }}</td>
                <td>{{ row.target_role === 'SUPER_ADMIN' ? 'Super admin' : 'Seller' }}</td>
                <td>{{ row.assignee?.name || 'Not assigned' }}</td>
                <td>
                  <div class="row">
                    <a class="btn btn-primary btn-small" [routerLink]="['/inbox', row.lead.id]">Open chat</a>
                    <button class="btn btn-secondary btn-small" type="button" (click)="close(row)">Close</button>
                  </div>
                </td>
              </tr>
            } @empty {
              <tr><td colspan="6" class="muted">{{ loaded() ? 'No chats are waiting.' : 'Loading...' }}</td></tr>
            }
          </tbody>
        </table>
      </div>
    </section>
  `,
})
export class HandoversPage implements OnDestroy {
  private readonly api = inject(LeadsApi);
  private readonly toast = inject(MatSnackBar);
  private readonly clock = setInterval(() => this.now.set(Date.now()), 30_000);
  readonly now = signal(Date.now());
  readonly channels = CHANNELS;
  readonly rows = signal<HandoverRow[]>([]);
  readonly loaded = signal(false);

  constructor() {
    const live = inject(InboxLive);
    live.connect();
    live.changed.pipe(takeUntilDestroyed()).subscribe(() => this.load());
    this.load();
  }

  ngOnDestroy() {
    clearInterval(this.clock);
  }

  load() {
    this.api.handovers().subscribe({
      next: (rows) => {
        this.rows.set(rows);
        this.loaded.set(true);
      },
      error: (error) => this.toast.open(errorText(error)[0]),
    });
  }

  left(row: HandoverRow) {
    return Math.round((new Date(row.due_at).getTime() - this.now()) / 60_000);
  }

  leftText(row: HandoverRow) {
    const minutes = Math.abs(this.left(row));
    const text = minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m`;
    return this.left(row) < 0 ? `${text} late` : text;
  }

  close(row: HandoverRow) {
    this.api.closeHandover(row.id).subscribe({
      next: () => this.load(),
      error: (error) => this.toast.open(errorText(error)[0]),
    });
  }
}
