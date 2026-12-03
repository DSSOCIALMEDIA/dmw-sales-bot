import { BadRequestException, Injectable } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { decryptJson, encryptJson } from '../common/crypto';
import { PrismaService } from '../prisma/prisma.service';

export interface ShopifySettingsInput {
  enabled: boolean;
  shop_domain: string;
  api_version: string;
  client_id: string;
  client_secret?: string;
  admin_token?: string;
}

export interface DraftOrderInput {
  quoteId: string;
  title: string;
  amount: number;
  currency: string;
  email?: string | null;
  note: string;
}

export interface DraftPayment {
  paid: boolean;
  orderId: string | null;
  amount: number | null;
  currency: string | null;
}

export class ShopifyError extends Error {}

type ConfigRow = Awaited<ReturnType<ShopifyService['config']>>;

const DRAFT_CREATE = `mutation dmwDraft($input: DraftOrderInput!) {
  draftOrderCreate(input: $input) {
    draftOrder { id invoiceUrl }
    userErrors { field message }
  }
}`;

const DRAFT_STATUS = `query dmwDraftStatus($id: ID!) {
  draftOrder(id: $id) {
    status
    order { id displayFinancialStatus totalReceivedSet { presentmentMoney { amount currencyCode } } }
  }
}`;

// Phase 9: merch and prints. Prices are always read from Shopify (PDF Phase 2 guard rail).
const PRODUCT_BY_HANDLE = `query dmwProduct($q: String!) {
  shop { currencyCode }
  products(first: 1, query: $q) {
    nodes {
      id title handle onlineStoreUrl status
      featuredMedia { preview { image { url } } }
      variants(first: 30) { nodes { id title price availableForSale } }
    }
  }
}`;

const VARIANTS = `query dmwVariants($ids: [ID!]!) {
  shop { currencyCode }
  nodes(ids: $ids) { ... on ProductVariant { id title price availableForSale product { title status } } }
}`;

export interface ShopifyProductInfo {
  product_id: string;
  title: string;
  handle: string;
  url: string | null;
  image_url: string | null;
  currency: string;
  active: boolean;
  variants: { id: string; title: string; price: number; available: boolean }[];
}

export interface VariantPrice {
  price: number;
  currency: string;
  title: string;
  available: boolean;
}

/**
 * Shopify Admin GraphQL. Apps made in the Dev Dashboard (2026) use a Client ID and secret,
 * swapped for a token that lasts about 24 hours. Older store apps can paste a shpat_ token instead.
 */
@Injectable()
export class ShopifyService {
  constructor(private readonly prisma: PrismaService) {}

