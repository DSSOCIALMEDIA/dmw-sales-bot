import { CdkDrag, CdkDragDrop, CdkDropList, CdkDropListGroup } from '@angular/cdk/drag-drop';
import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Router, RouterLink } from '@angular/router';
import { debounceTime, Subject } from 'rxjs';
import { AuthService, errorText } from '../core/auth';
import { CHANNELS, InboxLive, LeadsApi, PipelineCard, STAGES } from '../core/leads-api';

const MAIN = ['NEW', 'QUALIFYING', 'ANALYSING', 'QUOTED', 'AWAITING_PAYMENT', 'BOOKED', 'IN_PRODUCTION', 'QC', 'DELIVERED'];
const EXITS = ['HANDOVER', 'NURTURE', 'DECLINED', 'LOST'];

@Component({
  selector: 'app-pipeline-page',
  imports: [CdkDropListGroup, CdkDropList, CdkDrag, DatePipe, FormsModule, NgTemplateOutlet, RouterLink],
  template: `
    <div class="page-head"><h1>Pipeline</h1><p>Drag a lead to move it. The system refuses moves that break a rule.</p></div>
    <div cdkDropListGroup>
      <div class="pipeline">
        @for (stage of main; track stage) { <ng-container *ngTemplateOutlet="lane; context: { $implicit: stage }" /> }
      </div>
      <details class="exit-lanes" [open]="exitCount() > 0">
        <summary>Handover, Nurture, Declined and Lost ({{ exitCount() }})</summary>
        <div class="pipeline">
          @for (stage of exits; track stage) { <ng-container *ngTemplateOutlet="lane; context: { $implicit: stage }" /> }
        </div>
      </details>
    <ng-template #lane let-stage>
      <section class="lane">
        <header class="lane-head"><span>{{ stages[stage] }}</span><span class="chip chip-neutral">{{ cardsIn(stage).length }}</span></header>
        <div class="lane-list" cdkDropList [cdkDropListData]="stage" [cdkDropListDisabled]="readOnly()" [cdkDropListEnterPredicate]="canEnter(stage)" (cdkDropListDropped)="dropped($event)">
          @for (card of cardsIn(stage); track card.id) {
            <a class="deal-card" cdkDrag [cdkDragData]="card" [routerLink]="canOpen() ? ['/leads', card.id] : null">
              <span class="deal-title"><span class="icon" aria-hidden="true">{{ channels[card.channel].icon }}</span><span>{{ card.name || card.handle || 'Unknown client' }}</span></span>
              <span class="row">
                <span class="chip" [class.chip-danger]="card.temperature === 'HOT'" [class.chip-warning]="card.temperature === 'WARM'" [class.chip-neutral]="!card.temperature || card.temperature === 'COLD'">Score {{ card.score }}</span>
              </span>
              <span class="deal-meta">{{ card.brief?.art_type || 'Art type not set' }}</span>
              @if (card.brief?.deadline) { <span class="deal-meta">Due {{ card.brief?.deadline | date: 'mediumDate' }}</span> }
              @if (card.quotes[0]; as quote) { <span class="deal-meta">{{ quote.currency }} {{ quote.total }}</span> }
            </a>
          }
        </div>
      </section>
    </ng-template>
    </div>


    @if (pending(); as move) {
      <div class="dialog-scrim">
        <form class="dialog" role="dialog" aria-modal="true" aria-label="Reason" (ngSubmit)="confirm()">
          <h2>Move to {{ stages[move.stage] }}</h2>
          <label class="field"><span>Reason</span><input class="input" name="reason" required autofocus [(ngModel)]="reason" /></label>
          <div class="dialog-actions">
            <button class="btn btn-ghost" type="button" (click)="pending.set(null)">Cancel</button>
            <button class="btn btn-primary" type="submit" [disabled]="!reason.trim()">Move lead</button>
          </div>
        </form>
      </div>
    }
  `,
})
export class PipelinePage {
  private readonly api = inject(LeadsApi);
  private readonly toast = inject(MatSnackBar);
  private readonly auth = inject(AuthService);
  private readonly changes = new Subject<void>();
  readonly main = MAIN;
  readonly exits = EXITS;
  readonly stages = STAGES;
  readonly channels = CHANNELS;
  readonly cards = signal<PipelineCard[]>([]);
  readonly pending = signal<{ card: PipelineCard; stage: string } | null>(null);
  readonly exitCount = computed(() => this.cards().filter((card) => EXITS.includes(card.stage)).length);
  readonly canOpen = computed(() => this.auth.role() !== 'PM');
  readonly readOnly = signal(false);
  reason = '';

  constructor() {
    inject(Router);
    const live = inject(InboxLive);
    if (this.canOpen()) live.connect();
    live.changed.pipe(takeUntilDestroyed()).subscribe(() => this.changes.next());
    this.changes.pipe(debounceTime(200), takeUntilDestroyed()).subscribe(() => this.load());
    this.load();
  }

  load() {
    this.api.pipeline().subscribe({
      next: (cards) => this.cards.set(cards),
      error: (error) => this.toast.open(errorText(error)[0]),
    });
  }

  cardsIn(stage: string) {
    return this.cards().filter((card) => card.stage === stage);
  }

  canEnter(stage: string) {
    return () => stage !== 'HANDOVER';
  }

  dropped(event: CdkDragDrop<string>) {
    const card = event.item.data as PipelineCard;
    const stage = event.container.data;
    if (card.stage === stage) return;
    if (stage === 'LOST' || stage === 'DECLINED') {
      this.reason = '';
      this.pending.set({ card, stage });
      return;
    }
    this.move(card, stage);
  }

  confirm() {
    const move = this.pending();
    if (!move) return;
    this.pending.set(null);
    this.move(move.card, move.stage, this.reason.trim());
  }

  private move(card: PipelineCard, stage: string, reason?: string) {
    const from = card.stage;
    this.cards.update((list) => list.map((item) => (item.id === card.id ? { ...item, stage } : item)));
    this.api.move(card.id, stage, reason).subscribe({
      error: (error) => {
        this.cards.update((list) => list.map((item) => (item.id === card.id ? { ...item, stage: from } : item)));
        this.toast.open(errorText(error)[0]);
      },
    });
  }
}
