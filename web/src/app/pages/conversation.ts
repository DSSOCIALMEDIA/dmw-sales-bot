import { DatePipe } from '@angular/common';
import { Component, effect, ElementRef, inject, input, OnDestroy, output, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { errorText } from '../core/auth';
import { CHANNELS, isRtl, LeadDetail, LeadMessage, LeadsApi, scriptClass } from '../core/leads-api';

const DELIVERY: Record<string, { icon: string; label: string }> = {
  QUEUED: { icon: 'schedule', label: 'Sending' },
  SENT: { icon: 'check', label: 'Sent' },
  DELIVERED: { icon: 'done_all', label: 'Delivered' },
  READ: { icon: 'done_all', label: 'Read' },
  FAILED: { icon: 'error', label: 'Failed' },
};

@Component({
  selector: 'app-message-attachment',
  template: `
    @if (url(); as src) {
      @if (isImage()) {
        <a [href]="src" target="_blank" rel="noopener"><img class="bubble-image" [src]="src" alt="Client reference" /></a>
      } @else {
        <a class="bubble-file" [href]="src" target="_blank" rel="noopener"><span class="icon" aria-hidden="true">attach_file</span>{{ name() || 'Open file' }}</a>
      }
    } @else if (failed()) {
      <span class="bubble-file"><span class="icon" aria-hidden="true">error</span>File not available</span>
    } @else {
      <div class="skeleton bubble-loading"></div>
    }
  `,
})
export class MessageAttachment implements OnDestroy {
  private readonly api = inject(LeadsApi);
  readonly leadId = input.required<string>();
  readonly messageId = input.required<string>();
  readonly index = input.required<number>();
  readonly isImage = input(false);
  readonly name = input<string | undefined>();
  readonly url = signal<string | null>(null);
  readonly failed = signal(false);

  constructor() {
    effect(() =>
      this.api.attachment(this.leadId(), this.messageId(), this.index()).subscribe({
        next: (blob) => this.url.set(URL.createObjectURL(blob)),
        error: () => this.failed.set(true),
      }),
    );
  }

  ngOnDestroy() {
    const url = this.url();
    if (url) URL.revokeObjectURL(url);
  }
}

@Component({
  selector: 'app-conversation',
  imports: [FormsModule, DatePipe, MessageAttachment],
  template: `
    @if (lead(); as l) {
      @if (l.bot_paused) {
        <div class="chat-banner">
          <span class="icon" aria-hidden="true">person</span>
          <span>A person is handling this chat. The bot is paused.</span>
          <button class="btn btn-secondary btn-small" type="button" (click)="setPaused(false)">Hand back to bot</button>
        </div>
      }
      <div class="chat-scroll" #scroller>
        @for (message of messages(); track message.id) {
          <div class="bubble-row" [class.mine]="message.direction === 'OUT'">
            <article class="bubble" [class.bubble-bot]="message.sender === 'BOT'" [class.bubble-human]="message.sender === 'HUMAN'">
              @if (message.sender !== 'CLIENT') {
                <span class="bubble-badge"><span class="icon" aria-hidden="true">{{ message.sender === 'BOT' ? 'smart_toy' : 'person' }}</span>{{ message.sender === 'BOT' ? 'Bot' : 'Team' }}</span>
              }
              @for (file of message.attachments; track $index) {
                @if (file.src) {
                  <img class="bubble-picture" [src]="file.src" [alt]="file.filename || 'Sample picture'" loading="lazy" />
                } @else {
                  <app-message-attachment [leadId]="l.id" [messageId]="message.id" [index]="$index" [isImage]="file.kind === 'image' || file.kind === 'sticker'" [name]="file.filename" />
                }
              }
              @if (message.text) {
                <p class="bubble-text" [class]="scriptClass(message.text)" [attr.dir]="isRtl(message.text) ? 'rtl' : 'ltr'">{{ message.text }}</p>
              }
              <footer class="bubble-meta">
                <span class="icon" aria-hidden="true">{{ channels[message.channel].icon }}</span>
                <span>{{ message.sent_at | date: 'short' }}</span>
                @if (message.direction === 'OUT') {
                  <span class="icon" aria-hidden="true">{{ delivery[message.delivery_state]?.icon }}</span>
                  <span>{{ delivery[message.delivery_state]?.label }}</span>
                }
              </footer>
            </article>
          </div>
        } @empty {
          <p class="muted chat-empty">No messages yet.</p>
        }
      </div>

      @if (error()) { <div class="alert alert-danger chat-error" role="alert">{{ error() }}</div> }

      @if (!l.window.can_reply) {
        <div class="composer composer-note">
          <span class="icon" aria-hidden="true">mail</span>
          <span>{{ l.window.reason }}</span>
          @if (l.email) { <a class="btn btn-secondary btn-small" [href]="'mailto:' + l.email">Email client</a> }
        </div>
      } @else if (l.window.needs_template) {
        <form class="composer" (ngSubmit)="sendTemplate()">
          <p class="composer-reason">{{ l.window.reason }}</p>
          <div class="composer-row">
            <input class="input" name="template" placeholder="Approved template name" aria-label="Template name" required [(ngModel)]="templateName" />
            <input class="input composer-lang" name="language" aria-label="Template language" required [(ngModel)]="templateLanguage" />
            <button class="btn btn-primary" type="submit" [disabled]="busy() || !templateName.trim()">Send template</button>
          </div>
        </form>
      } @else {
        @if (l.window.route === 'hand' || l.window.route === 'comment') { <p class="composer-reason composer-hint"><span class="icon" aria-hidden="true">info</span>{{ l.window.reason }}</p> }
        <form class="composer composer-row" (ngSubmit)="send()">
          <textarea class="input composer-input" name="text" rows="1" placeholder="Write a reply" aria-label="Reply" dir="auto" [(ngModel)]="text" (keydown.enter)="enter($any($event))"></textarea>
          <button class="btn btn-secondary" type="button" [disabled]="busy()" (click)="draft()"><span class="icon" aria-hidden="true">auto_awesome</span>{{ drafting() ? 'Writing...' : 'AI draft' }}</button>
          <button class="btn btn-primary" type="submit" [disabled]="busy() || !text.trim()"><span class="icon" aria-hidden="true">{{ l.window.route === 'hand' ? 'task_alt' : 'send' }}</span>{{ l.window.route === 'hand' ? 'Save as sent' : 'Send' }}</button>
        </form>
      }
    }
  `,
})
export class Conversation {
  private readonly api = inject(LeadsApi);
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  readonly lead = input.required<LeadDetail | null>();
  readonly messages = input.required<LeadMessage[]>();
  readonly changed = output<void>();
  readonly channels = CHANNELS;
  readonly delivery = DELIVERY;
  readonly isRtl = isRtl;
  readonly scriptClass = scriptClass;
  readonly busy = signal(false);
  readonly error = signal('');
  readonly drafting = signal(false);
  text = '';
  templateName = '';
  templateLanguage = 'en_US';

  constructor() {
    effect(() => {
      this.messages();
      const element = this.scroller()?.nativeElement;
      if (element) queueMicrotask(() => setTimeout(() => (element.scrollTop = element.scrollHeight)));
    });
  }

  enter(event: KeyboardEvent) {
    if (event.shiftKey) return;
    event.preventDefault();
    this.send();
  }

  private run(request: ReturnType<LeadsApi['send']>, done: () => void) {
    this.busy.set(true);
    this.error.set('');
    request.subscribe({
      next: () => {
        done();
        this.busy.set(false);
        this.changed.emit();
      },
      error: (error) => {
        this.error.set(errorText(error)[0]);
        this.busy.set(false);
        this.changed.emit();
      },
    });
  }

  send() {
    const lead = this.lead();
    const text = this.text.trim();
    if (lead && text && !this.busy()) this.run(this.api.send(lead.id, text), () => (this.text = ''));
  }

  sendTemplate() {
    const lead = this.lead();
    if (lead) this.run(this.api.sendTemplate(lead.id, this.templateName.trim(), this.templateLanguage.trim()), () => (this.templateName = ''));
  }

  /** Only fills the box. A person still reads it and presses Send. */
  draft() {
    const lead = this.lead();
    if (!lead) return;
    this.busy.set(true);
    this.drafting.set(true);
    this.error.set('');
    this.api.draft(lead.id).subscribe({
      next: ({ text }) => {
        this.text = text;
        this.busy.set(false);
        this.drafting.set(false);
      },
      error: (error) => {
        this.error.set(errorText(error)[0]);
        this.busy.set(false);
        this.drafting.set(false);
      },
    });
  }

  setPaused(paused: boolean) {
    const lead = this.lead();
    if (lead) this.api.pause(lead.id, paused).subscribe(() => this.changed.emit());
  }
}
