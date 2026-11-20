import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { errorText } from '../core/auth';
import { KnowledgeDoc, LeadsApi } from '../core/leads-api';

const blank = () => ({ id: null as string | null, title: '', kind: 'faq', body: '', tags: '' });

@Component({
  selector: 'app-knowledge-page',
  imports: [FormsModule, DatePipe],
  template: `
    <div class="row-between page-head">
      <div><h1>Knowledge Base</h1><p>Facts the bot may use in its replies.</p></div>
      <div class="row">
        <button class="btn btn-secondary" type="button" (click)="reindex()">Reindex</button>
        <button class="btn btn-primary" type="button" (click)="edit()"><span class="icon" aria-hidden="true">add</span>Add entry</button>
      </div>
    </div>
    <div class="stack">
      @if (open()) {
        <form class="card card-body stack" (ngSubmit)="save()">
          <div class="form-grid">
            <label class="field"><span>Title</span><input class="input" name="title" required [(ngModel)]="form.title" /></label>
            <label class="field">
              <span>Type</span>
              <select class="input" name="kind" [(ngModel)]="form.kind">
                @for (kind of kinds; track kind[0]) { <option [value]="kind[0]">{{ kind[1] }}</option> }
              </select>
            </label>
            <label class="field"><span>Style tags, separated by commas</span><input class="input" name="tags" [(ngModel)]="form.tags" /></label>
          </div>
          <label class="field"><span>Text</span><textarea class="input knowledge-body" name="body" dir="auto" required [(ngModel)]="form.body"></textarea></label>
          @if (error()) { <div class="alert alert-danger" role="alert">{{ error() }}</div> }
          <div class="row">
            <button class="btn btn-primary" type="submit">Save</button>
            <button class="btn btn-ghost" type="button" (click)="open.set(false)">Cancel</button>
          </div>
        </form>
      }
      <section class="card">
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>Title</th><th>Type</th><th>Tags</th><th>Chunks</th><th>Last indexed</th><th>Actions</th></tr></thead>
            <tbody>
              @for (doc of docs(); track doc.id) {
                <tr>
                  <td><strong>{{ doc.title }}</strong></td>
                  <td><span class="chip">{{ label(doc.kind) }}</span></td>
                  <td>{{ doc.tags.join(', ') || 'None' }}</td>
                  <td>{{ doc.chunk_count }}</td>
                  <td>{{ doc.indexed_at | date: 'short' }}</td>
                  <td><div class="row">
                    <button class="btn btn-secondary btn-small" type="button" (click)="edit(doc)">Edit</button>
                    <button class="btn btn-danger btn-small" type="button" (click)="remove(doc)">{{ confirming() === doc.id ? 'Confirm delete' : 'Delete' }}</button>
                  </div></td>
                </tr>
              } @empty {
                <tr><td colspan="6" class="muted">Add your services, FAQs and portfolio notes here.</td></tr>
              }
            </tbody>
          </table>
        </div>
      </section>
    </div>
  `,
})
export class KnowledgePage {
  private readonly api = inject(LeadsApi);
  private readonly toast = inject(MatSnackBar);
  readonly kinds = [['service', 'Service'], ['faq', 'FAQ'], ['policy', 'Policy'], ['portfolio', 'Portfolio']];
  readonly docs = signal<KnowledgeDoc[]>([]);
  readonly open = signal(false);
  readonly error = signal('');
  readonly confirming = signal<string | null>(null);
  form = blank();

  constructor() {
    this.load();
  }

  load() {
    this.api.knowledge().subscribe((docs) => this.docs.set(docs));
  }

  label(kind: string) {
    return this.kinds.find((item) => item[0] === kind)?.[1] ?? kind;
  }

  edit(doc?: KnowledgeDoc) {
    this.error.set('');
    this.form = doc ? { id: doc.id, title: doc.title, kind: doc.kind, body: doc.body, tags: doc.tags.join(', ') } : blank();
    this.open.set(true);
  }

  save() {
    const { id, tags, ...rest } = this.form;
    this.api.saveKnowledge(id, { ...rest, tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean) }).subscribe({
      next: () => {
        this.toast.open('Saved and indexed');
        this.open.set(false);
        this.load();
      },
      error: (error) => this.error.set(errorText(error)[0]),
    });
  }

  remove(doc: KnowledgeDoc) {
    if (this.confirming() !== doc.id) {
      this.confirming.set(doc.id);
      return;
    }
    this.api.deleteKnowledge(doc.id).subscribe(() => {
      this.confirming.set(null);
      this.load();
    });
  }

  reindex() {
    this.api.reindexKnowledge().subscribe(({ documents }) => {
      this.toast.open(`${documents} entries reindexed`);
      this.load();
    });
  }
}
