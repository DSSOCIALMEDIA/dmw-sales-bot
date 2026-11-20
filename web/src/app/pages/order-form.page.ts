import { Component, inject, OnDestroy, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { errorText } from '../core/auth';
import { LeadsApi } from '../core/leads-api';

const MAX_SIDE = 2000;
const MAX_BYTES = 5 * 1024 * 1024;

/** Shrinks large photos in the browser so uploads stay quick and small. */
async function prepareImage(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && file.size <= 1024 * 1024) {
    bitmap.close();
    return file;
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('canvas');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.86));
  if (!blob) throw new Error('encode');
  return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
}

@Component({
  selector: 'app-order-form-page',
  imports: [FormsModule],
  template: `
    <main class="order-page">
      <section class="card order-card">
        <div class="login-brand">
          <span class="brand-mark"><span class="icon" aria-hidden="true">palette</span></span>
          Digital Maker World
        </div>
        @if (done()) {
          <div class="empty-state">
            <span class="empty-art"><span class="icon" aria-hidden="true">check_circle</span></span>
            <h1>Thank you</h1>
            <p class="muted">We received your request. Our team will contact you soon.</p>
          </div>
        } @else {
          <div>
            <h1>Order custom artwork</h1>
            <p class="muted">Tell us what you would like. All artwork is hand-made by real artists.</p>
          </div>
          <form class="order-form" (ngSubmit)="submit()">
            <label class="field"><span>Your name</span><input class="input" name="name" autocomplete="name" required [(ngModel)]="form.name" /></label>
            <label class="field"><span>Email</span><input class="input" type="email" name="email" autocomplete="email" required [(ngModel)]="form.email" /></label>
            <label class="field">
              <span>Country</span>
              <select class="input" name="country" [(ngModel)]="form.country">
                <option value="">Select</option>
                @for (c of countries; track c[0]) { <option [value]="c[0]">{{ c[1] }}</option> }
              </select>
            </label>
            <label class="field"><span>WhatsApp number (optional)</span><input class="input" type="tel" name="phone" autocomplete="tel" [(ngModel)]="form.phone" /></label>
            <label class="field">
              <span>Art type</span>
              <select class="input" name="art_type" required [(ngModel)]="form.art_type">
                <option value="">Select</option>
                @for (type of artTypes(); track type.key) { <option [value]="type.label">{{ type.label }}</option> }
                <option value="Other">Other</option>
              </select>
            </label>
            <label class="field"><span>Who or what is it for? (optional)</span><input class="input" name="purpose" [(ngModel)]="form.purpose" /></label>
            <label class="field"><span>Needed by (optional)</span><input class="input" type="date" name="deadline" [(ngModel)]="form.deadline" /></label>
            <div class="field order-wide">
              <span>Reference images (optional, up to {{ maxImages }})</span>
              <label class="upload-box" [class.disabled]="images().length >= maxImages">
                <input class="sr-only" type="file" accept="image/jpeg,image/png,image/webp" multiple [disabled]="images().length >= maxImages || preparing()" (change)="addImages($any($event.target))" />
                <span class="icon" aria-hidden="true">add_photo_alternate</span>
                {{ preparing() ? 'Preparing images...' : 'Choose images' }}
              </label>
              @if (images().length) {
                <div class="upload-grid">
                  @for (image of images(); track image.url; let i = $index) {
                    <div class="upload-item">
                      <img [src]="image.url" [alt]="image.file.name" />
                      <button class="upload-remove" type="button" [attr.aria-label]="'Remove ' + image.file.name" (click)="removeImage(i)"><span class="icon" aria-hidden="true">close</span></button>
                    </div>
                  }
                </div>
              }
            </div>
            <label class="field order-wide"><span>Describe your idea</span><textarea class="input" name="message" dir="auto" required [(ngModel)]="form.message"></textarea></label>
            <input class="sr-only" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" [(ngModel)]="form.website" />
            @if (errors().length) {
              <div class="alert alert-danger order-wide" role="alert"><div>@for (e of errors(); track e) { <div>{{ e }}</div> }</div></div>
            }
            <button class="btn btn-primary order-wide" type="submit" [disabled]="busy() || preparing()">{{ busy() ? 'Sending...' : 'Send request' }}</button>
          </form>
        }
      </section>
    </main>
  `,
})
export class OrderFormPage implements OnDestroy {
  private readonly api = inject(LeadsApi);
  private readonly source = inject(ActivatedRoute).snapshot.queryParamMap.get('source') ?? undefined;
  readonly countries = [
    ['PK', 'Pakistan'], ['US', 'United States'], ['GB', 'United Kingdom'], ['AE', 'United Arab Emirates'],
    ['SA', 'Saudi Arabia'], ['CA', 'Canada'], ['AU', 'Australia'], ['IN', 'India'],
  ];
  readonly artTypes = signal<{ key: string; label: string }[]>([]);
  readonly busy = signal(false);
  readonly done = signal(false);
  readonly errors = signal<string[]>([]);
  readonly preparing = signal(false);
  readonly images = signal<{ file: File; url: string }[]>([]);
  readonly maxImages = 5;
  form = { name: '', email: '', country: '', phone: '', art_type: '', purpose: '', deadline: '', message: '', website: '' };

  constructor() {
    this.api.artTypes().subscribe({
      next: (types) => this.artTypes.set(types),
      error: (error) => this.errors.set(errorText(error)),
    });
  }

  ngOnDestroy() {
    this.images().forEach((image) => URL.revokeObjectURL(image.url));
  }

  async addImages(input: HTMLInputElement) {
    const room = this.maxImages - this.images().length;
    const picked = Array.from(input.files ?? []).slice(0, room);
    input.value = '';
    this.preparing.set(true);
    this.errors.set([]);
    for (const original of picked) {
      try {
        const file = await prepareImage(original);
        if (file.size > MAX_BYTES) throw new Error('large');
        this.images.update((list) => [...list, { file, url: URL.createObjectURL(file) }]);
      } catch {
        this.errors.update((list) => [...list, `${original.name}: please use a JPG, PNG or WebP image under 5 MB.`]);
      }
    }
    this.preparing.set(false);
  }

  removeImage(index: number) {
    URL.revokeObjectURL(this.images()[index].url);
    this.images.update((list) => list.filter((_, i) => i !== index));
  }

  submit() {
    this.busy.set(true);
    this.errors.set([]);
    const body = new FormData();
    Object.entries(this.form).forEach(([key, value]) => body.append(key, value));
    if (this.source) body.append('source_tag', this.source);
    this.images().forEach((image) => body.append('images', image.file, image.file.name));
    this.api.submitForm(body).subscribe({
      next: () => this.done.set(true),
      error: (error) => {
        this.errors.set(errorText(error));
        this.busy.set(false);
      },
    });
  }
}
