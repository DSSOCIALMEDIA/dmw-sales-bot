import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Component, ElementRef, inject, OnDestroy, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { io, Socket } from 'socket.io-client';
import { errorText } from '../core/auth';
import { isRtl, scriptClass } from '../core/leads-api';

interface ChatMessage {
  id: string;
  direction: 'IN' | 'OUT';
  sender: 'BOT' | 'HUMAN' | 'CLIENT';
  text: string | null;
  attachments: { kind: string; filename?: string; src?: string }[];
}

const STORE_KEY = 'dmw_chat';
const ART_KEY = 'dmw_chat_art';

@Component({
  selector: 'app-chat-page',
  imports: [FormsModule],
  template: `
    <main class="visitor-page">
      <header class="visitor-head"><span class="brand-mark"><span class="icon" aria-hidden="true">palette</span></span>{{ brandName() }}@if (embed) { <button type="button" class="btn btn-ghost btn-icon embed-close" aria-label="Close chat" (click)="closeEmbed()"><span class="icon" aria-hidden="true">close</span></button> }</header>
      <div class="chat-scroll" #scroller>
        @for (message of messages(); track message.id) {
          <div class="bubble-row" [class.mine]="message.direction === 'IN'">
            <article class="bubble" [class.bubble-human]="message.direction === 'IN'" [class.bubble-bot]="message.sender === 'BOT'">
              @if (message.sender === 'BOT') { <span class="bubble-badge"><span class="icon" aria-hidden="true">smart_toy</span>Virtual assistant</span> }
              @if (message.sender === 'HUMAN') { <span class="bubble-badge"><span class="icon" aria-hidden="true">person</span>Team</span> }
              @for (file of message.attachments; track $index) { @if (file.src) { <img class="bubble-picture" [src]="file.src" [alt]="file.filename || 'Sample picture'" loading="lazy" /> } @else { <span class="bubble-file"><span class="icon" aria-hidden="true">image</span>{{ file.filename || 'Image' }}</span> } }
              @if (message.text) {
                <p class="bubble-text" [class]="scriptClass(message.text)" [attr.dir]="isRtl(message.text) ? 'rtl' : 'ltr'">@for (part of parts(message.text); track $index) {@if (part.link) {<a [href]="part.link" target="_blank" rel="noopener">{{ part.text }}</a>} @else {{{ part.text }}}}</p>
              }
            </article>
          </div>
        }
      </div>
      @if (waiting()) { <p class="typing" role="status">Writing a reply...</p> }
      @if (error()) { <div class="alert alert-danger chat-error" role="alert">{{ error() }}</div> }
      <form class="composer" (ngSubmit)="send()">
        @if (files().length) {
          <div class="pending-files">@for (file of files(); track file.name) { <span class="chip"><span class="icon" aria-hidden="true">image</span>{{ file.name }}</span> }</div>
        }
        <div class="composer-row">
          <label class="btn btn-secondary btn-icon attach-button" aria-label="Add images">
            <input class="sr-only" type="file" accept="image/jpeg,image/png,image/webp" multiple (change)="pick($any($event.target))" />
            <span class="icon" aria-hidden="true">add_photo_alternate</span>
          </label>
          <textarea class="input composer-input" name="text" rows="1" dir="auto" placeholder="Write a message" aria-label="Message" [(ngModel)]="text" (keydown.enter)="enter($any($event))"></textarea>
          <button class="btn btn-primary" type="submit" [disabled]="busy() || (!text.trim() && !files().length)">Send</button>
        </div>
      </form>
    </main>
  `,
})
export class ChatPage implements OnDestroy {
  /** Shows links (the quote page, the payment link) as clickable. */
  parts(text: string) {
    return text.split(/(https?:\/\/[^\s]+)/g).filter(Boolean).map((part) => ({ text: part, link: /^https?:\/\//.test(part) ? part : null }));
  }

  private readonly http = inject(HttpClient);
  private readonly query = inject(ActivatedRoute).snapshot.queryParamMap;
  private readonly source = this.query.get('source') ?? undefined;
  /** True when a shop page shows this chat in a frame (widget.js). */
  readonly embed = this.query.get('embed') === '1';
  /** Phase 12: /chat?brand=... opens the chat of that brand. Each brand keeps its own chat in this browser. */
  private readonly brand = (this.query.get('brand') ?? '').match(/^[0-9a-f-]{36}$/i)?.[0];
  private readonly storeKey = this.brand ? `${STORE_KEY}:${this.brand}` : STORE_KEY;
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  private socket?: Socket;
  private token = '';
  private waitTimer?: ReturnType<typeof setTimeout>;
  readonly isRtl = isRtl;
  readonly scriptClass = scriptClass;
  readonly messages = signal<ChatMessage[]>([]);
  readonly files = signal<File[]>([]);
  readonly busy = signal(false);
  /** Phase 12: the brand of this chat, shown in the header. */
  readonly brandName = signal('Digital Maker World');
  readonly waiting = signal(false);
  readonly error = signal('');
  text = '';

  constructor() {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(this.storeKey);
    } catch {
      saved = null;
    }
    if (saved) this.connect(saved);
    else this.start();
  }

  ngOnDestroy() {
    this.socket?.disconnect();
    clearTimeout(this.waitTimer);
  }

  private start() {
    this.http.post<{ token: string }>('/api/public/chat/start', { source: this.source, brand: this.brand }).subscribe({
      next: ({ token }) => {
        try {
          localStorage.setItem(this.storeKey, token);
        } catch {
          // The chat still works for this visit.
        }
        this.connect(token);
      },
      error: (error) => this.error.set(errorText(error)[0]),
    });
  }

  private headers() {
    return new HttpHeaders({ Authorization: `Bearer ${this.token}` });
  }

  private connect(token: string) {
    this.token = token;
    this.socket = io({ auth: { visitor_token: token }, transports: ['websocket', 'polling'] });
    this.socket.on('chat.changed', () => this.load());
    this.load();
    this.http.get<{ name: string }>('/api/public/chat/brand', { headers: this.headers() }).subscribe({ next: ({ name }) => this.brandName.set(name), error: () => undefined });
    this.shareArtwork();
  }

  private load() {
    this.http.get<ChatMessage[]>('/api/public/chat/messages', { headers: this.headers() }).subscribe({
      next: (messages) => {
        this.messages.set(messages);
        if (messages.at(-1)?.direction === 'OUT') this.waiting.set(false);
        setTimeout(() => {
          const element = this.scroller()?.nativeElement;
          if (element) element.scrollTop = element.scrollHeight;
        });
      },
      error: (error) => {
        if (error.status === 401) {
          try {
            localStorage.removeItem(this.storeKey);
          } catch {
            // Nothing to remove.
          }
          this.socket?.disconnect();
          this.start();
        } else this.error.set(errorText(error)[0]);
      },
    });
  }

  /** Asks the shop page's frame to close the chat. */
  closeEmbed() {
    window.parent.postMessage({ dmw: 'close' }, '*');
  }

  /** "Order similar" from a shop page: tells the chat which piece the client means. Sent once per piece. */
  private shareArtwork() {
    const title = this.query.get('artwork_title')?.trim();
    const url = this.query.get('artwork_url')?.trim();
    if (!title || !url) return;
    let last: string | null = null;
    try {
      last = localStorage.getItem(ART_KEY);
    } catch {
      last = null;
    }
    if (last === url) return;
    this.http.post('/api/public/chat/artwork', { title, url }, { headers: this.headers() }).subscribe({
      next: () => {
        try {
          localStorage.setItem(ART_KEY, url);
        } catch {
          // The message was sent anyway.
        }
        this.waiting.set(true);
        clearTimeout(this.waitTimer);
        this.waitTimer = setTimeout(() => this.waiting.set(false), 45_000);
        this.load();
      },
      // A 401 means the saved chat expired: load() starts a new chat and sends the piece again.
      error: (error) => {
        if (error.status !== 401) this.error.set(errorText(error)[0]);
      },
    });
  }

  pick(input: HTMLInputElement) {
    this.files.set(Array.from(input.files ?? []).slice(0, 3));
    input.value = '';
  }

  enter(event: KeyboardEvent) {
    if (event.shiftKey) return;
    event.preventDefault();
    this.send();
  }

  send() {
    if (this.busy() || (!this.text.trim() && !this.files().length)) return;
    const body = new FormData();
    body.append('text', this.text.trim());
    this.files().forEach((file) => body.append('images', file, file.name));
    this.busy.set(true);
    this.error.set('');
    this.http.post('/api/public/chat/messages', body, { headers: this.headers() }).subscribe({
      next: () => {
        this.text = '';
        this.files.set([]);
        this.busy.set(false);
        this.waiting.set(true);
        clearTimeout(this.waitTimer);
        this.waitTimer = setTimeout(() => this.waiting.set(false), 45_000);
        this.load();
      },
      error: (error) => {
        this.error.set(errorText(error)[0]);
        this.busy.set(false);
      },
    });
  }
}
