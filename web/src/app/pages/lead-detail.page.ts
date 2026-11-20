import { Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { errorText } from '../core/auth';
import { InboxLive, LeadDetail, LeadsApi } from '../core/leads-api';
import { LeadPanel } from './lead-panel';

@Component({
  selector: 'app-lead-detail-page',
  imports: [RouterLink, LeadPanel],
  template: `
    <div class="row-between page-head">
      <div>
        <a routerLink="/leads">Back to leads</a>
        <h1>{{ lead()?.name || lead()?.handle || 'Lead' }}</h1>
      </div>
      @if (lead(); as l) { <a class="btn btn-primary" [routerLink]="['/inbox', l.id]">Open chat</a> }
    </div>
    @if (error()) { <div class="alert alert-danger" role="alert">{{ error() }}</div> }
    <section class="card card-body lead-detail"><app-lead-panel [lead]="lead()" (saved)="lead.set($event)" /></section>
  `,
})
export class LeadDetailPage {
  private readonly api = inject(LeadsApi);
  private readonly id = inject(ActivatedRoute).snapshot.paramMap.get('id') ?? '';
  readonly lead = signal<LeadDetail | null>(null);
  readonly error = signal('');

  constructor() {
    const live = inject(InboxLive);
    live.connect();
    live.changed.pipe(takeUntilDestroyed()).subscribe((id) => {
      if (id === this.id) this.load();
    });
    this.load();
  }

  private load() {
    this.api.get(this.id).subscribe({
      next: (lead) => this.lead.set(lead),
      error: (error) => this.error.set(errorText(error)[0]),
    });
  }
}
