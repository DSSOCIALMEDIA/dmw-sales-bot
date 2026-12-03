import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { errorText } from '../../core/auth';
import { BrandFilter } from '../../core/brand-filter';
import { CustomPlatform, PlatformInput, PlatformsApi } from '../../core/platforms-api';

interface Form {
  name: string;
  brand_id: string | null;
  mode: 'AUTO' | 'DRAFT';
  enabled: boolean;
  reply_url: string;
  reply_header: string;
}

const empty = (): Form => ({ name: '', brand_id: null, mode: 'AUTO', enabled: true, reply_url: '', reply_header: '' });

/**
 * Phase 16: add any other chat app. Make, Zapier, n8n, ManyChat or your own code posts each
 * client message to the bot, and the bot posts its reply back to the reply address.
 */
@Component({
  selector: 'app-platforms-card',
  imports: [FormsModule, DatePipe],
  template: `
    <section class="card">
      <div class="card-header">
        <div><h2>Other platforms</h2><p>Connect any chat app (Telegram, Discord bot, TikTok through ManyChat, your own app) through a webhook. Make, Zapier or n8n can connect most apps.</p></div>
        <button class="btn btn-primary btn-small" type="button" (click)="startNew()"><span class="icon" aria-hidden="true">add</span>Add a platform</button>
      </div>

      @if (editing(); as id) {
        <form class="card-body stack" (ngSubmit)="save()">
          <h3>{{ id === 'new' ? 'New platform' : 'Change ' + form.name }}</h3>
          <div class="form-grid">
            <label class="field"><span>Name</span><input class="input" name="pname" required maxlength="60" placeholder="Telegram" [(ngModel)]="form.name" /></label>
            <label class="field"><span>Brand</span>
              <select class="input" name="pbrand" [(ngModel)]="form.brand_id">
                <option [ngValue]="null">Main brand</option>
                @for (b of brands.brands(); track b.id) { <option [ngValue]="b.id">{{ b.name }}</option> }
              </select></label>
            <label class="field"><span>Who replies</span>
              <select class="input" name="pmode" [(ngModel)]="form.mode">
                <option value="AUTO">The bot replies by itself</option>
                <option value="DRAFT">The bot only drafts, a person sends</option>
              </select></label>
            <label class="field"><span>Reply address (https)</span><input class="input" name="purl" placeholder="https://hook.eu2.make.com/..." [(ngModel)]="form.reply_url" />
              <small class="muted">The bot posts each reply here. Needed for "replies by itself".</small></label>
            <label class="field"><span>Extra header (optional)</span><input class="input" type="password" name="pheader" autocomplete="off" [placeholder]="hasHeader() ? 'Saved. Type to change, or - to remove' : 'Authorization: Bearer abc123'" [(ngModel)]="form.reply_header" />
              <small class="muted">Only if the reply address asks for a key.</small></label>
          </div>
          <label class="row"><input type="checkbox" name="penabled" [(ngModel)]="form.enabled" /> Use this platform</label>
          <div class="row wrap">
            <button class="btn btn-primary" type="submit" [disabled]="busy()">Save</button>
            <button class="btn btn-ghost" type="button" (click)="editing.set(null)">Cancel</button>
          </div>
        </form>
      }

      <div class="card-body stack">
        @for (p of platforms(); track p.id) {
          <div class="platform-box stack-tight" style="border: 1px solid var(--line); border-radius: 12px; padding: 16px">
            <div class="row wrap" style="justify-content: space-between">
              <div class="row wrap">
                <strong>{{ p.name }}</strong>
                @if (p.enabled) { <span class="chip chip-success">On</span> } @else { <span class="chip chip-neutral">Off</span> }
                <span class="chip chip-neutral">{{ p.mode === 'AUTO' ? 'Bot replies' : 'Bot drafts' }}</span>
                <small class="muted">{{ p.chats ?? 0 }} chats</small>
              </div>
              <div class="row wrap">
                <button class="btn btn-ghost btn-small" type="button" (click)="edit(p)">Change</button>
                <button class="btn btn-secondary btn-small" type="button" [disabled]="busy() || !p.reply_url" (click)="test(p)">Send test reply</button>
                <button class="btn btn-ghost btn-small" type="button" (click)="toggleOpen(p.id)">{{ open() === p.id ? 'Hide setup' : 'Setup' }}</button>
              </div>
            </div>
            <small class="muted">
              Last message in: {{ p.last_in_at ? (p.last_in_at | date: 'medium') : 'none yet' }}.
              Last reply out: {{ p.last_out_at ? (p.last_out_at | date: 'medium') : 'none yet' }}.
            </small>
            @if (p.last_error) { <div class="alert alert-warning">{{ p.last_error }}</div> }

            @if (open() === p.id) {
              <div class="stack">
                <div>
                  <strong>1. Incoming address</strong>
                  <p class="muted" style="margin: 4px 0">Your tool sends each client message here (POST, JSON). Use the live address of the bot (or the ngrok address while testing), not localhost.</p>
                  <div class="row wrap"><code style="overflow-wrap: anywhere">{{ origin }}{{ p.inbound_path }}</code>
                    <button class="btn btn-ghost btn-small" type="button" (click)="copy(origin + p.inbound_path)">Copy</button></div>
                </div>
                <div>
                  <strong>2. Key</strong>
                  <p class="muted" style="margin: 4px 0">Send it in the header <code>X-DMW-Key</code> (or add <code>?key=...</code> to the address). Keep it private.</p>
                  <div class="row wrap"><code style="overflow-wrap: anywhere">{{ shown().has(p.id) ? p.inbound_secret : '••••••••••••••••' }}</code>
                    <button class="btn btn-ghost btn-small" type="button" (click)="toggleShown(p.id)">{{ shown().has(p.id) ? 'Hide' : 'Show' }}</button>
                    <button class="btn btn-ghost btn-small" type="button" (click)="copy(p.inbound_secret)">Copy</button></div>
                </div>
                <div>
                  <strong>3. What to send</strong>
                  <pre style="margin: 4px 0; white-space: pre-wrap">{{ sample }}</pre>
                  <p class="muted" style="margin: 0">Also accepted: from, sender_id, chat_id for the person; message or body for the text; image_url for a photo.</p>
                </div>
                <div>
                  <strong>4. What the bot sends back</strong>
                  <pre style="margin: 4px 0; white-space: pre-wrap">{{ replySample(p) }}</pre>
                  <p class="muted" style="margin: 0">Your tool sends "text" to "user_id" in the app. The header <code>X-DMW-Signature</code> is sha256 HMAC of the body with this signing secret:
                    <code>{{ shown().has(p.id) ? p.signing_secret : '••••••••' }}</code></p>
                </div>
                <div class="row wrap">
                  <button class="btn btn-ghost btn-small" type="button" [disabled]="busy()" (click)="newKeys(p)">Make new keys</button>
                  <button class="btn btn-ghost btn-small" type="button" [disabled]="busy()" (click)="askRemove(p)">Remove platform</button>
                  @if (removing() === p.id) {
                    <span class="row wrap"><small>Remove {{ p.name }}? Its chats stay in the inbox.</small>
                      <button class="btn btn-danger btn-small" type="button" (click)="remove(p)">Yes, remove</button>
                      <button class="btn btn-ghost btn-small" type="button" (click)="removing.set(null)">No</button></span>
                  }
                </div>
              </div>
            }
          </div>
        } @empty {
          <p class="muted">No other platforms yet. Press Add a platform.</p>
        }
      </div>
    </section>
  `,
})
export class PlatformsCard {
  private readonly api = inject(PlatformsApi);
  private readonly toast = inject(MatSnackBar);
  readonly brands = inject(BrandFilter);
  readonly platforms = signal<CustomPlatform[]>([]);
  readonly editing = signal<string | null>(null);
  readonly open = signal<string | null>(null);
  readonly shown = signal(new Set<string>());
  readonly removing = signal<string | null>(null);
  readonly busy = signal(false);
  readonly hasHeader = signal(false);
  readonly origin = typeof location !== 'undefined' ? location.origin : '';
  readonly sample = JSON.stringify({ user_id: '12345', name: 'Sara', text: 'Hi, I want a portrait of my dog', message_id: 'abc-1' }, null, 2);
  form: Form = empty();

