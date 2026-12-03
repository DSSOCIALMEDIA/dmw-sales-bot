import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Channel, Prisma, Role } from '@prisma/client';
import { createHmac, timingSafeEqual } from 'crypto';
import { AuditService } from '../audit/audit.service';
import { publicBaseUrl } from '../bot/bot.service';
import { publicWebUrl } from '../campaigns/campaign-rules';
import { ChannelRegistry } from '../channels/channel-registry.service';
import { MetaPublic } from '../channels/meta.adapter';
import { decryptJson, encryptJson } from '../common/crypto';
import { PrismaService } from '../prisma/prisma.service';

export const DEFAULT_BRAND_ID = '00000000-0000-4000-8000-00000000d0a1';
const ACCOUNT_CHANNELS: Channel[] = [Channel.INSTAGRAM, Channel.MESSENGER];
const CONNECT_PATH = '/api/public/meta/connect';
const STATE_MS = 20 * 60_000;

export interface BrandInput {
  name: string;
  color: string;
  website_url: string | null;
  bot_notes: string | null;
  active: boolean;
  sells?: string;
  tone?: string;
  reply_language?: string;
  greeting?: string | null;
  order_fields?: string | null;
  currency?: string;
  delivery_fee?: number;
  free_delivery_over?: number | null;
}

export interface AccountInput {
  channel: Channel;
  label: string;
  external_id: string;
  access_token: string;
  campaign_id: string | null;
  seller_id: string | null;
}

export interface AccountPatch {
  label: string;
  enabled: boolean;
  campaign_id: string | null;
  seller_id: string | null;
  access_token?: string | null;
}

interface ConnectState {
  b: string;
  l: string;
  u: string;
  e: number;
}

/** Signs the connect link, so only a link made by an admin can add accounts. */
function sign(data: ConnectState) {
  const body = Buffer.from(JSON.stringify(data)).toString('base64url');
  const mac = createHmac('sha256', process.env.JWT_SECRET ?? '').update(`connect.${body}`).digest('base64url');
  return `${body}.${mac}`;
}

function unsign(value: string | undefined): ConnectState | null {
  const [body, mac] = (value ?? '').split('.');
  if (!body || !mac) return null;
  const expected = createHmac('sha256', process.env.JWT_SECRET ?? '').update(`connect.${body}`).digest('base64url');
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as ConnectState;
    return data.e > Date.now() ? data : null;
  } catch {
    return null;
  }
}

/**
 * Phase 11: brands and their connected accounts. Every active brand works at the same time.
 * Each Instagram account or Facebook Page answers its own clients, from its own account.
 */
@Injectable()
export class BrandsService {
  private readonly logger = new Logger(BrandsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly channels: ChannelRegistry,
  ) {}

  // ---------- Brands ----------

  async list() {
    const brands = await this.prisma.brand.findMany({
      orderBy: [{ is_default: 'desc' }, { created_at: 'asc' }],
      include: {
        accounts: { orderBy: { created_at: 'asc' } },
        _count: { select: { leads: true, campaigns: true, documents: true, catalog: true } },
      },
    });
    const main = await this.prisma.channelConnection.findMany({ where: { channel: { in: ACCOUNT_CHANNELS } } });
    const leadsByAccount = await this.prisma.lead.groupBy({ by: ['account_id'], where: { account_id: { not: null } }, _count: { _all: true } });
    const count = new Map(leadsByAccount.map((row) => [row.account_id as string, row._count._all]));
    return brands.map((brand) => ({
      id: brand.id,
      name: brand.name,
      color: brand.color,
      website_url: brand.website_url,
      bot_notes: brand.bot_notes,
      sells: brand.sells,
      tone: brand.tone,
      reply_language: brand.reply_language,
      greeting: brand.greeting,
      order_fields: brand.order_fields,
      knowledge: brand._count.documents,
      currency: brand.currency,
      delivery_fee: Number(brand.delivery_fee),
      free_delivery_over: brand.free_delivery_over == null ? null : Number(brand.free_delivery_over),
      products: brand._count.catalog,
      is_default: brand.is_default,
      active: brand.active,
      created_at: brand.created_at,
      clients: brand._count.leads,
      campaigns: brand._count.campaigns,
      accounts: brand.accounts.map((account) => ({
        id: account.id,
        channel: account.channel,
        label: account.label,
        external_id: account.external_id,
        username: account.username,
        enabled: account.enabled,
        campaign_id: account.campaign_id,
        seller_id: account.seller_id,
        last_event_at: account.last_event_at,
        last_error: account.last_error,
        clients: count.get(account.id) ?? 0,
      })),
      // The first brand also owns the main accounts from Settings, Channels.
      main_accounts: brand.is_default
        ? main
            .filter((row) => (row.public_config as MetaPublic)?.account_id)
            .map((row) => ({ channel: row.channel, external_id: (row.public_config as MetaPublic).account_id as string, enabled: row.enabled }))
        : [],
    }));
  }

