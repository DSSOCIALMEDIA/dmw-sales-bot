import { DatePipe } from '@angular/common';
import { Component, inject, input, OnChanges, output, signal } from '@angular/core';
import { MatSnackBar } from '@angular/material/snack-bar';
import { errorText } from '../../core/auth';
import { VersionSummary } from '../../core/models';
import { SettingsApi, VersionedKind } from '../../core/settings-api';

@Component({
  selector: 'app-version-history',
  imports: [DatePipe],
  template: `
    <section class="card">
      <div class="card-header"><h2>Version history</h2></div>
      <div class="table-wrap">
        <table class="table">
          <thead><tr><th>Version</th><th>Note</th><th>Published</th><th></th></tr></thead>
          <tbody>
            @for (row of rows(); track row.version) {
              <tr>
                <td><strong>v{{ row.version }}</strong></td>
                <td>{{ row.note || 'No note' }}</td>
                <td>{{ row.created_at | date: 'medium' }}</td>
                <td>
                  @if (row.version === current()) {
                    <span class="chip chip-success"><span class="icon" aria-hidden="true">check_circle</span>Live</span>
                  } @else if (confirming() === row.version) {
                    <button class="btn btn-primary btn-small" type="button" (click)="restore(row.version)">Confirm restore</button>
                  } @else {
                    <button class="btn btn-secondary btn-small" type="button" (click)="confirming.set(row.version)">Restore</button>
                  }
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    </section>
  `,
})
export class VersionHistory implements OnChanges {
  private readonly api = inject(SettingsApi);
  private readonly toast = inject(MatSnackBar);
  readonly kind = input.required<VersionedKind>();
  readonly current = input.required<number>();
  readonly restored = output<void>();
  readonly rows = signal<VersionSummary[]>([]);
  readonly confirming = signal<number | null>(null);

  ngOnChanges() {
    this.confirming.set(null);
    this.api.versions(this.kind()).subscribe((rows) => this.rows.set(rows));
  }

  restore(version: number) {
    this.api.restore(this.kind(), version, this.current()).subscribe({
      next: (row) => {
        this.toast.open(`Version ${version} is live again as v${row.version}`);
        this.restored.emit();
      },
      error: (error) => this.toast.open(errorText(error)[0]),
    });
  }
}
