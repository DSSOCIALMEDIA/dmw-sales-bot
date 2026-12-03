import { WIDGET_JS } from './widget-script';
import { artworkAllowed, artworkMessage, artworkSchema, cleanTitle, widgetOrigins } from './widget';
import { chatFrameAncestors, cspDirectives } from '../common/security-headers';

describe('widgetOrigins', () => {
  it('keeps https shop addresses, trims paths and drops the rest', () => {
    expect(widgetOrigins(' https://digitalmaker.world/some/page , https://shop.myshopify.com,ftp://x.com,not a url,')).toEqual(['https://digitalmaker.world', 'https://shop.myshopify.com']);
  });

  it('allows http only for localhost, and ignores duplicates', () => {
    expect(widgetOrigins('http://localhost:4200,http://example.com,http://localhost:4200')).toEqual(['http://localhost:4200']);
  });

  it('is empty when nothing is set', () => {
    expect(widgetOrigins('')).toEqual([]);
  });
});

describe('frame rules for the chat page', () => {
  it('blocks framing when no shop is listed', () => {
    expect(chatFrameAncestors([])).toEqual(["'none'"]);
  });

  it('allows this site and the listed shops only', () => {
    expect(chatFrameAncestors(['https://digitalmaker.world'])).toEqual(["'self'", 'https://digitalmaker.world']);
    expect(cspDirectives(["'none'"]).frameAncestors).toEqual(["'none'"]);
  });
});

describe('Order similar', () => {
  it('cleans the title: no control characters, one line, at most 120 characters', () => {
    expect(cleanTitle('  Dragon\n\tportrait\u0000  ')).toBe('Dragon portrait');
    expect(cleanTitle('a'.repeat(300))).toHaveLength(120);
  });

  it('accepts a title and a web link, and rejects anything else', () => {
    expect(artworkSchema.safeParse({ title: 'Cat portrait', url: 'https://digitalmaker.world/products/cat' }).success).toBe(true);
    expect(artworkSchema.safeParse({ title: '   ', url: 'https://digitalmaker.world/p' }).success).toBe(false);
    expect(artworkSchema.safeParse({ title: 'Cat', url: 'javascript:alert(1)' }).success).toBe(false);
    expect(artworkSchema.safeParse({ title: 'Cat', url: 'https://x.com/' + 'a'.repeat(400) }).success).toBe(false);
  });

  it('only takes pieces from the listed shops when a list is set', () => {
    const shops = ['https://digitalmaker.world'];
    expect(artworkAllowed('https://digitalmaker.world/products/cat', shops)).toBe(true);
    expect(artworkAllowed('https://evil.example/products/cat', shops)).toBe(false);
    expect(artworkAllowed('https://digitalmaker.world.evil.example/x', shops)).toBe(false);
    expect(artworkAllowed('https://anything.example/x', [])).toBe(true);
  });

  it('writes the message the client "says"', () => {
    expect(artworkMessage('Cat portrait', 'https://digitalmaker.world/products/cat')).toBe('I would like a custom piece similar to "Cat portrait" from your shop: https://digitalmaker.world/products/cat');
  });
});

describe('widget.js', () => {
  it('is valid JavaScript', () => {
    expect(() => new Function(WIDGET_JS)).not.toThrow();
  });

  it('listens only to its own chat address and uses no storage, cookies or network calls of its own', () => {
    expect(WIDGET_JS).toContain('event.origin === base');
    expect(WIDGET_JS).not.toMatch(/localStorage|sessionStorage|document\.cookie|fetch\(|XMLHttpRequest|innerHTML|eval\(/);
  });

  it('supports the Order similar buttons', () => {
    expect(WIDGET_JS).toContain('data-dmw-order-similar');
    expect(WIDGET_JS).toContain('window.DMWChat');
  });
});
