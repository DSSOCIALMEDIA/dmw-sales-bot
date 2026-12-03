import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.decorators';
import { AiService } from '../bot/ai.service';
import { LeadsService } from '../leads/leads.service';
import type { WebFormInput } from '../leads/leads.service';
import { PrismaService } from '../prisma/prisma.service';
import { ProspectsService } from '../prospects/prospects.service';
import { bestListing, priceText, REQUEST_STATUSES, scoreRequest } from './hub-rules';
import type { RequestStatus } from './hub-rules';

const PAGE_SIZE = 30;

export interface RequestQuery {
  brand_id?: string;
  source?: string;
  status?: string;
  min_score?: number;
  country?: string;
  q?: string;
  days?: number;
  page?: number;
}

export interface ManualRequest {
  brand_id: string;
  text: string;
  url?: string | null;
  author?: string | null;
  platform?: string | null;
}

export interface PublicRequest {
  name: string;
  email: string;
  phone?: string;
  country?: string;
  text: string;
  budget?: string;
  deadline?: string;
  links: string[];
  website?: string;
}

/** Where a request can be answered first by us. On these, the person writes to the client first (by hand). */
const OPEN_POST_SOURCES = ['REDDIT', 'BLUESKY', 'TUMBLR', 'FEED', 'MANUAL'];

/**
 * Phase 19: Client requests. The phase 15 radar list grows into it (same table, nothing lost), with
 * feeds, pasted posts and the public "Post your request" form as new sources. Each request is matched
 * with the brand's listings, and the bot suggests the first reply. A person sends it.
 */
