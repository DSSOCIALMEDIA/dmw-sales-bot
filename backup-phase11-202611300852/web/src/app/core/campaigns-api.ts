import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

export interface CampaignProduct {
  title: string;
  price: string | null;
  currency: string | null;
  url: string | null;
  image: string | null;
}

export interface CampaignStats {
  leads: number;
  qualified: number;
  quoted: number;
  orders: number;
  revenue: { currency: string; amount: number }[];
  progress: number | null;
}

export interface Campaign {
  id: string;
  name: string;
  countries: string[];
  website_url: string | null;
  website: { title: string | null; description: string | null; image: string | null; products: CampaignProduct[]; text_length: number };
  website_read_at: string | null;
  website_error: string | null;
  keyword: string | null;
  notes: string | null;
  target_orders: number;
  auto_quote: boolean;
  active: boolean;
  created_at: string;
  images: { id: string; caption: string | null; url: string }[];
  stats: CampaignStats;
}

export interface CampaignForm {
  name: string;
  countries: string;
  website_url: string;
  keyword: string;
  notes: string;
  target_orders: number;
  auto_quote: boolean;
  active: boolean;
}

/** Phase 10: campaigns (country, website, keyword, sample pictures, auto quote). */
@Injectable({ providedIn: 'root' })
export class CampaignsApi {
  private readonly http = inject(HttpClient);

  list() {
    return this.http.get<Campaign[]>('/api/campaigns');
  }

  create(form: CampaignForm) {
    return this.http.post<Campaign>('/api/campaigns', form);
  }

  update(id: string, form: CampaignForm) {
    return this.http.put<Campaign>(`/api/campaigns/${id}`, form);
  }

  remove(id: string) {
    return this.http.delete<{ ok: boolean }>(`/api/campaigns/${id}`);
  }

  readWebsite(id: string) {
    return this.http.post<Campaign>(`/api/campaigns/${id}/read-website`, {});
  }

  addImages(id: string, files: File[]) {
    const body = new FormData();
    for (const file of files) body.append('images', file, file.name);
    return this.http.post<Campaign>(`/api/campaigns/${id}/images`, body);
  }

  caption(id: string, imageId: string, caption: string) {
    return this.http.patch<Campaign>(`/api/campaigns/${id}/images/${imageId}`, { caption });
  }

  removeImage(id: string, imageId: string) {
    return this.http.delete<Campaign>(`/api/campaigns/${id}/images/${imageId}`);
  }
}
