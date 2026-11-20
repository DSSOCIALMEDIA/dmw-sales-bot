import { Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { AuthService } from '../core/auth';
import { firstPageFor, NavItem } from '../core/nav';

/** Holds the place of a screen that a later phase will build. */
@Component({
  selector: 'app-planned-page',
  template: `
    @if (item(); as page) {
      <div class="page-head"><h1>{{ page.label }}</h1></div>
      <section class="card">
        <div class="empty-state">
          <span class="empty-art"><span class="icon" aria-hidden="true">{{ page.icon }}</span></span>
          <h2>Coming in Phase {{ page.phase }}</h2>
          <p class="muted">{{ page.summary }}</p>
        </div>
      </section>
    }
  `,
})
export class PlannedPage {
  private readonly data = toSignal(inject(ActivatedRoute).data);
  readonly item = computed(() => this.data()?.['item'] as NavItem | undefined);

  constructor() {
    const role = inject(AuthService).role();
    const router = inject(Router);
    if (!this.item() && role) void router.navigateByUrl(firstPageFor(role), { replaceUrl: true });
  }
}