  constructor() {
    this.brands.ensure();
    this.load();
  }

  private load() {
    this.api.list().subscribe({ next: (rows) => this.platforms.set(rows), error: (error: unknown) => this.fail(error) });
  }

  private fail(error: unknown) {
    this.busy.set(false);
    this.toast.open(errorText(error)[0], 'OK', { duration: 6000 });
  }

  replySample(p: CustomPlatform) {
    return JSON.stringify({ platform: p.slug, user_id: '12345', type: 'text', text: 'Hi Sara! Happy to help. Could you send a photo of your dog?', image_url: null, lead_id: '...', from: 'bot', sent_at: '2026-12-03T10:00:00.000Z' }, null, 2);
  }

  startNew() {
    this.form = empty();
    this.hasHeader.set(false);
    this.editing.set('new');
  }

  edit(p: CustomPlatform) {
    this.form = { name: p.name, brand_id: p.brand_id, mode: p.mode, enabled: p.enabled, reply_url: p.reply_url ?? '', reply_header: '' };
    this.hasHeader.set(p.has_reply_header);
    this.editing.set(p.id);
  }

  save() {
    const id = this.editing();
    if (!id) return;
    if (this.form.mode === 'AUTO' && !this.form.reply_url.trim()) {
      this.toast.open('Add the reply address, or choose "The bot only drafts".', 'OK', { duration: 5000 });
      return;
    }
    const body: PlatformInput = {
      name: this.form.name.trim(),
      brand_id: this.form.brand_id,
      mode: this.form.mode,
      enabled: this.form.enabled,
      reply_url: this.form.reply_url.trim() || null,
      ...(this.form.reply_header ? { reply_header: this.form.reply_header } : {}),
    };
    this.busy.set(true);
    (id === 'new' ? this.api.create(body) : this.api.update(id, body)).subscribe({
      next: (row) => {
        this.busy.set(false);
        this.editing.set(null);
        this.open.set(row.id);
        this.load();
        this.toast.open('Saved. Copy the incoming address and key into your tool.', 'OK', { duration: 5000 });
      },
      error: (error: unknown) => this.fail(error),
    });
  }

