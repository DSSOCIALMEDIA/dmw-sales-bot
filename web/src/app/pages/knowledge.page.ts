import { DatePipe } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { errorText } from '../core/auth';
import { BrandFilter } from '../core/brand-filter';
import { KnowledgeDoc, LeadsApi } from '../core/leads-api';
import { BrandSelect } from '../layout/brand-select';

const blank = (brand: string | null = null) => ({ id: null as string | null, title: '', kind: 'faq', body: '', tags: '', brand_id: brand });

@Component({
  selector: 'app-knowledge-page',
  imports: [FormsModule, DatePipe, BrandSelect],
  template: `
    <div class="row-between page-head">
      <div><h1>Knowledge Base</h1><p>Facts the bot may use in its replies.</p></div>
      <div class="row wrap">
        <app-brand-select (changed)="load()" />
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
            @if (brands.brands().length > 1) {
              <label class="field">
                <span>Brand</span>
                <select class="input" name="brand" [(ngModel)]="form.brand_id">
                  <option [ngValue]="null">Every brand</option>
                  @for (b of brands.brands(); track b.id) { <option [ngValue]="b.id">{{ b.name }}</option> }
                </select>
                <small class="muted">The bot uses this entry only for clients of this brand.</small>
              </label>
            }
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
            <thead><tr><th>Title</th>@if (brands.brands().length > 1) { <th>Brand</th> }<th>Type</th><th>Tags</th><th>Chunks</th><th>Last indexed</th><th>Actions</th></tr></thead>
            <tbody>
              @for (doc of docs(); track doc.id) {
                <tr>
                  <td><strong>{{ doc.title }}</strong></td>
                  @if (brands.brands().length > 1) {
                    <td>@if (brandOf(doc.brand_id); as b) { <span class="chip brand-chip"><span class="brand-dot" aria-hidden="true" [style.background]="b.color"></span>{{ b.name }}</span> } @else { <span class="muted">Every brand</span> }</td>
                  }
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
                <tr><td colspan="7" class="muted">Add your services, FAQs and portfolio notes here.</td></tr>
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
  readonly brands = inject(BrandFilter);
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
    this.api.knowledge(this.brands.selected()).subscribe((docs) => this.docs.set(docs));
  }

  brandOf(id: string | null) {
    return id ? (this.brands.brands().find((b) => b.id === id) ?? null) : null;
  }

  label(kind: string) {
    return this.kinds.find((item) => item[0] === kind)?.[1] ?? kind;
  }

  edit(doc?: KnowledgeDoc) {
    this.error.set('');
    this.form = doc
      ? { id: doc.id, title: doc.title, kind: doc.kind, body: doc.body, tags: doc.tags.join(', '), brand_id: doc.brand_id }
      : blank(this.brands.selected() || null);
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
