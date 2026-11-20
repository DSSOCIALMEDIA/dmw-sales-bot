import { DatePipe } from '@angular/common';
import { Component, inject, OnInit, signal } from '@angular/core';
import { errorText } from '../../core/auth';
import { AuditRow } from '../../core/models';
import { SettingsApi } from '../../core/settings-api';

@Component({
  selector: 'app-audit-tab',
  imports: [DatePipe],
  template: `
    <section class="card">
      <div class="card-header"><div><h2>Audit log</h2><p>The latest 100 important changes.</p></div></div>
      @if (error()) {
        <div class="card-body"><div class="alert alert-danger" role="alert">{{ error() }}</div></div>
      }
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>Time</th><th>Who</th><th>Action</th><th>Item</th></tr></thead>
          <tbody>
            @for (row of rows(); track row.id) {
              <tr>
                <td>{{ row.created_at | date: 'medium' }}</td>
                <td>{{ row.actor?.name || 'System' }}</td>
                <td><span class="chip">{{ row.action }}</span></td>
                <td>{{ row.entity_type }}{{ row.entity_type === 'user' ? '' : ' ' + (row.entity_id ?? '') }}</td>
              </tr>
            } @empty {
              <tr><td colspan="4" class="muted">No changes yet.</td></tr>
            }
          </tbody>
        </table>
      </div>
    </section>
  `,
})
export class AuditTab implements OnInit {
  private readonly api = inject(SettingsApi);
  readonly rows = signal<AuditRow[]>([]);
  readonly error = signal('');

  ngOnInit() {
    this.api.auditLog().subscribe({
      next: (rows) => this.rows.set(rows),
      error: (error) => this.error.set(errorText(error)[0]),
    });
  }
}
