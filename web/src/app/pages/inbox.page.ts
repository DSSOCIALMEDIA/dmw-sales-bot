import { DatePipe } from '@angular/common';
import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { debounceTime, map, Subject } from 'rxjs';
import { errorText } from '../core/auth';
import { CHANNELS, InboxLive, LeadDetail, LeadFilters, LeadMessage, LeadRow, LeadsApi, STAGES } from '../core/leads-api';
import { BrandFilter } from '../core/brand-filter';
import { BrandSelect } from '../layout/brand-select';
import { Conversation } from './conversation';
import { LeadPanel } from './lead-panel';

@Component({
  selector: 'app-inbox-page',
  imports: [FormsModule, DatePipe, RouterLink, Conversation, LeadPanel, BrandSelect],
  template: `
    <div class="inbox" [class.has-lead]="leadId()" [class.show-details]="showDetails()">
      <aside class="inbox-list" aria-label="Conversations">
        <div class="inbox-tools">
          <div class="row-between"><h1>Inbox</h1><button class="btn btn-secondary btn-small" type="button" (click)="openOutside()"><span class="icon" aria-hidden="true">add_comment</span>Add chat</button></div>
          <input class="input" placeholder="Search" aria-label="Search conversations" [ngModel]="filters.q" (ngModelChange)="filters.q = $event; reload()" />
          <app-brand-select (changed)="filters.brand_id = $event; reload()" />
          <div class="inbox-filters">
            <select class="input" aria-label="Channel" [(ngModel)]="filters.channel" (ngModelChange)="reload()">
              <option value="">All channels</option>
              @for (item of channelList; track item[0]) { <option [value]="item[0]">{{ item[1].label }}</option> }
            </select>
            <select class="input" aria-label="Stage" [(ngModel)]="filters.stage" (ngModelChange)="reload()">
              <option value="">All stages</option>
              @for (item of stageList; track item[0]) { <option [value]="item[0]">{{ item[1] }}</option> }
            </select>
            <select class="input" aria-label="Temperature" [(ngModel)]="filters.temperature" (ngModelChange)="reload()">
              <option value="">Any temperature</option>
              <option value="HOT">Hot</option><option value="WARM">Warm</option><option value="NURTURE">Nurture</option><option value="COLD">Cold</option>
            </select>
            <select class="input" aria-label="Assigned" [(ngModel)]="filters.assigned" (ngModelChange)="reload()">
              <option value="">Anyone</option><option value="me">Assigned to me</option><option value="none">Not assigned</option>
            </select>
          </div>
          <div class="row">
            <button class="chip chip-button" type="button" [class.on]="filters.unread" [attr.aria-pressed]="!!filters.unread" (click)="toggle('unread')">Unread</button>
            <button class="chip chip-button" type="button" [class.on]="filters.handover" [attr.aria-pressed]="!!filters.handover" (click)="toggle('handover')">Handover</button>
          </div>
        </div>
        <div class="inbox-rows">
          @for (lead of leads(); track lead.id) {
            <a class="inbox-row" [routerLink]="['/inbox', lead.id]" [class.selected]="lead.id === leadId()">
              <span class="icon inbox-channel" [attr.title]="channels[lead.channel].label" aria-hidden="true">{{ channels[lead.channel].icon }}</span>
              <span class="inbox-row-main">
                <span class="row-between inbox-row-top">
                  <strong>{{ lead.name || lead.handle || 'Unknown client' }}</strong>
                  <small>{{ lead.last_message_at | date: 'shortTime' }}</small>
                </span>
                <span class="inbox-preview" dir="auto">{{ lead.last_message_preview || 'No messages' }}</span>
                <span class="row">
                  @if (showBrands() && lead.brand; as b) { <span class="chip brand-chip"><span class="brand-dot" aria-hidden="true" [style.background]="b.color"></span>{{ b.name }}</span> }
                  <span class="chip">{{ stages[lead.stage] }}</span>
                  @if (lead.score) { <span class="chip chip-neutral">{{ lead.score }}</span> }
                  @if (lead.unread) { <span class="chip chip-danger"><span class="icon" aria-hidden="true">mark_chat_unread</span>Unread</span> }
                </span>
              </span>
            </a>
          } @empty {
            @if (loaded()) {
              <div class="empty-state">
                <span class="empty-art"><span class="icon" aria-hidden="true">inbox</span></span>
                <p class="muted">No conversations here yet.</p>
                <a class="btn btn-secondary" routerLink="/order" target="_blank">Open order form</a>
              </div>
            } @else {
              <div class="inbox-skeletons"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div>
            }
          }
        </div>
      </aside>

      <section class="inbox-chat" aria-label="Conversation">
        @if (lead(); as l) {
          <header class="chat-head">
            <a class="btn btn-ghost btn-icon chat-back" routerLink="/inbox" aria-label="Back to list"><span class="icon" aria-hidden="true">arrow_back</span></a>
            <div class="chat-title">
              <h2>{{ l.name || l.handle || 'Unknown client' }}</h2>
              <small class="muted">{{ channels[l.channel].label }}{{ l.account ? ' via ' + (l.account.username ? '@' + l.account.username : l.account.label) : '' }}{{ l.brand && showBrands() ? ' · ' + l.brand.name : '' }} {{ l.phone ? '+' + l.phone : l.email }}</small>
            </div>
            <button class="btn btn-ghost chat-info" type="button" (click)="showDetails.set(!showDetails())">
              <span class="icon" aria-hidden="true">info</span>Details
            </button>
          </header>
          <app-conversation [lead]="l" [messages]="messages()" (changed)="refreshLead()" />
        } @else {
          <div class="empty-state">
            <span class="empty-art"><span class="icon" aria-hidden="true">forum</span></span>
            <h2>Choose a conversation</h2>
            <p class="muted">New messages appear here without refreshing.</p>
          </div>
        }
        @if (error()) { <div class="alert alert-danger chat-error" role="alert">{{ error() }}</div> }
      </section>

      <aside class="inbox-details" aria-label="Lead details">
        @if (lead()) {
          <button class="btn btn-ghost details-close" type="button" (click)="showDetails.set(false)"><span class="icon" aria-hidden="true">close</span>Close</button>
          <app-lead-panel [lead]="lead()" (saved)="lead.set($event); reload()" />
        }
      </aside>
    </div>
    @if (outside(); as o) {
      <div class="dialog-scrim">
        <form class="dialog stack" role="dialog" aria-modal="true" aria-labelledby="outside-title" (ngSubmit)="saveOutside()">
          <h2 id="outside-title">Add a chat from another app</h2>
          <p class="muted">For TikTok, Behance, Fiverr, Reddit or LinkedIn. Paste what the client wrote. The bot writes a draft, you send it in that app and save it here.</p>
          <label class="field"><span>Where did the client write?</span>
            <select class="input" name="source" [(ngModel)]="o.source">
              @for (s of sources; track s.value) { <option [value]="s.value">{{ s.label }}</option> }
            </select></label>
          <label class="field"><span>Client user name</span><input class="input" name="handle" required maxlength="100" [(ngModel)]="o.handle" placeholder="@username" /></label>
          <label class="field"><span>Client name (optional)</span><input class="input" name="name" maxlength="120" [(ngModel)]="o.name" /></label>
          <label class="field"><span>What the client wrote</span><textarea class="input" name="text" rows="4" required maxlength="4000" dir="auto" [(ngModel)]="o.text"></textarea></label>
          @if (outsideError()) { <div class="alert alert-danger" role="alert">{{ outsideError() }}</div> }
          <div class="row">
            <button class="btn btn-primary" type="submit" [disabled]="busy() || !o.handle.trim() || !o.text.trim()">Add to inbox</button>
            <button class="btn btn-ghost" type="button" (click)="outside.set(null)">Cancel</button>
          </div>
        </form>
      </div>
    }
  `,
})
export class InboxPage {
  private readonly api = inject(LeadsApi);
  private readonly live = inject(InboxLive);
  private readonly destroyRef = inject(DestroyRef);
  private readonly refreshList = new Subject<void>();
  private readonly route = inject(ActivatedRoute);
  readonly leadId = toSignal(this.route.paramMap.pipe(map((params) => params.get('id'))), { initialValue: null });
  readonly channels = CHANNELS;
  readonly stages = STAGES;
  readonly channelList = Object.entries(CHANNELS);
  readonly stageList = Object.entries(STAGES);
  readonly leads = signal<LeadRow[]>([]);
  readonly loaded = signal(false);
  readonly lead = signal<LeadDetail | null>(null);
  readonly messages = signal<LeadMessage[]>([]);
  readonly showDetails = signal(false);
  readonly error = signal('');
  readonly busy = signal(false);
  readonly outside = signal<{ source: string; handle: string; name: string; text: string } | null>(null);
  readonly outsideError = signal('');
  readonly sources = [
    { value: 'tiktok', label: 'TikTok (needs TikTok turned on in Settings)' },
    { value: 'behance', label: 'Behance' },
    { value: 'fiverr', label: 'Fiverr' },
    { value: 'reddit', label: 'Reddit' },
    { value: 'linkedin', label: 'LinkedIn' },
    { value: 'other', label: 'Other' },
  ];
  private readonly router = inject(Router);
  private readonly brandFilter = inject(BrandFilter);
  /** Phase 11: brand chips only when there is more than one brand. */
  readonly showBrands = computed(() => this.brandFilter.brands().length > 1);
  filters: Required<Pick<LeadFilters, 'channel' | 'stage' | 'temperature' | 'assigned' | 'q' | 'brand_id'>> & Pick<LeadFilters, 'unread' | 'handover'> = {
    channel: '', stage: '', temperature: '', assigned: '', q: '', brand_id: this.brandFilter.selected(),
  };

