import { Component, inject, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { BrandFilter } from '../core/brand-filter';

/** Phase 11: the brand filter. Shown only when there is more than one brand. */
@Component({
  selector: 'app-brand-select',
  imports: [FormsModule],
  template: `
    @if (filter.brands().length > 1) {
      <label class="brand-select">
        <span class="brand-dot" aria-hidden="true" [style.background]="filter.current()?.color || 'var(--ink-muted)'"></span>
        <span class="sr-only">Brand</span>
        <select class="input" aria-label="Brand" [ngModel]="filter.selected()" (ngModelChange)="pick($event)">
          <option value="">All brands</option>
          @for (brand of filter.brands(); track brand.id) {
            <option [value]="brand.id">{{ brand.name }}{{ brand.active ? '' : ' (paused)' }}</option>
          }
        </select>
      </label>
    }
  `,
})
export class BrandSelect {
  readonly filter = inject(BrandFilter);
  readonly changed = output<string>();

  constructor() {
    this.filter.ensure();
  }

  pick(id: string) {
    this.filter.choose(id);
    this.changed.emit(id);
  }
}
