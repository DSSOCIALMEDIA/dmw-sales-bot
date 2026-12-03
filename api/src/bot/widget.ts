import { z } from 'zod';

/**
 * Website chat widget (PDF section 9: website chat widget, Shopify theme embed).
 *
 * WIDGET_ORIGINS lists the shop pages that may show the chat, for example
 *   WIDGET_ORIGINS=https://digitalmaker.world,https://www.digitalmaker.world,https://yourshop.myshopify.com
 * Empty means no other site may frame the chat (the dashboard-only default).
 */
export function widgetOrigins(raw: string = process.env.WIDGET_ORIGINS ?? ''): string[] {
  const seen = new Set<string>();
  for (const part of raw.split(',')) {
    try {
      const url = new URL(part.trim());
      const local = url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
      if (url.protocol === 'https:' || local) seen.add(url.origin);
    } catch {
      // Not a web address: ignored.
    }
  }
  return [...seen];
}

/** Text from a shop page is shown to staff and read by the AI, so control characters and long text are removed. */
export function cleanTitle(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
}

export const artworkSchema = z.object({
  title: z.string().trim().min(1).max(200).transform(cleanTitle).pipe(z.string().min(1)),
  url: z.url({ protocol: /^https?$/ }).max(300),
});
export type ArtworkInput = z.infer<typeof artworkSchema>;

/** With a list set, the piece must come from one of those shop addresses, so the chat cannot be used to push other links. */
export function artworkAllowed(url: string, origins: string[]): boolean {
  if (!origins.length) return true;
  try {
    return origins.includes(new URL(url).origin);
  } catch {
    return false;
  }
}

/** What the client "says" when they press Order similar. No image is downloaded: the link goes to the team and the bot as text. */
export function artworkMessage(title: string, url: string): string {
  return `I would like a custom piece similar to "${cleanTitle(title)}" from your shop: ${url}`;
}
