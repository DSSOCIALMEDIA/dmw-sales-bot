import { DatePipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, computed, inject, OnDestroy, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { RouterLink } from '@angular/router';
import { AuthService, errorText } from '../core/auth';
import { CHANNELS, STAGES } from '../core/leads-api';

interface ReplyRow {
  id: string;
  sent_at: string;
  text: string | null;
  client_text: string;
  lead: { id: string; name: string | null; channel: string; stage: string };
  review: { rating: 'GOOD' | 'BAD'; rewrite: string | null } | null;
}
interface LostLead {
  id: string;
  name: string | null;
  channel: string;
  stage: string;
  lost_reason: string | null;
  updated_at: string;
  brief: { art_type: string | null } | null;
  messages: { direction: string; sender: string; text: string | null }[];
}
interface PromptRow {
  version: number;
  status: string;
  live: boolean;
  created_at: string;
  published_at: string | null;
  tests_passed_at: string | null;
  last_run: { id: string; status: string; passed: number; total: number } | null;
}
interface TestRun {
  id: string;
  prompt_version: number;
  status: string;
  passed: number;
  total: number;
  error: string | null;
  results_json: { key: string; title: string; passed: boolean; problem: string | null; replies: string[]; stage: string }[];
}

/** PDF screen 11: review bot replies, look at lost chats, and test a prompt before it goes live. */
@Component({
  selector: 'app-training-page',
  imports: [DatePipe, FormsModule, RouterLink],
  template: `
    <div class="page-head">
      <div><h1>Bot Training</h1><p class="muted">Mark replies Good or Bad. A better reply you write is saved as an example the bot learns from. A prompt goes live only after all 20 test conversations pass.</p></div>
    </div>
    <nav class="tabs" aria-label="Sections">
      <button type="button" class="tab" [class.active]="tab() === 'replies'" (click)="tab.set('replies')">Reply review</button>
      <button type="button" class="tab" [class.active]="tab() === 'lost'" (click)="openLost()">Lost chats</button>
      <button type="button" class="tab" [class.active]="tab() === 'prompt'" (click)="openPrompts()">Prompt and tests</button>
    </nav>

    @if (tab() === 'replies') {
      <div class="row">
        <select class="input" aria-label="Show" [(ngModel)]="filter" (ngModelChange)="loadReplies()">
          <option value="unrated">Not reviewed yet</option><option value="bad">Marked bad</option><option value="all">All</option>
        </select>
        <select class="input" aria-label="Period" [(ngModel)]="days" (ngModelChange)="loadReplies()">
          <option [ngValue]="7">Last 7 days</option><option [ngValue]="30">Last 30 days</option>
        </select>
      </div>
      <div class="stack">
        @for (r of replies(); track r.id) {
          <article class="card">
            <div class="card-body stack">
              <div class="row-between">
                <a [routerLink]="['/inbox', r.lead.id]"><strong>{{ r.lead.name || 'Client' }}</strong></a>
                <span class="muted">{{ channels[r.lead.channel]?.label }}, {{ r.sent_at | date: 'short' }}</span>
              </div>
              <div class="review-pair">
                <p class="bubble-in" dir="auto"><span class="muted">Client</span><br />{{ r.client_text || '(no text)' }}</p>
                <p class="bubble-out" dir="auto"><span class="muted">Bot</span><br />{{ r.text }}</p>
              </div>
              @if (r.review; as rv) { <span class="chip" [class.chip-success]="rv.rating === 'GOOD'" [class.chip-danger]="rv.rating === 'BAD'">{{ rv.rating === 'GOOD' ? 'Good' : 'Bad' }}</span> }
              @if (editing() === r.id) {
                <label class="field"><span>A better reply (saved as an example)</span><textarea class="input" rows="3" maxlength="2000" dir="auto" [(ngModel)]="rewrite" name="rewrite"></textarea></label>
                <div class="row">
                  <button class="btn btn-primary" type="button" [disabled]="busy() || !rewrite.trim()" (click)="rate(r, 'BAD', rewrite)">Save bad + example</button>
                  <button class="btn btn-secondary" type="button" [disabled]="busy()" (click)="rate(r, 'BAD')">Just mark bad</button>
                  <button class="btn btn-ghost" type="button" (click)="editing.set(null)">Cancel</button>
                </div>
              } @else {
                <div class="row">
                  <button class="btn btn-secondary" type="button" [disabled]="busy()" (click)="rate(r, 'GOOD')"><span class="icon" aria-hidden="true">thumb_up</span>Good</button>
                  <button class="btn btn-secondary" type="button" [disabled]="busy()" (click)="startBad(r)"><span class="icon" aria-hidden="true">thumb_down</span>Bad</button>
                </div>
              }
            </div>
          </article>
        } @empty {
          <p class="muted">{{ loading() ? 'Loading...' : 'Nothing to review here.' }}</p>
        }
      </div>
    }

    @if (tab() === 'lost') {
      <div class="stack">
        @for (l of lost(); track l.id) {
          <article class="card">
            <div class="card-body stack">
              <div class="row-between">
                <a [routerLink]="['/inbox', l.id]"><strong>{{ l.name || 'Client' }}</strong></a>
                <span class="muted">{{ stages[l.stage] }}, {{ l.updated_at | date: 'mediumDate' }}{{ l.brief?.art_type ? ', ' + l.brief?.art_type : '' }}</span>
              </div>
              <div class="lost-chat">
                @for (m of l.messages; track $index) { <p [class.bubble-in]="m.direction === 'IN'" [class.bubble-out]="m.direction === 'OUT'" dir="auto">{{ m.text || '[file]' }}</p> }
              </div>
              <p class="muted">Reason now: {{ l.lost_reason || 'None' }}</p>
              <div class="row">
                <select class="input" [attr.aria-label]="'Reason for ' + (l.name || 'client')" [(ngModel)]="lostReason[l.id]">
                  <option [ngValue]="undefined">Choose the real reason</option>
                  @for (reason of reasons(); track reason) { <option [value]="reason">{{ reason }}</option> }
                </select>
                <input class="input grow" maxlength="200" placeholder="Note (optional)" [attr.aria-label]="'Note for ' + (l.name || 'client')" [(ngModel)]="lostNote[l.id]" />
                <button class="btn btn-secondary" type="button" [disabled]="busy() || !lostReason[l.id]" (click)="saveLost(l)">Save</button>
              </div>
            </div>
          </article>
        } @empty {
          <p class="muted">{{ loading() ? 'Loading...' : 'No lost chats in the last 30 days.' }}</p>
        }
      </div>
    }

    @if (tab() === 'prompt') {
      <div class="order-grid">
        <section class="card">
          <div class="card-header">
            <div>
              <h2>Prompt version {{ selected()?.version }}{{ selected()?.live ? ' (live)' : '' }}</h2>
              <p>Keep the words in double curly brackets: the system fills them in. A live version cannot be changed, make a new draft.</p>
            </div>
          </div>
          <div class="card-body stack">
            <textarea class="input prompt-editor" rows="22" name="body" spellcheck="false" [readonly]="!editable()" [ngModel]="body()" (ngModelChange)="body.set($event)" aria-label="Prompt text"></textarea>
            @if (errors().length) { <div class="alert alert-danger" role="alert"><div>@for (e of errors(); track e) { <div>{{ e }}</div> }</div></div> }
            @if (isAdmin()) {
              <div class="row">
                @if (editable()) {
                  <button class="btn btn-secondary" type="button" [disabled]="busy() || running()" (click)="saveDraft()">Save draft</button>
                  <button class="btn btn-secondary" type="button" [disabled]="busy() || running()" (click)="runTests()"><span class="icon" aria-hidden="true">play_arrow</span>{{ running() ? 'Testing...' : 'Run 20 tests' }}</button>
                  <button class="btn btn-primary" type="button" [disabled]="busy() || running() || !selected()?.tests_passed_at" [attr.title]="selected()?.tests_passed_at ? null : 'All 20 tests must pass first'" (click)="publish()"><span class="icon" aria-hidden="true">rocket_launch</span>Publish</button>
                } @else {
                  <button class="btn btn-secondary" type="button" [disabled]="busy()" (click)="newDraft()">Make a new draft from this</button>
                }
              </div>
              @if (editable() && !selected()?.tests_passed_at) { <p class="muted">Publish unlocks after all 20 tests pass on this exact text.</p> }
            }
          </div>
        </section>
        <aside class="stack">
          <section class="card">
            <div class="card-header"><h2>Versions</h2></div>
            <div class="card-body stack">
              @for (p of prompts(); track p.version) {
                <button type="button" class="version-row" [class.active]="p.version === selected()?.version" (click)="select(p)">
                  <strong>v{{ p.version }}</strong>
                  <span class="chip" [class.chip-success]="p.live" [class.chip-neutral]="!p.live">{{ p.live ? 'Live' : p.status === 'PUBLISHED' ? 'Old' : 'Draft' }}</span>
                  @if (p.last_run) { <span class="muted">{{ p.last_run.passed }}/{{ p.last_run.total }} passed</span> }
                </button>
              }
            </div>
          </section>
          @if (run(); as t) {
            <section class="card">
              <div class="card-header"><div><h2>Test run: {{ t.passed }} of {{ t.total }} passed</h2><p>{{ t.status === 'RUNNING' ? 'Running, ' + t.results_json.length + ' of ' + t.total + ' done...' : t.status === 'FAILED' ? (t.error || 'The run stopped.') : 'Finished.' }}</p></div></div>
              <ul class="check-list card-body">
                @for (c of t.results_json; track c.key) {
                  <li [class.check-ok]="c.passed" [class.check-bad]="!c.passed">
                    <span class="icon" aria-hidden="true">{{ c.passed ? 'check_circle' : 'cancel' }}</span><strong>{{ c.title }}</strong>
                    <span>{{ c.passed ? '' : c.problem }}@if (!c.passed && c.replies.length) { <br /><em dir="auto">{{ c.replies.at(-1) }}</em> }</span>
                  </li>
                }
              </ul>
            </section>
          }
        </aside>
      </div>
    }
  `,
})
export class TrainingPage implements OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly toast = inject(MatSnackBar);
  private readonly auth = inject(AuthService);
  readonly channels = CHANNELS as Record<string, { label: string }>;
  readonly stages = STAGES as Record<string, string>;
  readonly tab = signal<'replies' | 'lost' | 'prompt'>('replies');
  readonly replies = signal<ReplyRow[]>([]);
  readonly lost = signal<LostLead[]>([]);
  readonly reasons = signal<string[]>([]);
  readonly prompts = signal<PromptRow[]>([]);
  readonly selected = signal<PromptRow | null>(null);
  readonly run = signal<TestRun | null>(null);
  readonly loading = signal(false);
  readonly busy = signal(false);
  readonly editing = signal<string | null>(null);
  readonly errors = signal<string[]>([]);
  readonly isAdmin = computed(() => this.auth.role() === 'SUPER_ADMIN');
  readonly editable = computed(() => this.isAdmin() && this.selected()?.status === 'DRAFT' && !this.selected()?.published_at);
  readonly running = computed(() => this.run()?.status === 'RUNNING');
  filter: 'unrated' | 'bad' | 'all' = 'unrated';
  days = 7;
  rewrite = '';
  readonly body = signal('');
  lostReason: Record<string, string | undefined> = {};
  lostNote: Record<string, string> = {};
  private poll?: ReturnType<typeof setInterval>;

  constructor() {
    this.loadReplies();
  }

  ngOnDestroy() {
    clearInterval(this.poll);
  }

  private fail(error: unknown) {
    this.busy.set(false);
    this.loading.set(false);
    this.errors.set(errorText(error));
    this.toast.open(errorText(error)[0]);
  }

  loadReplies() {
    this.loading.set(true);
    this.http.get<ReplyRow[]>('/api/training/replies', { params: { days: this.days, filter: this.filter } }).subscribe({
      next: (rows) => {
        this.replies.set(rows);
        this.loading.set(false);
      },
      error: (e) => this.fail(e),
    });
  }

  startBad(r: ReplyRow) {
    this.rewrite = r.review?.rewrite ?? '';
    this.editing.set(r.id);
  }

  rate(r: ReplyRow, rating: 'GOOD' | 'BAD', rewrite?: string) {
    this.busy.set(true);
    this.http.post(`/api/training/replies/${r.id}`, { rating, rewrite: rewrite?.trim() || undefined }).subscribe({
      next: () => {
        this.busy.set(false);
        this.editing.set(null);
        this.toast.open(rewrite ? 'Saved. The bot will use your reply as an example.' : 'Saved');
        if (this.filter === 'unrated') this.replies.update((rows) => rows.filter((row) => row.id !== r.id));
        else this.loadReplies();
      },
      error: (e) => this.fail(e),
    });
  }

  openLost() {
    this.tab.set('lost');
    this.loading.set(true);
    this.http.get<{ reasons: string[]; leads: LostLead[] }>('/api/training/lost').subscribe({
      next: (result) => {
        this.reasons.set(result.reasons);
        this.lost.set(result.leads);
        this.loading.set(false);
      },
      error: (e) => this.fail(e),
    });
  }

  saveLost(l: LostLead) {
    this.busy.set(true);
    this.http.post<{ lost_reason: string }>(`/api/training/lost/${l.id}`, { reason: this.lostReason[l.id], note: this.lostNote[l.id] || undefined }).subscribe({
      next: (r) => {
        this.busy.set(false);
        this.lost.update((rows) => rows.map((row) => (row.id === l.id ? { ...row, lost_reason: r.lost_reason } : row)));
        this.toast.open('Reason saved');
      },
      error: (e) => this.fail(e),
    });
  }

  openPrompts(keep?: number) {
    this.tab.set('prompt');
    this.http.get<PromptRow[]>('/api/training/prompts').subscribe({
      next: (rows) => {
        this.prompts.set(rows);
        // Open the asked version, else a draft newer than the live one, else the live one.
        const live = rows.find((p) => p.live);
        const pick =
          rows.find((p) => p.version === (keep ?? this.selected()?.version)) ??
          rows.find((p) => p.status === 'DRAFT' && !p.published_at && p.version > (live?.version ?? 0)) ??
          live ??
          rows[0];
        if (pick) this.select(pick, keep !== undefined);
      },
      error: (e) => this.fail(e),
    });
  }

  select(p: PromptRow, keepText = false) {
    this.errors.set([]);
    const same = this.selected()?.version === p.version;
    this.selected.set(p);
    if (!(keepText && same)) this.http.get<{ body: string }>(`/api/training/prompts/${p.version}`).subscribe((row) => this.body.set(row.body));
    if (p.last_run && (!same || !this.run())) this.watch(p.last_run.id);
    else if (!p.last_run) this.run.set(null);
  }

  newDraft() {
    this.busy.set(true);
    this.http.post<{ version: number }>('/api/training/prompts', { body: this.body() }).subscribe({
      next: (row) => {
        this.busy.set(false);
        this.run.set(null);
        this.openPrompts(row.version);
      },
      error: (e) => this.fail(e),
    });
  }

  saveDraft(after?: () => void) {
    const version = this.selected()?.version;
    if (!version) return;
    this.busy.set(true);
    this.errors.set([]);
    this.http.put(`/api/training/prompts/${version}`, { body: this.body() }).subscribe({
      next: () => {
        this.busy.set(false);
        if (after) after();
        else {
          this.toast.open('Draft saved. Run the tests again before publishing.');
          this.openPrompts(version);
        }
      },
      error: (e) => this.fail(e),
    });
  }

  runTests() {
    const version = this.selected()?.version;
    if (!version) return;
    this.saveDraft(() =>
      this.http.post<TestRun>(`/api/training/prompts/${version}/test`, {}).subscribe({
        next: (run) => {
          this.run.set(run);
          this.watch(run.id);
        },
        error: (e) => this.fail(e),
      }),
    );
  }

  private watch(id: string) {
    clearInterval(this.poll);
    const load = () =>
      this.http.get<TestRun>(`/api/training/runs/${id}`).subscribe((run) => {
        this.run.set(run);
        if (run.status !== 'RUNNING') {
          clearInterval(this.poll);
          this.http.get<PromptRow[]>('/api/training/prompts').subscribe((rows) => {
            this.prompts.set(rows);
            const current = rows.find((p) => p.version === this.selected()?.version);
            if (current) this.selected.set(current);
          });
        }
      });
    load();
    this.poll = setInterval(load, 2500);
  }

  publish() {
    const version = this.selected()?.version;
    if (!version) return;
    this.busy.set(true);
    this.http.post(`/api/training/prompts/${version}/publish`, {}).subscribe({
      next: () => {
        this.busy.set(false);
        this.toast.open(`Version ${version} is live`);
        this.openPrompts(version);
      },
      error: (e) => this.fail(e),
    });
  }
}
