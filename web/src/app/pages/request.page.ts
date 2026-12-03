import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { errorText } from '../core/auth';
import { HubApi } from '../core/hub-api';

/** Phase 19: the public "Post your request" page of a brand: /request?brand=<brand id>. */
@Component({
  selector: 'app-request-page',
  imports: [FormsModule],
  template: `
    <main class="order-page">
      <section class="card order-card">
        <div class="login-brand">
          <span class="brand-mark" [style.background]="brand()?.color"><span class="icon" aria-hidden="true">campaign</span></span>
          {{ brand()?.name || 'Post your request' }}
        </div>
        @if (missing()) {
          <div class="empty-state"><h1>Page not found</h1><p class="muted">This request page is not available.</p></div>
        } @else if (done()) {
          <div class="empty-state">
            <span class="empty-art"><span class="icon" aria-hidden="true">check_circle</span></span>
            <h1>Thank you</h1>
            <p class="muted">{{ brand()?.name }} received your request and will reply by email{{ form.phone ? ' or WhatsApp' : '' }} soon.</p>
            <a class="btn btn-secondary" [href]="'/chat?brand=' + brandKey">Chat with us now</a>
          </div>
        } @else {
          <div>
            <h1>Tell us what you need</h1>
            <p class="muted">Describe your project. {{ brand()?.name }} will send you an idea and a price.</p>
          </div>
          <form class="order-form" (ngSubmit)="submit()">
            <label class="field"><span>Your name</span><input class="input" name="name" autocomplete="name" required maxlength="120" [(ngModel)]="form.name" /></label>
            <label class="field"><span>Email</span><input class="input" type="email" name="email" autocomplete="email" required [(ngModel)]="form.email" /></label>
            <label class="field"><span>WhatsApp or phone (optional, with country code)</span><input class="input" type="tel" name="phone" autocomplete="tel" [(ngModel)]="form.phone" /></label>
            <label class="field"><span>Country (2 letters, optional)</span><input class="input" name="country" maxlength="2" placeholder="GB" [(ngModel)]="form.country" /></label>
            <label class="field"><span>What do you need?</span><textarea class="input" name="text" rows="5" required maxlength="3000" [(ngModel)]="form.text"></textarea></label>
            <label class="field"><span>Budget (optional)</span><input class="input" name="budget" maxlength="60" placeholder="£100" [(ngModel)]="form.budget" /></label>
            <label class="field"><span>Deadline (optional)</span><input class="input" name="deadline" maxlength="60" placeholder="In 2 weeks" [(ngModel)]="form.deadline" /></label>
            <label class="field"><span>Links to examples you like (optional, one per line)</span><textarea class="input" name="links" rows="2" [(ngModel)]="form.links"></textarea></label>
            <input class="sr-only" type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" [(ngModel)]="form.website" />
            @if (error()) { <div class="alert alert-danger" role="alert">{{ error() }}</div> }
            <button class="btn btn-primary" type="submit" [disabled]="busy()">Send request</button>
            <small class="muted">We only use your details to answer this request.</small>
          </form>
        }
      </section>
    </main>
  `,
})
export class RequestPage {
  private readonly api = inject(HubApi);
  readonly brand = signal<{ id: string; name: string; color: string } | null>(null);
  readonly missing = signal(false);
  readonly done = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly brandKey: string;
  form = { name: '', email: '', phone: '', country: '', text: '', budget: '', deadline: '', links: '', website: '' };

  constructor() {
    this.brandKey = inject(ActivatedRoute).snapshot.queryParamMap.get('brand') ?? '';
    if (!this.brandKey) this.missing.set(true);
    else this.api.publicBrand(this.brandKey).subscribe({ next: (b) => this.brand.set(b), error: () => this.missing.set(true) });
  }

  submit() {
    this.busy.set(true);
    this.error.set('');
    const links = this.form.links.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 5);
    this.api
      .submitRequest(this.brandKey, { ...this.form, links, phone: this.form.phone || '', country: this.form.country.toUpperCase() })
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.done.set(true);
        },
        error: (e) => {
          this.busy.set(false);
          this.error.set(errorText(e).join(' '));
        },
      });
  }
}