  private clean(input: BrandInput) {
    const website = input.website_url?.trim() ? publicWebUrl(input.website_url) : null;
    if (input.website_url?.trim() && !website) throw new BadRequestException('Use a public website address that starts with https://');
    return {
      name: input.name.trim(),
      color: input.color,
      website_url: website?.toString() ?? null,
      bot_notes: input.bot_notes?.trim() || null,
      active: input.active,
      ...(input.sells !== undefined ? { sells: input.sells } : {}),
      ...(input.tone !== undefined ? { tone: input.tone } : {}),
      ...(input.reply_language !== undefined ? { reply_language: input.reply_language } : {}),
      ...(input.greeting !== undefined ? { greeting: input.greeting?.trim() || null } : {}),
      ...(input.order_fields !== undefined ? { order_fields: input.order_fields?.trim() || null } : {}),
      ...(input.currency !== undefined ? { currency: input.currency } : {}),
      ...(input.delivery_fee !== undefined ? { delivery_fee: new Prisma.Decimal(input.delivery_fee) } : {}),
      ...(input.free_delivery_over !== undefined ? { free_delivery_over: input.free_delivery_over ? new Prisma.Decimal(input.free_delivery_over) : null } : {}),
    };
  }

  async create(input: BrandInput, actorId: string) {
    const data = this.clean(input);
    if (await this.prisma.brand.findFirst({ where: { name: { equals: data.name, mode: 'insensitive' } } })) throw new ConflictException('A brand with this name already exists.');
    const row = await this.prisma.brand.create({ data });
    await this.audit.record({ actorId, action: 'brand.created', entityType: 'brand', entityId: row.id, details: { name: row.name } });
    return row;
  }

  async update(id: string, input: BrandInput, actorId: string) {
    const before = await this.prisma.brand.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Brand not found.');
    const data = this.clean(input);
    if (await this.prisma.brand.findFirst({ where: { id: { not: id }, name: { equals: data.name, mode: 'insensitive' } } })) throw new ConflictException('A brand with this name already exists.');
    const row = await this.prisma.brand.update({ where: { id }, data });
    await this.audit.record({ actorId, action: before.active !== row.active ? (row.active ? 'brand.resumed' : 'brand.paused') : 'brand.updated', entityType: 'brand', entityId: id, details: { name: row.name } });
    return row;
  }

  /** The first brand cannot be deleted. Chats and orders stay, without a brand. Its accounts are disconnected. */
  async remove(id: string, actorId: string) {
    const row = await this.prisma.brand.findUnique({ where: { id }, include: { _count: { select: { accounts: true, leads: true } } } });
    if (!row) throw new NotFoundException('Brand not found.');
    if (row.is_default) throw new BadRequestException('The first brand keeps the older chats and cannot be deleted. Rename it or pause it instead.');
    await this.prisma.brand.delete({ where: { id } });
    await this.audit.record({ actorId, action: 'brand.deleted', entityType: 'brand', entityId: id, details: { name: row.name, accounts: row._count.accounts, clients: row._count.leads } });
    return { ok: true };
  }

  // ---------- Accounts ----------

