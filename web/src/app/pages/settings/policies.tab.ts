import { Component, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { errorText } from '../../core/auth';
import { Policies } from '../../core/models';
import { SettingsApi, toKey } from '../../core/settings-api';
import { VersionHistory } from './version-history';

@Component({
  selector: 'app-policies-tab',
  imports: [FormsModule, VersionHistory],
  template: `
    @if (policies(); as p) {
      <form class="stack" (input)="dirty.set(true)" (ngSubmit)="publish()">
        <section class="card">
          <div class="card-header">
            <div>
              <h2>Client policies</h2>
              <p>Each quote stores the policy version the client agreed to.</p>
            </div>
            <div class="row">
              <span class="chip">Live v{{ version() }}</span>
              <button class="btn btn-secondary" type="button" (click)="add(p)">
                <span class="icon" aria-hidden="true">add</span>Add policy
              </button>
            </div>
          </div>
          <div class="card-body stack">
            @for (item of p.items; track $index; let i = $index) {
              <div class="stack policy-item">
                <div class="row">
                  <label class="field policy-title">
                    <span>Title</span>
                    <input class="input" [name]="'title' + i" required [(ngModel)]="item.title" />
                  </label>
                  <button class="btn btn-ghost btn-icon policy-remove" type="button" [attr.aria-label]="'Remove ' + item.title" [disabled]="p.items.length === 1" (click)="remove(p, i)">
                    <span class="icon" aria-hidden="true">delete</span>
                  </button>
                </div>
                <label class="field">
                  <span>Policy text</span>
                  <textarea class="input" [name]="'body' + i" required [(ngModel)]="item.body"></textarea>
                </label>
              </div>
            }
          </div>
        </section>

        @if (errors().length) {
          <div class="alert alert-danger" role="alert">
            <span class="icon" aria-hidden="true">error</span>
            <div>Could not publish:<ul>@for (text of errors(); track text) { <li>{{ text }}</li> }</ul></div>
          </div>
        }

        <div class="publish-bar">
          <input class="input" name="note" placeholder="What changed? (optional)" aria-label="Change note" [(ngModel)]="note" />
          <button class="btn btn-primary" type="submit" [disabled]="!dirty() || busy()">
            {{ busy() ? 'Publishing...' : 'Publish new version' }}
          </button>
        </div>
      </form>
      <app-version-history kind="policies" [current]="version()" (restored)="load()" />
    } @else {
      <div class="stack"><div class="skeleton"></div><div class="skeleton"></div></div>
    }
  `,
})
export class PoliciesTab implements OnInit {
  private readonly api = inject(SettingsApi);
  private readonly toast = inject(MatSnackBar);
  readonly policies = signal<Policies | null>(null);
  readonly version = signal(0);
  readonly dirty = signal(false);
  readonly busy = signal(false);
  readonly errors = signal<string[]>([]);
  note = '';

  ngOnInit() {
    this.load();
  }

  load() {
    this.api.active<Policies>('policies').subscribe({
      next: (row) => {
        this.policies.set(row.data);
        this.version.set(row.version);
        this.dirty.set(false);
        this.errors.set([]);
        this.note = '';
      },
      error: (error) => this.errors.set(errorText(error)),
    });
  }

  add(policies: Policies) {
    policies.items = [...policies.items, { key: '', title: '', body: '' }];
    this.dirty.set(true);
  }

  remove(policies: Policies, index: number) {
    policies.items = policies.items.filter((_, i) => i !== index);
    this.dirty.set(true);
  }

  publish() {
    const policies = this.policies();
    if (!policies) return;
    policies.items.forEach((item) => (item.key ||= toKey(item.title)));
    this.busy.set(true);
    this.errors.set([]);
    this.api.publish('policies', this.version(), policies, this.note).subscribe({
      next: (row) => {
        this.toast.open(`Policies v${row.version} are live`);
        this.busy.set(false);
        this.load();
      },
      error: (error) => {
        this.errors.set(errorText(error));
        this.busy.set(false);
      },
    });
  }
}
