import { computed, inject, Injectable, signal } from '@angular/core';
import { Brand, BrandsApi } from './brands-api';

const KEY = 'dmw_brand_filter';

/**
 * Phase 11: the brand chosen in the brand filter. Empty means all brands.
 * Shared by the inbox and the campaigns page, and kept for the next visit.
 */
@Injectable({ providedIn: 'root' })
export class BrandFilter {
  private readonly api = inject(BrandsApi);
  readonly brands = signal<Brand[]>([]);
  readonly selected = signal<string>(this.read());
  readonly current = computed(() => this.brands().find((brand) => brand.id === this.selected()) ?? null);
  private loading = false;

  private read() {
    try {
      return localStorage.getItem(KEY) ?? '';
    } catch {
      return '';
    }
  }

  choose(id: string) {
    this.selected.set(id);
    try {
      localStorage.setItem(KEY, id);
    } catch {
      // Private mode: the choice lasts until the page closes.
    }
  }

  refresh() {
    if (this.loading) return;
    this.loading = true;
    this.api.list().subscribe({
      next: (rows) => {
        this.brands.set(rows);
        if (this.selected() && !rows.some((brand) => brand.id === this.selected())) this.choose('');
        this.loading = false;
      },
      error: () => (this.loading = false),
    });
  }

  ensure() {
    if (!this.brands().length) this.refresh();
  }
}
