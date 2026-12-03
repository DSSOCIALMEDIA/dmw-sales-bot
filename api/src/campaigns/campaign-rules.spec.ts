import {
  campaignPrompt,
  hasKeyword,
  normaliseKeyword,
  parseCountries,
  parseShopifyProducts,
  parseWebsite,
  pickCampaign,
  pictureType,
  privateAddress,
  publicWebUrl,
  shopifyCurrency,
  shopifyJsonUrl,
  wantsSamples,
} from './campaign-rules';
import { phoneCountry } from './campaigns.service';

describe('Campaign rules', () => {
  it('accepts only public web addresses', () => {
    expect(publicWebUrl('https://digitalmaker.world/collections/portraits')?.hostname).toBe('digitalmaker.world');
    expect(publicWebUrl('http://localhost:3000')).toBeNull();
    expect(publicWebUrl('https://127.0.0.1/x')).toBeNull();
    expect(publicWebUrl('https://192.168.1.5/x')).toBeNull();
    expect(publicWebUrl('ftp://example.com')).toBeNull();
    expect(publicWebUrl('https://user:pass@example.com')).toBeNull();
    expect(publicWebUrl('not a url')).toBeNull();
    expect(privateAddress('10.1.2.3')).toBe(true);
    expect(privateAddress('172.20.0.1')).toBe(true);
    expect(privateAddress('8.8.8.8')).toBe(false);
    expect(privateAddress('::1')).toBe(true);
  });

  it('reads title, description, text and JSON-LD products from a page', () => {
    const html = `<html><head><title>Old title</title>
      <meta property="og:title" content="Custom Portraits &amp; Gifts">
      <meta name="description" content="Hand drawn portraits">
      <meta property="og:image" content="//cdn.shopify.com/a.jpg">
      <script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Product","name":"Pencil Portrait","image":["/img/p.jpg"],"url":"/products/pencil","offers":{"@type":"Offer","price":"45.00","priceCurrency":"gbp"}}]}</script>
      <script>var hidden = "do not read";</script><style>.x{}</style></head>
      <body><nav>Menu</nav><h1>Portraits from your photo</h1><p>Delivered in 5 days.</p></body></html>`;
    const site = parseWebsite(html, 'https://shop.example.com/collections/portraits');
    expect(site.title).toBe('Custom Portraits & Gifts');
    expect(site.description).toBe('Hand drawn portraits');
    expect(site.image).toBe('https://cdn.shopify.com/a.jpg');
    expect(site.text).toContain('Portraits from your photo');
    expect(site.text).toContain('Delivered in 5 days.');
    expect(site.text).not.toContain('do not read');
    expect(site.text).not.toContain('Menu');
    expect(site.products).toEqual([
      { title: 'Pencil Portrait', price: '45.00', currency: 'GBP', url: 'https://shop.example.com/products/pencil', image: 'https://shop.example.com/img/p.jpg' },
    ]);
  });

  it('finds the Shopify product list and reads it', () => {
    expect(shopifyJsonUrl('https://digitalmaker.world/collections/portraits/')).toBe('https://digitalmaker.world/collections/portraits/products.json?limit=30');
    expect(shopifyJsonUrl('https://digitalmaker.world/products/pet-portrait?variant=1')).toBe('https://digitalmaker.world/products/pet-portrait.json');
    expect(shopifyJsonUrl('https://digitalmaker.world/')).toBe('https://digitalmaker.world/products.json?limit=30');
    expect(shopifyCurrency('<script>Shopify.currency = {"active":"GBP","rate":"1.0"};</script>')).toBe('GBP');
    const products = parseShopifyProducts(
      { products: [{ title: 'Pet Portrait', handle: 'pet-portrait', variants: [{ price: '60.00' }, { price: '40.00' }], images: [{ src: '//cdn.shopify.com/pet.jpg' }] }] },
      'https://digitalmaker.world',
      'GBP',
    );
    expect(products).toEqual([{ title: 'Pet Portrait', price: '40', currency: 'GBP', url: 'https://digitalmaker.world/products/pet-portrait', image: 'https://cdn.shopify.com/pet.jpg' }]);
    expect(parseShopifyProducts({ product: { title: 'One', handle: 'one', variants: [] } }, 'https://a.b', null)[0].price).toBeNull();
  });

  it('matches keywords as whole words in any case', () => {
    expect(normaliseKeyword(' portrait! ')).toBe('PORTRAIT');
    expect(normaliseKeyword('a')).toBeNull();
    expect(hasKeyword('I want a Portrait please', 'PORTRAIT')).toBe(true);
    expect(hasKeyword('Comment on a post: PORTRAIT', 'portrait')).toBe(true);
    expect(hasKeyword('portraits are nice', 'PORTRAIT')).toBe(false);
    expect(hasKeyword('pet portrait uk', 'PET PORTRAIT')).toBe(true);
  });

  it('picks a campaign by keyword, then country, then the every-country campaign', () => {
    const at = (day: number) => new Date(2026, 10, day);
    const list = [
      { id: 'uk', countries: ['GB'], keyword: null, active: true, created_at: at(1) },
      { id: 'pets', countries: [], keyword: 'PETS', active: true, created_at: at(2) },
      { id: 'all', countries: [], keyword: null, active: true, created_at: at(3) },
      { id: 'old', countries: ['US'], keyword: 'GIFT', active: false, created_at: at(4) },
    ];
    expect(pickCampaign(list, 'hi PETS', 'GB')).toBe('pets');
    expect(pickCampaign(list, 'hello', 'gb')).toBe('uk');
    expect(pickCampaign(list, 'hello', 'PK')).toBe('all');
    expect(pickCampaign(list, 'GIFT', 'US')).toBe('all');
    expect(pickCampaign(list.slice(0, 2), 'hello', null)).toBeNull();
  });

  it('spots a request for sample work', () => {
    expect(wantsSamples('Can you show me some samples?')).toBe(true);
    expect(wantsSamples('apna kaam dikhao')).toBe(true);
    expect(wantsSamples('Do you have a portfolio')).toBe(true);
    expect(wantsSamples('It is a gift for my mother')).toBe(false);
  });

  it('reads country codes and phone countries', () => {
    expect(parseCountries('uk, us ;pk  xx1 GB')).toEqual(['GB', 'US', 'PK']);
    expect(parseCountries(['ae', 'SA'])).toEqual(['AE', 'SA']);
    expect(phoneCountry('447700900123')).toBe('GB');
    expect(phoneCountry('923001234567')).toBe('PK');
    expect(phoneCountry('15550001111')).toBeNull();
    expect(phoneCountry(null)).toBeNull();
  });

  it('knows picture files by their first bytes', () => {
    expect(pictureType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0]))).toBe('image/jpeg');
    expect(pictureType(Buffer.from('GIF89a'))).toBeNull();
  });

  it('writes the campaign part of the bot instructions', () => {
    const text = campaignPrompt(
      { name: 'UK pets', website_url: 'https://digitalmaker.world/collections/pets', notes: 'Offer free shipping', countries: ['GB'] },
      { title: 'Pet portraits', products: [{ title: 'Pet Portrait', price: '40', currency: 'GBP', url: 'https://digitalmaker.world/products/pet', image: null }], text: 'Hand drawn' },
    );
    expect(text).toContain('CAMPAIGN: UK pets');
    expect(text).toContain('Clients from: GB');
    expect(text).toContain('https://digitalmaker.world/collections/pets');
    expect(text).toContain('Pet Portrait | GBP 40 | https://digitalmaker.world/products/pet');
    expect(text).toContain('Offer free shipping');
    expect(text).not.toMatch(/[\u2013\u2014]/);
  });
});