@Injectable()
export class ClientRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly ai: AiService,
    private readonly leads: LeadsService,
    private readonly prospects: ProspectsService,
  ) {}

  async list(query: RequestQuery) {
    const where: Prisma.ProspectWhereInput = {
      created_at: { gte: new Date(Date.now() - (query.days ?? 30) * 86_400_000) },
    };
    if (query.brand_id) where.brand_id = query.brand_id;
    if (query.status) where.status = query.status === 'CHATTING' ? { in: ['CHATTING', 'SENT'] } : query.status;
    if (query.source) where.source = query.source;
    if (query.country) where.countries = { has: query.country.toUpperCase() };
    if (query.min_score) where.score = { gte: query.min_score };
    if (query.q?.trim()) {
      const q = query.q.trim();
      where.OR = [{ title: { contains: q, mode: 'insensitive' } }, { text: { contains: q, mode: 'insensitive' } }, { author: { contains: q, mode: 'insensitive' } }];
    }
    const page = Math.max(1, query.page ?? 1);
    const countWhere = { ...where };
    delete countWhere.status;
    const [rows, total, byStatus, bySource] = await Promise.all([
      this.prisma.prospect.findMany({
        where,
        orderBy: [{ status: 'asc' }, { score: 'desc' }, { posted_at: 'desc' }],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        include: { brand: { select: { id: true, name: true, color: true } } },
      }),
      this.prisma.prospect.count({ where }),
      this.prisma.prospect.groupBy({ by: ['status'], where: countWhere, _count: { _all: true } }),
      this.prisma.prospect.groupBy({ by: ['source'], where: countWhere, _count: { _all: true } }),
    ]);
    const listingIds = rows.map((row) => row.matched_listing_id).filter((id): id is string => !!id);
    const listings = listingIds.length ? await this.prisma.listing.findMany({ where: { id: { in: listingIds } }, select: { id: true, title: true, price: true, currency: true, price_from: true, url: true } }) : [];
    const counts: Record<string, number> = Object.fromEntries(REQUEST_STATUSES.map((status) => [status, 0]));
    for (const row of byStatus) counts[row.status === 'SENT' ? 'CHATTING' : row.status] = (counts[row.status === 'SENT' ? 'CHATTING' : row.status] ?? 0) + row._count._all;
    return {
      rows: rows.map((row) => {
        const listing = listings.find((item) => item.id === row.matched_listing_id);
        return {
          ...row,
          status: row.status === 'SENT' ? 'CHATTING' : row.status,
          matched_listing: listing ? { id: listing.id, title: listing.title, url: listing.url, price: priceText(listing.price === null ? null : Number(listing.price), listing.currency, listing.price_from) } : null,
          can_start_chat: !!row.lead_id || row.source === 'FORM' || row.source === 'EMAIL',
          open_post: OPEN_POST_SOURCES.includes(row.source) || !!row.url,
        };
      }),
      total,
      page,
      pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
      counts,
      sources: Object.fromEntries(bySource.map((row) => [row.source, row._count._all])),
    };
  }

  private async get(id: string) {
    const row = await this.prisma.prospect.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Request not found.');
    return row;
  }

  async setStatus(user: AuthUser, id: string, status: RequestStatus) {
    const row = await this.get(id);
    if (!REQUEST_STATUSES.includes(status)) throw new BadRequestException('Unknown status.');
    await this.prisma.prospect.update({ where: { id }, data: { status, acted_by: user.id, acted_at: new Date() } });
    await this.audit.record({ actorId: user.id, action: 'request.status', entityType: 'client_request', entityId: id, details: { from: row.status, to: status } });
    return { ok: true };
  }

  /** "Convert to lead": the request becomes a chat in the inbox (as the radar's Send to inbox). */
  async convert(user: AuthUser, id: string) {
    const row = await this.get(id);
    if (row.lead_id) return { lead_id: row.lead_id };
    const result = await this.prospects.send(user, id);
    await this.prisma.prospect.update({ where: { id }, data: { status: 'CHATTING' } });
    return result;
  }

  /** The best listing of the brand for this request, and the bot's first reply for a person to send. */
  async match(id: string) {
    const row = await this.get(id);
    const listings = await this.prisma.listing.findMany({ where: { brand_id: row.brand_id, status: { in: ['READY', 'PUBLISHED'] } }, select: { id: true, title: true, tags: true, category: true, pitch: true, price: true, currency: true, price_from: true, url: true } });
    const best = bestListing(`${row.title ?? ''} ${row.text}`, listings);
    const brand = await this.prisma.brand.findUnique({ where: { id: row.brand_id }, select: { name: true } });
    const listing = best?.listing ?? null;
    const price = listing ? priceText(listing.price === null ? null : Number(listing.price), listing.currency, listing.price_from) : null;
    let draft: string;
    try {
      draft = await this.ai.read(
        `You write the first short reply from ${brand?.name ?? 'our studio'} to a person who asked in public for help. Be human, 2 to 4 sentences, no hard selling, no fake promises. Say you are from ${brand?.name ?? 'the studio'}. Mention the offer only if it fits. Use only the price given, or no price. Plain text.`,
        [{ role: 'user', content: `Their post:\n${(row.title ? `${row.title}\n` : '') + row.text.slice(0, 2000)}\n\nOur offer: ${listing ? `${listing.title}. ${listing.pitch}${price ? ` Price: ${price}.` : ''}${listing.url ? ` Link: ${listing.url}` : ''}` : 'none matched'}` }],
        { type: 'object', properties: { reply: { type: 'string' } }, required: ['reply'], additionalProperties: false },
        (value) => {
          const reply = (value as { reply?: unknown })?.reply;
          if (typeof reply !== 'string' || !reply.trim()) throw new Error('No reply');
          return reply.trim().slice(0, 1200);
        },
      );
    } catch {
      const name = row.author && !/^anonymous$/i.test(row.author) ? row.author.replace(/^@/, '') : 'there';
      draft = `Hi ${name}, this is ${brand?.name ?? 'our studio'}. We can help with this${listing ? `: ${listing.title}${price ? ` (${price})` : ''}` : ''}. ${listing?.url ? `Details: ${listing.url}. ` : ''}Happy to answer any question.`;
    }
    await this.prisma.prospect.update({ where: { id }, data: { matched_listing_id: listing?.id ?? null, draft_reply: draft } });
    return { matched_listing_id: listing?.id ?? null, draft_reply: draft };
  }

  /** "Add by hand": a post link or text someone saw anywhere. */
  async manual(user: AuthUser, input: ManualRequest) {
    if (!(await this.prisma.brand.findUnique({ where: { id: input.brand_id }, select: { id: true } }))) throw new BadRequestException('Brand not found.');
    const keywords = (await this.prisma.prospectProfile.findUnique({ where: { brand_id: input.brand_id }, select: { keywords: true, countries: true } })) ?? { keywords: [], countries: [] };
    const scored = scoreRequest(input.text, keywords.keywords, keywords.countries);
    const url = input.url?.trim() || '';
    if (url && !/^https?:\/\//.test(url)) throw new BadRequestException('The post link must start with https://');
    const row = await this.prisma.prospect.create({
      data: {
        brand_id: input.brand_id,
        source: 'MANUAL',
        external_id: createHash('sha256').update(`${url}|${input.text}`).digest('hex').slice(0, 32),
        author: (input.author?.trim() || 'Unknown').slice(0, 120),
        title: input.platform ? `From ${input.platform}` : null,
        text: input.text.slice(0, 4000),
        url: url || '',
        community: input.platform?.slice(0, 60) ?? null,
        budget_text: scored.budget_text,
        budget_min: scored.budget_min,
        countries: scored.countries,
        matched: scored.matched,
        score: scored.score,
        posted_at: new Date(),
        acted_by: user.id,
      },
    }).catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new BadRequestException('This request is already in the list.');
      throw error;
    });
    await this.audit.record({ actorId: user.id, action: 'request.added_by_hand', entityType: 'client_request', entityId: row.id, details: {} });
    await this.match(row.id).catch(() => undefined);
    return row;
  }

  /** Brand for the public form, by its id or its chat name. Only active brands take requests. */
  async publicBrand(key: string) {
    const brand = /^[0-9a-f-]{36}$/i.test(key)
      ? await this.prisma.brand.findUnique({ where: { id: key } })
      : await this.prisma.brand.findFirst({ where: { name: { equals: key.replace(/-/g, ' '), mode: 'insensitive' } } });
    if (!brand || !brand.active) throw new NotFoundException('This request page is not available.');
    return { id: brand.id, name: brand.name, color: brand.color, sells: brand.sells };
  }

  /**
   * The public "Post your request" form. It makes a client request and a chat (the web form inbox path),
   * so the team and the bot can answer by email or WhatsApp.
   */
  async submitPublic(brandKey: string, input: PublicRequest) {
    if (input.website) throw new BadRequestException('Rejected');
    const brand = await this.publicBrand(brandKey);
    const message = [input.text, input.budget ? `Budget: ${input.budget}` : '', input.deadline ? `Deadline: ${input.deadline}` : ''].filter(Boolean).join('\n');
    await this.leads.submitWebForm({
      name: input.name,
      email: input.email,
      phone: input.phone,
      country: input.country,
      art_type: brand.sells === 'GOODS' ? 'Product request' : 'Custom request',
      message,
      reference_links: input.links,
      source_tag: 'request_form',
    } satisfies WebFormInput);
    const lead = await this.prisma.lead.findFirst({ where: { email: input.email.toLowerCase() }, orderBy: { updated_at: 'desc' }, select: { id: true } });
    const leadId = lead?.id ?? null;
    if (leadId) await this.prisma.lead.update({ where: { id: leadId }, data: { brand_id: brand.id } });
    const profile = await this.prisma.prospectProfile.findUnique({ where: { brand_id: brand.id }, select: { keywords: true, countries: true } });
    const scored = scoreRequest(`${input.text} ${input.budget ?? ''}`, profile?.keywords ?? [], profile?.countries ?? []);
    const row = await this.prisma.prospect.create({
      data: {
        brand_id: brand.id,
        source: 'FORM',
        external_id: createHash('sha256').update(`${input.email}|${input.text}|${Date.now()}`).digest('hex').slice(0, 32),
        author: input.name.slice(0, 120),
        text: input.text.slice(0, 4000),
        url: '',
        budget_text: input.budget?.slice(0, 60) || scored.budget_text,
        budget_min: scored.budget_min,
        countries: input.country ? [input.country.toUpperCase()] : scored.countries,
        matched: scored.matched,
        score: Math.max(scored.score, 60),
        posted_at: new Date(),
        status: leadId ? 'CHATTING' : 'NEW',
        lead_id: leadId,
        deadline: input.deadline?.slice(0, 60) || null,
        links: input.links as Prisma.InputJsonValue,
        email: input.email.toLowerCase(),
        phone: input.phone || null,
      },
    });
    await this.audit.record({ actorId: null, action: 'request.form_received', entityType: 'client_request', entityId: row.id, details: { brand: brand.name } });
    await this.match(row.id).catch(() => undefined);
    return { ok: true, brand: brand.name };
  }
}
