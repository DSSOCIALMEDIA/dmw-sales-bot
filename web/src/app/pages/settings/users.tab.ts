import { DatePipe } from '@angular/common';
import { Component, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AuthService, errorText } from '../../core/auth';
import { Role, ROLE_LABELS, StaffUser } from '../../core/models';
import { SettingsApi } from '../../core/settings-api';

const emptyForm = () => ({ name: '', email: '', password: '', role: 'SELLER' as Role });

@Component({
  selector: 'app-users-tab',
  imports: [FormsModule, DatePipe],
  template: `
    <div class="stack">
      <section class="card">
        <div class="card-header">
          <div><h2>Users and roles</h2><p>A role change works immediately.</p></div>
          <button class="btn btn-secondary" type="button" (click)="adding.set(!adding())">
            <span class="icon" aria-hidden="true">{{ adding() ? 'close' : 'person_add' }}</span>{{ adding() ? 'Close' : 'Add user' }}
          </button>
        </div>

        @if (adding()) {
          <form class="card-body stack" (ngSubmit)="create()">
            <div class="form-grid">
              <label class="field"><span>Name</span><input class="input" name="name" required [(ngModel)]="form.name" /></label>
              <label class="field"><span>Email</span><input class="input" type="email" name="email" required [(ngModel)]="form.email" /></label>
              <label class="field"><span>Password</span><input class="input" type="password" name="password" autocomplete="new-password" required [(ngModel)]="form.password" /><small>At least 10 characters</small></label>
              <label class="field">
                <span>Role</span>
                <select class="input" name="role" [(ngModel)]="form.role">
                  @for (role of roles; track role) { <option [value]="role">{{ labels[role] }}</option> }
                </select>
              </label>
            </div>
            <div><button class="btn btn-primary" type="submit">Create user</button></div>
          </form>
        }

        @if (errors().length) {
          <div class="card-body">
            <div class="alert alert-danger" role="alert">
              <span class="icon" aria-hidden="true">error</span>
              <div>@for (text of errors(); track text) { <div>{{ text }}</div> }</div>
            </div>
          </div>
        }

        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Last sign in</th><th>Actions</th></tr></thead>
            <tbody>
              @for (user of users(); track user.id) {
                <tr>
                  <td><strong>{{ user.name }}</strong></td>
                  <td>{{ user.email }}</td>
                  <td>
                    <select class="input" [attr.aria-label]="'Role of ' + user.name" [ngModel]="user.role" [ngModelOptions]="{ standalone: true }" (ngModelChange)="update(user, { role: $event })">
                      @for (role of roles; track role) { <option [value]="role">{{ labels[role] }}</option> }
                    </select>
                  </td>
                  <td>
                    @if (user.is_active) {
                      <span class="chip chip-success"><span class="icon" aria-hidden="true">check_circle</span>Active</span>
                    } @else {
                      <span class="chip chip-neutral"><span class="icon" aria-hidden="true">block</span>Blocked</span>
                    }
                  </td>
                  <td>{{ user.last_login_at ? (user.last_login_at | date: 'medium') : 'Never' }}</td>
                  <td>
                    <div class="row">
                      @if (resetting() === user.id) {
                        <input class="input" type="password" autocomplete="new-password" placeholder="New password" aria-label="New password" [(ngModel)]="newPassword" [ngModelOptions]="{ standalone: true }" />
                        <button class="btn btn-primary btn-small" type="button" (click)="resetPassword(user)">Save</button>
                      } @else {
                        <button class="btn btn-secondary btn-small" type="button" (click)="resetting.set(user.id)">Reset password</button>
                      }
                      @if (user.id !== auth.user()?.id) {
                        <button class="btn btn-danger btn-small" type="button" (click)="update(user, { is_active: !user.is_active })">{{ user.is_active ? 'Block' : 'Unblock' }}</button>
                      }
                    </div>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      </section>
    </div>
  `,
})
export class UsersTab implements OnInit {
  private readonly api = inject(SettingsApi);
  private readonly toast = inject(MatSnackBar);
  readonly auth = inject(AuthService);
  readonly labels = ROLE_LABELS;
  readonly roles = Object.keys(ROLE_LABELS) as Role[];
  readonly users = signal<StaffUser[]>([]);
  readonly adding = signal(false);
  readonly resetting = signal<string | null>(null);
  readonly errors = signal<string[]>([]);
  form = emptyForm();
  newPassword = '';

  ngOnInit() {
    this.load();
  }

  load() {
    this.api.users().subscribe({
      next: (users) => this.users.set(users),
      error: (error) => this.errors.set(errorText(error)),
    });
  }

  create() {
    this.errors.set([]);
    this.api.createUser(this.form).subscribe({
      next: (user) => {
        this.toast.open(`${user.name} can now sign in`);
        this.form = emptyForm();
        this.adding.set(false);
        this.load();
      },
      error: (error) => this.errors.set(errorText(error)),
    });
  }

  update(user: StaffUser, change: Partial<Pick<StaffUser, 'role' | 'is_active'>>) {
    this.errors.set([]);
    this.api.updateUser(user.id, change).subscribe({
      next: () => {
        this.toast.open(`${user.name} updated`);
        this.load();
      },
      error: (error) => {
        this.errors.set(errorText(error));
        this.users.set([]);
        this.load();
      },
    });
  }

  resetPassword(user: StaffUser) {
    this.errors.set([]);
    this.api.updateUser(user.id, { password: this.newPassword }).subscribe({
      next: () => {
        this.toast.open(`Password changed for ${user.name}`);
        this.newPassword = '';
        this.resetting.set(null);
        if (user.id === this.auth.user()?.id) this.auth.logout();
      },
      error: (error) => this.errors.set(errorText(error)),
    });
  }
}
