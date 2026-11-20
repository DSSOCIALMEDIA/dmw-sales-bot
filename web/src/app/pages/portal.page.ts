import { Component, inject } from '@angular/core';
import { AuthService } from '../core/auth';

@Component({
  selector: 'app-portal-page',
  template: `
    <main class="login-page">
      <section class="card login-card">
        <div class="empty-state">
          <span class="empty-art"><span class="icon" aria-hidden="true">brush</span></span>
          <h1>Client portal</h1>
          <p class="muted">Your order progress and previews will appear here.</p>
          <button class="btn btn-secondary" type="button" (click)="auth.logout()">Sign out</button>
        </div>
      </section>
    </main>
  `,
})
export class PortalPage {
  readonly auth = inject(AuthService);
}
