import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

export interface CatalogItem {
  id: string;
  brand_id: string;
  code: string;
  name: string;
  description: string | null;
  price: number;
  options: string | null;
  in_stock: boolean;
  image: string | null;
  has_upload: boolean;
  source_url: string | null;
  sort: number;
}

export interface CatalogForm {
  name: string;
  description: string;
  price: number | null;
  options: string;
  in_stock: boolean;
}

export type CodStatus = 'PLACED' | 'CONFIRMED' | 'SHIPPED' | 'DELIVERED' | 'CANCELLED';

export interface CodOrderItem {
  code: string;
  name: string;
  option: string | null;
  quantity: number;
  price: number;
  line_total: number;
}

export interface CodOrder {
  id: string;
  number: number;
  status: CodStatus;
  brand: { id: string; name: string; color: string } | null;
  lead: { id: string; channel: string; name: string | null; handle: string | null } | null;
  items: CodOrderItem[];
  subtotal: number;
  delivery_fee: number;
  total: number;
  currency: string;
  customer_name: string;
  phone: string;
  city: string;
  address: string;
  notes: string | null;
  tracking: string | null;
  cancel_reason: string | null;
  placed_at: string | null;
  confirmed_at: string | null;
  shipped_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
  created_at: string;
  next: CodStatus[];
}

export const STATUS_LABELS: Record<CodStatus, string> = {
  PLACED: 'New',
  CONFIRMED: 'Confirmed',
  SHIPPED: 'Sent',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

export const ACTION_LABELS: Record<CodStatus, string> = {
  PLACED: 'New',
  CONFIRMED: 'Confirm',
  SHIPPED: 'Mark sent',
  DELIVERED: 'Mark delivered',
  CANCELLED: 'Cancel order',
};

/** Phase 13: products and cash on delivery orders. */
@Injectable({ providedIn: 'root' })
export class CatalogApi {
  private readonly http = inject(HttpClient);

  list(brandId: string) {
    return this.http.get<CatalogItem[]>('/api/catalog', { params: { brand_id: brandId } });
  }
  create(brandId: string, form: CatalogForm) {
    return this.http.post<CatalogItem>(`/api/catalog/brands/${brandId}`, form);
  }
  update(id: string, form: CatalogForm) {
    return this.http.put<CatalogItem>(`/api/catalog/${id}`, form);
  }
  remove(id: string) {
    return this.http.delete<{ ok: boolean }>(`/api/catalog/${id}`);
  }
  importFrom(brandId: string, url: string) {
    return this.http.post<{ added: number; skipped: number; currency: string | null }>(`/api/catalog/brands/${brandId}/import`, { url });
  }
  setImage(id: string, file: File) {
    const body = new FormData();
    body.append('image', file, file.name);
    return this.http.post<CatalogItem>(`/api/catalog/${id}/image`, body);
  }
  removeImage(id: string) {
    return this.http.delete<CatalogItem>(`/api/catalog/${id}/image`);
  }

  orders(filters: { brand_id?: string; status?: string; q?: string }) {
    const params: Record<string, string> = {};
    for (const [key, value] of Object.entries(filters)) if (value) params[key] = value;
    return this.http.get<{ orders: CodOrder[]; counts: Partial<Record<CodStatus, number>> }>('/api/cod-orders', { params });
  }
  setStatus(id: string, body: { status: CodStatus; tracking?: string; reason?: string; notify: boolean }) {
    return this.http.post<{ order: CodOrder; notified: boolean; notice: string | null }>(`/api/cod-orders/${id}/status`, body);
  }
  exportCsv(filters: { brand_id?: string; status?: string; q?: string }) {
    const params: Record<string, string> = {};
    for (const [key, value] of Object.entries(filters)) if (value) params[key] = value;
    return this.http.get('/api/cod-orders/export.csv', { params, responseType: 'blob' });
  }
}
