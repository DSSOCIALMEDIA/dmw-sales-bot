import { promises as dns } from 'dns';
import { privateAddress, publicWebUrl } from '../campaigns/campaign-rules';

// Phase 17: downloads for the Website Brain. Same safety as the campaign reader: only public websites,
// every redirect checked again, so a website can never make the bot open this computer or the home network.

export const BROWSER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const MAX_BYTES = 3 * 1024 * 1024;

export interface Fetched {
  text: string;
  url: string;
  type: string;
}

/** Tests only: lets a local test server stand in for a real website. */
export function anyHostAllowed() {
  return process.env.CAMPAIGN_FETCH_ANY_HOST === 'true';
}

export function siteUrl(value: string): URL | null {
  if (anyHostAllowed()) {
    try {
      const url = new URL(value.trim());
      return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
    } catch {
      return null;
    }
  }
  return publicWebUrl(value);
}

/** True when the address may be opened: public, and its name does not point inside a home or office network. */
export async function safeHost(url: URL): Promise<boolean> {
  if (anyHostAllowed()) return true;
  if (!publicWebUrl(url.toString())) return false;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const found: { address: string }[] = await dns.lookup(host, { all: true }).catch(() => []);
  return found.length > 0 && !found.some((entry) => privateAddress(entry.address));
}

export class FetchError extends Error {}

export async function fetchText(address: string, accept = 'text/html,application/xhtml+xml', timeoutMs = 15_000): Promise<Fetched> {
  let current = address;
  for (let hop = 0; hop < 5; hop++) {
    const url = siteUrl(current);
    if (!url) throw new FetchError('This address is not a public website.');
    if (!(await safeHost(url))) throw new FetchError('This website could not be found, or it is not public.');
    let response: Response;
    try {
      response = await fetch(url, { redirect: 'manual', headers: { 'User-Agent': BROWSER_AGENT, Accept: accept, 'Accept-Language': 'en,ur;q=0.8' }, signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new FetchError('The website did not answer.');
    }
    if (response.status >= 300 && response.status < 400) {
      const next = response.headers.get('location');
      await response.body?.cancel().catch(() => undefined);
      if (!next) throw new FetchError('The website sent an empty redirect.');
      current = new URL(next, url).toString();
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new FetchError(`The website answered with error ${response.status}.`);
    }
    const type = response.headers.get('content-type') ?? '';
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_BYTES) {
          await reader.cancel().catch(() => undefined);
          break;
        }
        chunks.push(value);
      }
    }
    return { text: Buffer.concat(chunks).toString('utf8'), url: url.toString(), type };
  }
  throw new FetchError('The website redirects too many times.');
}

export async function fetchJson(address: string): Promise<unknown> {
  const page = await fetchText(address, 'application/json');
  return JSON.parse(page.text) as unknown;
}