  private async checkLinks(brandId: string, campaignId: string | null, sellerId: string | null) {
    if (campaignId) {
      const campaign = await this.prisma.campaign.findUnique({ where: { id: campaignId }, select: { brand_id: true } });
      if (!campaign) throw new BadRequestException('Choose a campaign that exists.');
      if (campaign.brand_id && campaign.brand_id !== brandId) throw new BadRequestException('This campaign belongs to another brand.');
    }
    if (sellerId) {
      const seller = await this.prisma.user.findUnique({ where: { id: sellerId }, select: { is_active: true, role: true } });
      if (!seller?.is_active || (seller.role !== Role.SELLER && seller.role !== Role.SUPER_ADMIN)) throw new BadRequestException('Choose an active seller.');
    }
  }

  private async notTaken(channel: Channel, externalId: string) {
    const main = await this.prisma.channelConnection.findUnique({ where: { channel } });
    if ((main?.public_config as MetaPublic | undefined)?.account_id === externalId) {
      throw new ConflictException('This is the main account in Settings, Channels. It already works for the first brand.');
    }
  }

  private async check(channel: Channel, externalId: string, token: string) {
    try {
      return await this.channels.meta(channel).checkAccount(externalId, token);
    } catch (error) {
      throw new BadRequestException(`Meta did not accept this account: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }

  /** Adds an account by its ID and token (the token comes from the Meta app, as for the first account). */
  async addAccount(brandId: string, input: AccountInput, actorId: string) {
    const brand = await this.prisma.brand.findUnique({ where: { id: brandId }, select: { id: true } });
    if (!brand) throw new NotFoundException('Brand not found.');
    if (!ACCOUNT_CHANNELS.includes(input.channel)) throw new BadRequestException('Only Instagram accounts and Facebook Pages can be added here.');
    const externalId = input.external_id.trim();
    await this.notTaken(input.channel, externalId);
    const taken = await this.prisma.channelAccount.findUnique({ where: { channel_external_id: { channel: input.channel, external_id: externalId } }, include: { brand: { select: { name: true } } } });
    if (taken) throw new ConflictException(`This account is already connected to the brand ${taken.brand.name}.`);
    await this.checkLinks(brandId, input.campaign_id, input.seller_id);
    const found = await this.check(input.channel, externalId, input.access_token.trim());
    const row = await this.prisma.channelAccount.create({
      data: {
        brand_id: brandId,
        channel: input.channel,
        label: input.label.trim(),
        external_id: externalId,
        username: found.username ?? found.name ?? null,
        secrets_encrypted: encryptJson({ access_token: input.access_token.trim() }),
        campaign_id: input.campaign_id,
        seller_id: input.seller_id,
        created_by: actorId,
      },
    });
    await this.audit.record({ actorId, action: 'account.connected', entityType: 'brand', entityId: brandId, details: { account: row.id, channel: row.channel, label: row.label } });
    return { id: row.id, username: row.username };
  }

  async updateAccount(accountId: string, input: AccountPatch, actorId: string) {
    const row = await this.prisma.channelAccount.findUnique({ where: { id: accountId } });
    if (!row) throw new NotFoundException('Account not found.');
    await this.checkLinks(row.brand_id, input.campaign_id, input.seller_id);
    let secrets: string | undefined;
    let username: string | null | undefined;
    if (input.access_token?.trim()) {
      const found = await this.check(row.channel, row.external_id, input.access_token.trim());
      secrets = encryptJson({ access_token: input.access_token.trim() });
      username = found.username ?? found.name ?? row.username;
    }
    await this.prisma.channelAccount.update({
      where: { id: accountId },
      data: {
        label: input.label.trim(),
        enabled: input.enabled,
        campaign_id: input.campaign_id,
        seller_id: input.seller_id,
        ...(secrets ? { secrets_encrypted: secrets, username, last_error: null } : {}),
      },
    });
    await this.audit.record({ actorId, action: 'account.updated', entityType: 'brand', entityId: row.brand_id, details: { account: accountId, enabled: input.enabled, new_token: Boolean(secrets) } });
    return { ok: true };
  }

  async testAccount(accountId: string, actorId: string) {
    const row = await this.prisma.channelAccount.findUnique({ where: { id: accountId } });
    if (!row) throw new NotFoundException('Account not found.');
    const token = decryptJson<{ access_token?: string }>(row.secrets_encrypted).access_token ?? '';
    try {
      const found = await this.channels.meta(row.channel).checkAccount(row.external_id, token);
      await this.prisma.channelAccount.update({ where: { id: accountId }, data: { last_error: null, username: found.username ?? found.name ?? row.username } });
      await this.audit.record({ actorId, action: 'account.tested', entityType: 'brand', entityId: row.brand_id, details: { account: accountId, ok: true } });
      return { ok: true, username: found.username ?? found.name ?? null };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      await this.prisma.channelAccount.update({ where: { id: accountId }, data: { last_error: message.slice(0, 300) } });
      throw new BadRequestException(`Meta did not accept this account: ${message}`);
    }
  }

  async removeAccount(accountId: string, actorId: string) {
    const row = await this.prisma.channelAccount.findUnique({ where: { id: accountId } });
    if (!row) throw new NotFoundException('Account not found.');
    await this.prisma.channelAccount.delete({ where: { id: accountId } });
    await this.audit.record({ actorId, action: 'account.removed', entityType: 'brand', entityId: row.brand_id, details: { account: accountId, label: row.label } });
    return { ok: true };
  }

  // ---------- Connect with Instagram (Unified Login) ----------

  private async loginSettings() {
    const row = await this.prisma.channelConnection.findUnique({ where: { channel: Channel.INSTAGRAM } });
    const config = (row?.public_config ?? {}) as MetaPublic & { login_app_id?: string; login_config_id?: string };
    const secrets = row?.secrets_encrypted ? decryptJson<{ app_secret?: string }>(row.secrets_encrypted) : {};
    return { row, config, appSecret: secrets.app_secret ?? '' };
  }

  async connectSettings() {
    const { config, appSecret } = await this.loginSettings();
    const base = await publicBaseUrl();
    return {
      app_id: config.login_app_id ?? '',
      config_id: config.login_config_id ?? '',
      has_app_secret: Boolean(appSecret),
      redirect_url: base ? `${base}${CONNECT_PATH}` : null,
    };
  }

  async saveConnectSettings(input: { app_id: string; config_id: string }, actorId: string) {
    const { row, config } = await this.loginSettings();
    const public_config = { ...config, login_app_id: input.app_id.trim(), login_config_id: input.config_id.trim() } as Prisma.InputJsonObject;
    if (row) await this.prisma.channelConnection.update({ where: { channel: Channel.INSTAGRAM }, data: { public_config } });
    else await this.prisma.channelConnection.create({ data: { channel: Channel.INSTAGRAM, public_config } });
    await this.audit.record({ actorId, action: 'account.connect_settings', entityType: 'channel', details: { app_id: input.app_id.trim() } });
    return this.connectSettings();
  }

  /** The Meta login link. The person who owns the Instagram account opens it and allows access. */
  async connectLink(brandId: string, label: string, actorId: string) {
    const brand = await this.prisma.brand.findUnique({ where: { id: brandId }, select: { id: true } });
    if (!brand) throw new NotFoundException('Brand not found.');
    const { config, appSecret } = await this.loginSettings();
    const base = await publicBaseUrl();
    if (!config.login_app_id || !config.login_config_id) throw new BadRequestException('Save the Meta app ID and the login configuration ID first (Connect setup on this page).');
    if (!appSecret) throw new BadRequestException('Save the app secret in Settings, Channels, Instagram first.');
    if (!base?.startsWith('https://')) throw new BadRequestException('Start the tunnel (ngrok) first. Meta needs a public https address.');
    const state = sign({ b: brandId, l: label.trim().slice(0, 60), u: actorId, e: Date.now() + STATE_MS });
    const version = config.graph_version || 'v24.0';
    const url = new URL(`https://www.facebook.com/${version}/dialog/oauth`);
    url.searchParams.set('client_id', config.login_app_id);
    url.searchParams.set('config_id', config.login_config_id);
    url.searchParams.set('redirect_uri', `${base}${CONNECT_PATH}`);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('override_default_response_type', 'true');
    url.searchParams.set('state', state);
    return { url: url.toString() };
  }

  /** Meta sends the person back here. Every Instagram account they shared joins the brand. */
  async connectCallback(code: string | undefined, stateValue: string | undefined, error?: string) {
    const state = unsign(stateValue);
    if (!state) return { ok: false, message: 'This connect link is old or not valid. Make a new one on the Brands page.' };
    if (error || !code) return { ok: false, message: 'The connection was cancelled.' };
    const brand = await this.prisma.brand.findUnique({ where: { id: state.b }, select: { id: true, name: true } });
    if (!brand) return { ok: false, message: 'This brand was deleted.' };
    const { config, appSecret } = await this.loginSettings();
    const base = await publicBaseUrl();
    const version = config.graph_version || 'v24.0';
    const host = process.env.GRAPH_API_BASE ?? 'https://graph.facebook.com';
    let token = '';
    try {
      const exchange = new URL(`${host}/${version}/oauth/access_token`);
      exchange.searchParams.set('client_id', config.login_app_id ?? '');
      exchange.searchParams.set('client_secret', appSecret);
      exchange.searchParams.set('redirect_uri', `${base}${CONNECT_PATH}`);
      exchange.searchParams.set('code', code);
      const response = await fetch(exchange, { signal: AbortSignal.timeout(20_000) });
      const body = (await response.json().catch(() => ({}))) as { access_token?: string; error?: { message?: string } };
      if (!response.ok || !body.access_token) throw new Error(body.error?.message ?? `error ${response.status}`);
      token = body.access_token;
    } catch (e) {
      this.logger.warn(`Connect: token exchange failed: ${e instanceof Error ? e.message : 'unknown'}`);
      return { ok: false, message: `Meta did not give a token: ${e instanceof Error ? e.message : 'unknown error'}` };
    }
    const instagram = this.channels.meta(Channel.INSTAGRAM);
    let shared: { id?: string; username?: string; name?: string }[] = [];
    try {
      const list = await instagram.graphCall<{ data?: { id?: string; username?: string; name?: string }[] }>('me/assigned_instagram_accounts?fields=id,username,name', token);
      shared = (list.data ?? []).filter((item) => item.id);
    } catch (e) {
      return { ok: false, message: `The Instagram accounts could not be read: ${e instanceof Error ? e.message : 'unknown error'}` };
    }
    if (!shared.length) return { ok: false, message: 'No Instagram account was shared. Try again and tick the Instagram account.' };
    const added: string[] = [];
    const skipped: string[] = [];
    for (const item of shared) {
      const id = item.id as string;
      const name = item.username ?? item.name ?? id;
      try {
        await this.notTaken(Channel.INSTAGRAM, id);
        const taken = await this.prisma.channelAccount.findUnique({ where: { channel_external_id: { channel: Channel.INSTAGRAM, external_id: id } } });
        if (taken && taken.brand_id !== brand.id) {
          skipped.push(`${name} (already in another brand)`);
          continue;
        }
        await instagram.checkAccount(id, token);
        const label = state.l ? (shared.length > 1 ? `${state.l} (${name})` : state.l) : name;
        const data = { username: name, secrets_encrypted: encryptJson({ access_token: token }), last_error: null, enabled: true };
        if (taken) await this.prisma.channelAccount.update({ where: { id: taken.id }, data });
        else await this.prisma.channelAccount.create({ data: { ...data, brand_id: brand.id, channel: Channel.INSTAGRAM, label, external_id: id, created_by: state.u } });
        added.push(name);
      } catch (e) {
        skipped.push(`${name} (${e instanceof Error ? e.message : 'error'})`);
      }
    }
    await this.audit.record({ actorId: state.u, action: 'account.connected', entityType: 'brand', entityId: brand.id, details: { added, skipped, via: 'login' } });
    return {
      ok: added.length > 0,
      message: added.length
        ? `Connected to ${brand.name}: ${added.join(', ')}.${skipped.length ? ` Skipped: ${skipped.join(', ')}.` : ''}`
        : `Nothing was connected. ${skipped.join(', ')}`,
    };
  }
}