  constructor() {
    inject(Router);
    this.live.connect();
    this.refreshList.pipe(debounceTime(200), takeUntilDestroyed()).subscribe(() => this.loadList());
    this.live.changed.pipe(takeUntilDestroyed()).subscribe((id) => {
      this.reload();
      if (id === this.leadId()) this.refreshLead();
    });
    this.route.paramMap.pipe(takeUntilDestroyed()).subscribe((params) => this.open(params.get('id')));
    this.loadList();
  }

  reload() {
    this.refreshList.next();
  }

  toggle(key: 'unread' | 'handover') {
    this.filters[key] = this.filters[key] ? undefined : 'true';
    this.loadList();
  }

  private loadList() {
    this.api.list(this.filters).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (leads) => {
        this.leads.set(leads);
        this.loaded.set(true);
      },
      error: (error) => {
        this.error.set(errorText(error)[0]);
        this.loaded.set(true);
      },
    });
  }

  openOutside() {
    this.outsideError.set('');
    this.outside.set({ source: 'tiktok', handle: '', name: '', text: '' });
  }

  saveOutside() {
    const o = this.outside();
    if (!o) return;
    this.busy.set(true);
    this.outsideError.set('');
    this.api
      .outsideChat({ channel: o.source === 'tiktok' ? 'TIKTOK' : 'MANUAL', source: o.source, handle: o.handle, name: o.name || undefined, text: o.text })
      .subscribe({
        next: ({ id }) => {
          this.busy.set(false);
          this.outside.set(null);
          this.reload();
          void this.router.navigate(['/inbox', id]);
        },
        error: (error) => {
          this.busy.set(false);
          this.outsideError.set(errorText(error)[0]);
        },
      });
  }

  private open(id: string | null) {
    this.lead.set(null);
    this.messages.set([]);
    this.showDetails.set(false);
    this.error.set('');
    if (id) this.refreshLead(true);
  }

  refreshLead(markRead = true) {
    const id = this.leadId() ?? this.route.snapshot.paramMap.get('id');
    if (!id) return;
    this.api.get(id).subscribe({
      next: (lead) => {
        if (id !== this.currentId()) return;
        this.lead.set(lead);
        if (markRead && lead.unread) this.api.read(id).subscribe();
      },
      error: (error) => this.error.set(errorText(error)[0]),
    });
    this.api.messages(id).subscribe((messages) => {
      if (id === this.currentId()) this.messages.set(messages);
    });
  }

  private readonly currentId = computed(() => this.leadId());
}
