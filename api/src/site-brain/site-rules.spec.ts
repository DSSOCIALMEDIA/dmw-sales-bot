import {
  allowedByRobots,
  checkItem,
  cleanText,
  extractLinks,
  guessSection,
  itemDocument,
  needsBrowser,
  normalizeUrl,
  pageBatches,
  pageItem,
  parseMapAnswer,
  parseRobots,
  parseShopifyStore,
  parseSitemap,
  parseWooProducts,
  parseWpPages,
  sameSite,
  skippable,
  toSection,
  unsupportedNumbers,
} from './site-rules';

describe('Website Brain rules', () => {
  it('cleans addresses', () => {
    expect(normalizeUrl('https://Example.com/services/?utm_source=x#top')).toBe('https://example.com/services');
    expect(normalizeUrl('/about/', 'https://example.com/x')).toBe('https://example.com/about');
    expect(normalizeUrl('mailto:a@b.com')).toBeNull();
    expect(sameSite('https://www.designingsol.com/a', 'https://designingsol.com')).toBe(true);
    expect(sameSite('https://facebook.com/x', 'https://designingsol.com')).toBe(false);
    expect(skippable('https://a.com/logo.png')).toBe(true);
    expect(skippable('https://a.com/wp-admin/x')).toBe(true);
    expect(skippable('https://a.com/services/logo-design')).toBe(false);
  });

  it('reads robots.txt for every robot only', () => {
    const robots = parseRobots('User-agent: Googlebot\nDisallow: /g\n\nUser-agent: *\nDisallow: /private\nDisallow: /*?add-to-cart\nSitemap: https://a.com/sm.xml');
    expect(robots.disallow).toEqual(['/private', '/*?add-to-cart']);
    expect(robots.sitemaps).toEqual(['https://a.com/sm.xml']);
    expect(allowedByRobots('https://a.com/private/x', robots.disallow)).toBe(false);
    expect(allowedByRobots('https://a.com/shop?add-to-cart=5', robots.disallow)).toBe(false);
    expect(allowedByRobots('https://a.com/g', robots.disallow)).toBe(true);
  });

  it('reads sitemaps and menu links first', () => {
    expect(parseSitemap('<sitemapindex><sitemap><loc>https://a.com/page-sitemap.xml</loc></sitemap></sitemapindex>')).toEqual({ urls: ['https://a.com/page-sitemap.xml'], isIndex: true });
    expect(parseSitemap('<urlset><url><loc><![CDATA[https://a.com/x?a=1&amp;b=2]]></loc></url></urlset>').urls).toEqual(['https://a.com/x?a=1&b=2']);
    const html = '<body><a href="/blog/post-1">Post</a><nav><a href="/pricing/">Pricing</a><a href="#top">Top</a></nav></body>';
    expect(extractLinks(html, 'https://a.com/')).toEqual(['https://a.com/pricing', 'https://a.com/blog/post-1']);
  });

  it('keeps readable text and drops menus, scripts and cookie boxes', () => {
    const html = '<nav>Home About</nav><script>var x=1</script><h2>Logo Design</h2><p>Custom logo from &pound;49 in 3 days.</p><div class="cookie-banner">We use cookies</div><footer>Copyright</footer>';
    const text = cleanText(html);
    expect(text).toContain('## Logo Design');
    expect(text).toContain('Custom logo from £49 in 3 days.');
    expect(text).not.toMatch(/var x|Copyright|cookies|Home About/);
  });

  it('reads WordPress, WooCommerce and Shopify', () => {
    expect(parseWpPages([{ link: 'https://a.com/about/', title: { rendered: 'About &amp; Team' }, content: { rendered: '<p>Hi</p>' } }])).toEqual([{ url: 'https://a.com/about', title: 'About & Team', html: '<p>Hi</p>' }]);
    const woo = parseWooProducts([{ name: 'Logo Pack', permalink: 'https://a.com/p/logo', prices: { price: '4900', currency_code: 'gbp', currency_minor_unit: 2 }, short_description: '<p>Three ideas</p>' }]);
    expect(woo[0]).toMatchObject({ title: 'Logo Pack', price: '49', currency: 'GBP', description: 'Three ideas' });
    const shop = parseShopifyStore({ products: [{ title: 'Oil', handle: 'oil', variants: [{ price: '1500.00' }, { price: '900.50' }] }] }, 'https://s.com', 'PKR');
    expect(shop[0]).toMatchObject({ price: '900.50', currency: 'PKR', url: 'https://s.com/products/oil' });
  });

  it('never keeps a number that is not on the page', () => {
    expect(unsupportedNumbers('From £1,499 in 7 days', 'Website from £1499.00, ready in 7 days')).toEqual([]);
    expect(unsupportedNumbers('Only £39 today', 'Logo from £49')).toEqual(['39']);
    const page = 'Logo design from £49. Delivery in 3 days. Free revisions.';
    const item = checkItem({ section: 'Pricing', title: 'Logo', summary: 'Logo design. Costs £45 now.', facts: ['From £49', 'Ready in 10 days'], price: '£45', source_url: 'https://a.com', origin: 'ai' }, page);
    expect(item).toMatchObject({ price: null, facts: ['From £49'], summary: 'Logo design.' });
    expect(checkItem({ section: 'Other', title: 'X', summary: 'Call 0300 1234567', facts: [], price: null, source_url: 'https://a.com', origin: 'ai' }, 'nothing')).toBeNull();
  });

  it('guesses sections and builds entries without the AI', () => {
    expect(guessSection('https://a.com/', null)).toBe('About');
    expect(guessSection('https://a.com/pricing-plans', null)).toBe('Pricing');
    expect(guessSection('https://a.com/services/logo-design', null)).toBe('Services');
    expect(guessSection('https://a.com/refund-policy', null)).toBe('Policies');
    expect(toSection('faq')).toBe('FAQ');
    expect(toSection('blog')).toBe('Other');
    const text = '## Pricing\nLogo design from £49 for small businesses and shops.\nWebsites from £499 with hosting for one year included.\nDelivery in 5 working days.';
    const item = pageItem({ url: 'https://a.com/pricing', title: 'Pricing | Designing Sol', text });
    expect(item).toMatchObject({ section: 'Pricing', title: 'Pricing', origin: 'page' });
    expect(item?.facts).toContain('Delivery in 5 working days.');
  });

  it('reads the AI map and drops entries for pages it was not given', () => {
    const items = parseMapAnswer(
      { items: [
        { section: 'services', title: 'Logo', summary: 'Logos', facts: ['x'], price: '', source_url: 'https://a.com/logo/' },
        { section: 'Pricing', title: 'Made up', summary: 'y', facts: [], price: null, source_url: 'https://evil.com/' },
      ] },
      new Set(['https://a.com/logo']),
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ section: 'Services', price: null, source_url: 'https://a.com/logo' });
    expect(() => parseMapAnswer({}, new Set())).toThrow();
  });

  it('makes knowledge documents and small AI batches', () => {
    const doc = itemDocument({ section: 'Pricing', title: 'Logo', summary: 'Logos for shops.', facts: ['From £49'], price: '£49', source_url: 'https://a.com/p' }, 'a.com');
    expect(doc.title).toBe('a.com > Pricing > Logo');
    expect(doc.body).toBe('Logos for shops.\nPrice: £49\n- From £49\nSource: https://a.com/p');
    const pages = Array.from({ length: 7 }, () => ({ text: 'x'.repeat(3000) }));
    expect(pageBatches(pages).map((batch) => batch.length)).toEqual([3, 3, 1]);
  });
});

describe('Website Brain money and browser checks', () => {
  it('checks one digit prices too', () => {
    expect(unsupportedNumbers('logo in 1 hour for £5', 'Logo from £49')).toEqual(['5']);
    expect(unsupportedNumbers('ready in 3 days', 'Logo from £49')).toEqual([]);
    expect(unsupportedNumbers('Only 9 USD', 'nothing')).toEqual(['9']);
    expect(needsBrowser('<div id="root"></div>', 3)).toBe(true);
    expect(needsBrowser('<p>text</p>', 120)).toBe(false);
    expect(needsBrowser('<div id="__next"></div>', 120)).toBe(true);
    expect(needsBrowser('<p>x</p>', 500)).toBe(false);
  });
});

describe('Website Brain money must be money on the page', () => {
  it('does not accept a price from a stray digit', () => {
    expect(unsupportedNumbers('logo for £5', 'Logo from £49. Step 5 of the process.')).toEqual(['5']);
    expect(unsupportedNumbers('Oil is Rs 1,500', 'Price 1500 for 200 ml')).toEqual([]);
    expect(unsupportedNumbers('Oil is PKR 1500', 'Rs. 1,500 only')).toEqual([]);
  });
});