  test(p: CustomPlatform) {
    this.busy.set(true);
    this.api.test(p.id).subscribe({
      next: () => {
        this.busy.set(false);
        this.load();
        this.toast.open('Test reply sent. Check that your tool received it.', 'OK', { duration: 5000 });
      },
      error: (error: unknown) => {
        this.fail(error);
        this.load();
      },
    });
  }

  newKeys(p: CustomPlatform) {
    this.busy.set(true);
    this.api.newKeys(p.id).subscribe({
      next: () => {
        this.busy.set(false);
        this.load();
        this.toast.open('New keys made. Put the new key into your tool, the old one stops working.', 'OK', { duration: 6000 });
      },
      error: (error: unknown) => this.fail(error),
    });
  }

  askRemove(p: CustomPlatform) {
    this.removing.set(p.id);
  }

  remove(p: CustomPlatform) {
    this.api.remove(p.id).subscribe({
      next: () => {
        this.removing.set(null);
        this.load();
      },
      error: (error: unknown) => this.fail(error),
    });
  }

  toggleOpen(id: string) {
    this.open.set(this.open() === id ? null : id);
  }

  toggleShown(id: string) {
    const next = new Set(this.shown());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.shown.set(next);
  }

  copy(text: string) {
    navigator.clipboard.writeText(text).then(
      () => this.toast.open('Copied.', undefined, { duration: 1500 }),
      () => this.toast.open('Copy did not work. Select the text and copy it.', 'OK', { duration: 4000 }),
    );
  }
}
