import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { errorText } from '../../core/auth';
import { AiStatus, LeadsApi } from '../../core/leads-api';

@Component({
  selector: 'app-bot-ai-tab',
  imports: [FormsModule, DatePipe],
  template: `
    @if (status(); as s) {
      <form class="card" (ngSubmit)="save()">
        <div class="card-header">
          <div><h2>Bot AI</h2><p>The key is stored encrypted and is never shown again.</p></div>
          @if (s.enabled) {
            <span class="chip chip-success"><span class="icon" aria-hidden="true">check_circle</span>Bot is on</span>
          } @else {
            <span class="chip chip-neutral"><span class="icon" aria-hidden="true">pause_circle</span>Bot is off</span>
          }
        </div>
        <div class="card-body stack">
          <div class="form-grid">
            <label class="field">
              <span>AI provider</span>
              <select class="input" name="provider" [(ngModel)]="form.provider">
                <option value="groq">Groq (free testing)</option>
                <option value="gemini">Google Gemini (testing)</option>
                <option value="claude">Claude</option>
              </select>
            </label>
            @if (form.provider === 'groq') {
              <label class="field"><span>Groq API key</span><input class="input" type="password" name="groqKey" autocomplete="off" [placeholder]="s.has_groq_key ? 'Saved' : 'gsk_...'" [(ngModel)]="form.groq_key" /></label>
              <label class="field"><span>Groq model</span><input class="input" name="groqModel" required [(ngModel)]="form.groq_model" /></label>
              <label class="field"><span>Groq image model</span><input class="input" name="groqVisionModel" required [(ngModel)]="form.groq_vision_model" /><small class="muted">Reads reference images in the Design check.</small></label>
            } @else if (form.provider === 'gemini') {
              <label class="field"><span>Gemini API key</span><input class="input" type="password" name="geminiKey" autocomplete="off" [placeholder]="s.has_gemini_key ? 'Saved' : 'Paste key'" [(ngModel)]="form.gemini_key" /></label>
              <label class="field"><span>Gemini model</span><input class="input" name="geminiModel" required [(ngModel)]="form.gemini_model" /></label>
            } @else {
              <label class="field"><span>Claude API key</span><input class="input" type="password" name="claudeKey" autocomplete="off" [placeholder]="s.has_claude_key ? 'Saved' : 'sk-ant-...'" [(ngModel)]="form.claude_key" /></label>
              <label class="field"><span>Claude model</span><input class="input" name="claudeModel" required [(ngModel)]="form.claude_model" /></label>
            }
            <label class="field"><span>Brand name</span><input class="input" name="brand" required [(ngModel)]="form.brand_name" /></label>
          </div>
          @if (form.provider !== 'claude') {
            <div class="alert alert-warning">
              <span class="icon" aria-hidden="true">warning</span>
              Free plans are for testing only. Do not use real client names, numbers or photos.
            </div>
          }
          <label class="row"><input type="checkbox" name="enabled" [(ngModel)]="form.enabled" /> Let the bot answer clients</label>
          <dl class="facts">
            <dt>Last success</dt><dd>{{ s.last_ok_at ? (s.last_ok_at | date: 'medium') : 'None yet' }}</dd>
            <dt>Last problem</dt><dd>{{ s.last_error || 'None' }}</dd>
          </dl>
          @if (error()) { <div class="alert alert-danger" role="alert">{{ error() }}</div> }
          <div class="row">
            <button class="btn btn-primary" type="submit" [disabled]="busy()">Save</button>
            <button class="btn btn-secondary" type="button" [disabled]="busy() || !activeKey(s)" (click)="test()">Test key</button>
          </div>
        </div>
      </form>
    } @else {
      <div class="skeleton"></div>
    }
  `,
})
export class BotAiTab {
  private readonly api = inject(LeadsApi);
  private readonly toast = inject(MatSnackBar);
  readonly status = signal<AiStatus | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  form = { provider: 'groq' as AiStatus['provider'], enabled: false, claude_model: '', gemini_model: '', groq_model: '', groq_vision_model: '', brand_name: '', claude_key: '', gemini_key: '', groq_key: '' };

  constructor() {
    this.api.aiStatus().subscribe({ next: (status) => this.apply(status), error: (error) => this.error.set(errorText(error)[0]) });
  }

  private apply(status: AiStatus) {
    this.status.set(status);
    const provider = status.enabled || status.has_claude_key || status.has_groq_key ? status.provider : 'groq';
    this.form = { provider, enabled: status.enabled, claude_model: status.claude_model, gemini_model: status.gemini_model, groq_model: status.groq_model, groq_vision_model: status.groq_vision_model, brand_name: status.brand_name, claude_key: '', gemini_key: '', groq_key: '' };
  }

  /** Test uses the saved provider, so the choice on screen must be saved first. */
  activeKey(status: AiStatus) {
    const saved = { claude: status.has_claude_key, gemini: status.has_gemini_key, groq: status.has_groq_key };
    return this.form.provider === status.provider && saved[status.provider];
  }

  save() {
    this.busy.set(true);
    this.error.set('');
    this.api.saveAi(this.form).subscribe({
      next: (status) => {
        this.apply(status);
        this.toast.open('Bot settings saved');
        this.busy.set(false);
      },
      error: (error) => {
        this.error.set(errorText(error)[0]);
        this.busy.set(false);
      },
    });
  }

  test() {
    this.busy.set(true);
    this.error.set('');
    this.api.testAi().subscribe({
      next: ({ model }) => {
        this.toast.open(`AI answered (${model})`);
        this.busy.set(false);
        this.api.aiStatus().subscribe((status) => this.status.set(status));
      },
      error: (error) => {
        this.error.set(errorText(error)[0]);
        this.busy.set(false);
      },
    });
  }
}
