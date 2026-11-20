import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService, errorText } from '../core/auth';
import { firstPageFor } from '../core/nav';

@Component({
  selector: 'app-login-page',
  imports: [FormsModule],
  template: `
    <main class="login-page">
      <form class="card login-card" (ngSubmit)="submit()">
        <div class="login-brand">
          <span class="brand-mark"><span class="icon" aria-hidden="true">palette</span></span>
          DMW Sales Agent
        </div>
        <div>
          <h1>Sign in</h1>
          <p class="muted">Use the account given by your admin.</p>
        </div>
        @if (error()) {
          <div class="alert alert-danger" role="alert">
            <span class="icon" aria-hidden="true">error</span>{{ error() }}
          </div>
        }
        <label class="field">
          <span>Email</span>
          <input class="input" type="email" name="email" autocomplete="username" required [(ngModel)]="email" />
        </label>
        <label class="field">
          <span>Password</span>
          <input class="input" type="password" name="password" autocomplete="current-password" required [(ngModel)]="password" />
        </label>
        <button class="btn btn-primary" type="submit" [disabled]="busy() || !email || !password">
          {{ busy() ? 'Signing in...' : 'Sign in' }}
        </button>
      </form>
    </main>
  `,
})
export class LoginPage {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  readonly busy = signal(false);
  readonly error = signal('');
  email = '';
  password = '';

  submit() {
    this.busy.set(true);
    this.error.set('');
    this.auth.login(this.email, this.password).subscribe({
      next: ({ user }) => void this.router.navigateByUrl(firstPageFor(user.role)),
      error: (error) => {
        this.error.set(errorText(error)[0]);
        this.busy.set(false);
      },
    });
  }
}