  config() {
    return this.prisma.shopifyConfig.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} });
  }

  isReady(row: ConfigRow) {
    return row.enabled && Boolean(row.shop_domain) && Boolean(row.admin_token_encrypted || (row.client_id && row.client_secret_encrypted));
  }

  async status() {
    const row = await this.config();
    return {
      enabled: row.enabled,
      ready: this.isReady(row),
      shop_domain: row.shop_domain,
      api_version: row.api_version,
      client_id: row.client_id,
      has_client_secret: Boolean(row.client_secret_encrypted),
      has_admin_token: Boolean(row.admin_token_encrypted),
      last_ok_at: row.last_ok_at,
      last_error: row.last_error,
      last_webhook_at: row.last_webhook_at,
      webhook_path: '/api/webhooks/shopify',
    };
  }

  async save(input: ShopifySettingsInput) {
    const current = await this.config();
    const client_secret_encrypted = input.client_secret ? encryptJson(input.client_secret) : current.client_secret_encrypted;
    const admin_token_encrypted = input.admin_token ? encryptJson(input.admin_token) : current.admin_token_encrypted;
    if (input.enabled && !admin_token_encrypted && !(input.client_id && client_secret_encrypted)) {
      throw new BadRequestException('Add the Client ID and Client secret, or an Admin API token.');
    }
    await this.prisma.shopifyConfig.update({
      where: { id: 1 },
      data: {
        enabled: input.enabled,
        shop_domain: input.shop_domain,
        api_version: input.api_version,
        client_id: input.client_id,
        client_secret_encrypted,
        admin_token_encrypted,
        // New details mean a new token.
        cached_token_encrypted: null,
        token_expires_at: null,
        last_error: null,
      },
    });
    return this.status();
  }

  private base(row: ConfigRow) {
    return (process.env.SHOPIFY_API_BASE ?? `https://${row.shop_domain}`).replace(/\/$/, '');
  }

  private async token(row: ConfigRow, fresh = false): Promise<string> {
    if (row.admin_token_encrypted) return decryptJson<string>(row.admin_token_encrypted);
    if (!fresh && row.cached_token_encrypted && row.token_expires_at && row.token_expires_at.getTime() > Date.now() + 5 * 60_000) {
      return decryptJson<string>(row.cached_token_encrypted);
    }
    if (!row.client_id || !row.client_secret_encrypted) throw new ShopifyError('Add the Shopify Client ID and secret first.');
    let response: Response;
    try {
      response = await fetch(`${this.base(row)}/admin/oauth/access_token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: row.client_id,
          client_secret: decryptJson<string>(row.client_secret_encrypted),
        }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new ShopifyError('Shopify could not be reached. Check the store address.');
    }
    const data = (await response.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string; error?: string };
    if (!response.ok || !data.access_token) {
      const reason = data.error_description ?? data.error ?? `status ${response.status}`;
      throw new ShopifyError(`Shopify refused the Client ID or secret (${reason}). Make sure the app is installed on this store.`);
    }
    const seconds = data.expires_in ?? 86_400;
    await this.prisma.shopifyConfig.update({
      where: { id: 1 },
      data: { cached_token_encrypted: encryptJson(data.access_token), token_expires_at: new Date(Date.now() + seconds * 1000) },
    });
    return data.access_token;
  }

  private async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const row = await this.config();
    if (!this.isReady(row)) throw new ShopifyError('Shopify is not connected.');
    const send = async (token: string) =>
      fetch(`${this.base(row)}/admin/api/${row.api_version}/graphql.json`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(25_000),
      });
    let response: Response;
    try {
      response = await send(await this.token(row));
      // An expired 24 hour token: get a new one once.
      if (response.status === 401 && !row.admin_token_encrypted) response = await send(await this.token(row, true));
    } catch (error) {
      if (error instanceof ShopifyError) throw error;
      throw new ShopifyError('Shopify could not be reached.');
    }
    const body = (await response.json().catch(() => ({}))) as { data?: T; errors?: { message: string }[] | string };
    if (response.status === 401 || response.status === 403) throw new ShopifyError('Shopify rejected the access. Check the app scopes (write_draft_orders, read_orders, read_products).');
    if (!response.ok || !body.data) {
      const message = Array.isArray(body.errors) ? body.errors.map((item) => item.message).join('; ') : body.errors;
      throw new ShopifyError(`Shopify: ${(message ?? `status ${response.status}`).slice(0, 200)}`);
    }
    return body.data;
  }

  private async remember<T>(work: () => Promise<T>) {
    try {
      const result = await work();
      await this.prisma.shopifyConfig.update({ where: { id: 1 }, data: { last_ok_at: new Date(), last_error: null } });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 300) : 'Shopify failed.';
      await this.prisma.shopifyConfig.updateMany({ where: { id: 1 }, data: { last_error: message } });
      throw error instanceof ShopifyError ? error : new ShopifyError(message);
    }
  }

  async test() {
    try {
      const data = await this.remember(() => this.graphql<{ shop: { name: string; currencyCode: string } }>('{ shop { name currencyCode } }', {}));
      return data.shop;
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Shopify test failed.');
    }
  }

  /** One custom line for the amount to pay now. Its invoice link is the payment link (PDF 8.5). */
  async createDraftOrder(input: DraftOrderInput) {
    const data = await this.remember(() =>
      this.graphql<{ draftOrderCreate: { draftOrder: { id: string; invoiceUrl: string } | null; userErrors: { message: string }[] } }>(DRAFT_CREATE, {
        input: {
          presentmentCurrencyCode: input.currency,
          email: input.email || undefined,
          note: input.note,
          tags: ['dmw-sales-bot'],
          customAttributes: [{ key: 'dmw_quote_id', value: input.quoteId }],
          lineItems: [
            {
              title: input.title.slice(0, 250),
              quantity: 1,
              requiresShipping: false,
              taxable: false,
              originalUnitPriceWithCurrency: { amount: input.amount.toFixed(2), currencyCode: input.currency },
            },
          ],
        },
      }),
    );
    const result = data.draftOrderCreate;
    if (result.userErrors.length || !result.draftOrder) {
      throw new ShopifyError(`Shopify: ${result.userErrors.map((item) => item.message).join('; ') || 'the draft order was not created'}`);
    }
    return result.draftOrder;
  }

  /** Asks Shopify whether the client has paid the draft order invoice. */
  async draftPayment(draftId: string): Promise<DraftPayment> {
    const data = await this.remember(() =>
      this.graphql<{
        draftOrder: {
          status: string;
          order: { id: string; displayFinancialStatus: string; totalReceivedSet: { presentmentMoney: { amount: string; currencyCode: string } } } | null;
        } | null;
      }>(DRAFT_STATUS, { id: draftId }),
    );
    const order = data.draftOrder?.order;
    const paid = Boolean(order && ['PAID', 'PARTIALLY_REFUNDED'].includes(order.displayFinancialStatus));
    return {
      paid,
      orderId: order?.id ?? null,
      amount: order ? Number(order.totalReceivedSet.presentmentMoney.amount) : null,
      currency: order?.totalReceivedSet.presentmentMoney.currencyCode ?? null,
    };
  }

  /** The store address used for cart links, such as your-store.myshopify.com. */
  async storeDomain() {
    const row = await this.config();
    return this.isReady(row) ? row.shop_domain : '';
  }

  /** One product by its handle, with every variant and its Shopify price. */
  async findProduct(handle: string): Promise<ShopifyProductInfo> {
    const data = await this.remember(() =>
      this.graphql<{
        shop: { currencyCode: string };
        products: {
          nodes: {
            id: string;
            title: string;
            handle: string;
            onlineStoreUrl: string | null;
            status: string;
            featuredMedia: { preview: { image: { url: string } | null } | null } | null;
            variants: { nodes: { id: string; title: string; price: string; availableForSale: boolean }[] };
          }[];
        };
      }>(PRODUCT_BY_HANDLE, { q: `handle:${JSON.stringify(handle)}` }),
    );
    const product = data.products.nodes.find((item) => item.handle === handle) ?? data.products.nodes[0];
    if (!product || product.handle !== handle) throw new ShopifyError('No Shopify product has this link. Copy the product link from your store.');
    return {
      product_id: product.id,
      title: product.title,
      handle: product.handle,
      url: product.onlineStoreUrl,
      image_url: product.featuredMedia?.preview?.image?.url ?? null,
      currency: data.shop.currencyCode,
      active: product.status === 'ACTIVE',
      variants: product.variants.nodes.map((variant) => ({ id: variant.id, title: variant.title, price: Number(variant.price), available: variant.availableForSale })),
    };
  }

  /** Current Shopify prices for saved variants. A variant that was deleted is missing from the result. */
  async variantPrices(ids: string[]) {
    const result = new Map<string, VariantPrice>();
    if (!ids.length) return result;
    const data = await this.remember(() =>
      this.graphql<{
        shop: { currencyCode: string };
        nodes: ({ id: string; title: string; price: string; availableForSale: boolean; product: { title: string; status: string } } | null)[];
      }>(VARIANTS, { ids }),
    );
    for (const node of data.nodes) {
      if (node?.id) {
        result.set(node.id, { price: Number(node.price), currency: data.shop.currencyCode, title: node.title, available: node.availableForSale && node.product.status === 'ACTIVE' });
      }
    }
    return result;
  }

  /** Webhooks are signed with the app's client secret. */
  async verifyWebhook(rawBody: Buffer | undefined, signature: string | undefined) {
    const row = await this.config();
    if (!rawBody || !signature || !row.client_secret_encrypted) return false;
    const expected = createHmac('sha256', decryptJson<string>(row.client_secret_encrypted)).update(rawBody).digest();
    const given = Buffer.from(signature, 'base64');
    const ok = given.length === expected.length && timingSafeEqual(given, expected);
    if (ok) await this.prisma.shopifyConfig.update({ where: { id: 1 }, data: { last_webhook_at: new Date() } });
    return ok;
  }
}
