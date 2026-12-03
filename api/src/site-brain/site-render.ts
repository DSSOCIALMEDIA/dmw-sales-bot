import { Logger } from '@nestjs/common';
import { safeHost } from './site-fetch';

// Phase 17: some websites (Framer, Wix, React shops) draw their text with JavaScript, so the plain download is
// almost empty. Those pages are opened in a real browser: Chrome or Edge already on this computer, through
// the small playwright-core package. When neither is there, the page is simply marked "thin".

interface PageLike {
  route(url: string, handler: (route: RouteLike) => unknown): Promise<void>;
  goto(url: string, options: { waitUntil: string; timeout: number }): Promise<unknown>;
  waitForLoadState(state: string, options: { timeout: number }): Promise<void>;
  waitForTimeout(ms: number): Promise<void>;
  evaluate(script: string): Promise<unknown>;
  content(): Promise<string>;
  close(): Promise<void>;
}
interface RouteLike {
  request(): { url(): string; resourceType(): string };
  abort(): Promise<void>;
  continue(): Promise<void>;
}
interface BrowserLike {
  newContext(options: Record<string, unknown>): Promise<{ newPage(): Promise<PageLike>; close(): Promise<void> }>;
  close(): Promise<void>;
}

const log = new Logger('SiteRender');

export class PageRenderer {
  private browser: BrowserLike | null = null;
  private opening: Promise<BrowserLike | null> | null = null;
  /** Why rendering is not possible, shown once on the screen. */
  problem: string | null = null;

  /** Several pages ask at the same time: the browser is started once. */
  private open(): Promise<BrowserLike | null> {
    this.opening ??= this.start();
    return this.opening;
  }

  private async start(): Promise<BrowserLike | null> {
    if (process.env.SITE_RENDER === 'off') {
      this.problem = 'Opening pages in a browser is turned off (SITE_RENDER=off).';
      return null;
    }
    let chromium: { launch(options: Record<string, unknown>): Promise<BrowserLike> };
    try {
      // A variable name, so the API still builds when the package is not installed.
      const name = 'playwright-core';
      chromium = ((await import(name)) as { chromium: typeof chromium }).chromium;
    } catch {
      this.problem = 'The browser helper is not installed. In the api folder run: npm install playwright-core';
      return null;
    }
    const tries: Record<string, unknown>[] = process.env.SITE_BROWSER_PATH
      ? [{ executablePath: process.env.SITE_BROWSER_PATH }]
      : [{ channel: 'chrome' }, { channel: 'msedge' }];
    for (const option of tries) {
      try {
        this.browser = await chromium.launch({ headless: true, ...option });
        return this.browser;
      } catch (error) {
        log.warn(`Browser did not start: ${error instanceof Error ? error.message.slice(0, 120) : ''}`);
      }
    }
    this.problem = 'Chrome or Edge could not be opened on this computer.';
    return null;
  }

  /** The page's HTML after its JavaScript ran, or null. */
  async render(url: string): Promise<string | null> {
    const browser = await this.open();
    if (!browser) return null;
    const context = await browser.newContext({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', javaScriptEnabled: true });
    try {
      const page = await context.newPage();
      // Every request of the page is checked too: pictures, fonts and videos are skipped (faster),
      // and nothing inside this computer or network can be opened.
      await page.route('**/*', async (route) => {
        const request = route.request();
        if (['image', 'media', 'font'].includes(request.resourceType())) return route.abort();
        let target: URL;
        try {
          target = new URL(request.url());
        } catch {
          return route.abort();
        }
        if (target.protocol === 'data:' || target.protocol === 'blob:') return route.continue();
        if ((target.protocol !== 'https:' && target.protocol !== 'http:') || !(await safeHost(target))) return route.abort();
        return route.continue();
      });
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25_000 });
      await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
      // Long pages load more text while scrolling.
      await page.evaluate('window.scrollTo(0, document.body.scrollHeight)').catch(() => undefined);
      await page.waitForTimeout(1200);
      return await page.content();
    } catch (error) {
      log.warn(`Render failed for ${url}: ${error instanceof Error ? error.message.slice(0, 120) : ''}`);
      return null;
    } finally {
      await context.close().catch(() => undefined);
    }
  }

  async close() {
    await this.browser?.close().catch(() => undefined);
    this.browser = null;
    this.opening = null;
  }
}
