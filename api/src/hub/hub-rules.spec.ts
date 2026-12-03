import {
  bestListing,
  catalogEntry,
  deliveryDays,
  fit,
  isNoise,
  LISTING_LIMITS,
  parseFeed,
  parsePrice,
  plainVersion,
  priceText,
  readMail,
  readTelegramUpdate,
  scoreFeedItem,
  scoreRequest,
  senderAllowed,
  slugify,
  splitText,
  versionIsSafe,
} from './hub-rules';

describe('Platform Hub rules', () => {
  it('keeps LinkedIn to copy and send by hand', () => {
    expect(catalogEntry('linkedin')?.modes).toEqual(['ASSIST', 'OFF']);
    expect(catalogEntry('linkedin')?.note).toMatch(/forbids automation/);
    expect(catalogEntry('linkedin-page')?.kind).toBe('UNAVAILABLE');
    expect(catalogEntry('telegram')?.modes).toContain('AUTO');
    expect(slugify('Telegram DS Bot!')).toBe('telegram-ds-bot');
  });

  it('reads private Telegram messages only', () => {
    const update = { message: { message_id: 7, date: 1764763200, chat: { id: 555, type: 'private' }, from: { first_name: 'Sara', username: 'sara_k' }, text: '/start' } };
    expect(readTelegramUpdate(update)).toMatchObject({ chat_id: '555', user_name: 'Sara', handle: 'sara_k', text: 'Hi', message_id: '7' });
    expect(readTelegramUpdate({ message: { ...update.message, chat: { id: -100, type: 'group' } } })).toBeNull();
    expect(readTelegramUpdate({ edited_message: update.message })).toBeNull();
    expect(readTelegramUpdate({ message: { ...update.message, from: { is_bot: true } } })).toBeNull();
  });

  it('splits long replies at sentence ends', () => {
    const parts = splitText('One sentence here. '.repeat(30), 100);
    expect(parts.every((part) => part.length <= 100)).toBe(true);
    expect(parts.join(' ').replace(/\s+/g, ' ')).toBe('One sentence here. '.repeat(30).trim());
    expect(splitText('short', 100)).toEqual(['short']);
  });

  it('reads Fiverr notification mails into the client words', () => {
    const mail = {
      from_address: 'noreply@e.fiverr.com',
      from_name: 'Fiverr',
      subject: 'You have a new message from sara_k',
      text: 'Hi Tanveer,\nYou have a new message\nHello, can you make a logo for my bakery? Budget $80.\nView message\nhttps://www.fiverr.com/inbox/sara_k\nYou received this email because you are a Fiverr seller.\nUnsubscribe',
      message_id: '<a@b>',
      date: new Date(),
    };
    const read = readMail(mail);
    expect(read).toMatchObject({ client: 'sara_k', platform: 'fiverr', open_url: 'https://www.fiverr.com/inbox/sara_k' });
    expect(read.text).toBe('Hello, can you make a logo for my bakery? Budget $80.');
    const direct = readMail({ ...mail, from_address: 'ali@shop.pk', from_name: 'Ali Khan', subject: 'Website quote', text: 'Need a website.\n\nOn Mon, X wrote:\n> old' });
    expect(direct).toMatchObject({ client: 'Ali Khan', platform: null, text: 'Need a website.' });
    expect(senderAllowed('noreply@e.fiverr.com', 'fiverr.com, behance.net')).toBe(true);
    expect(senderAllowed('a@notfiverr.com', 'fiverr.com')).toBe(false);
    expect(senderAllowed('x@y.com', '')).toBe(true);
    expect(isNoise({ ...mail, subject: 'Your verification code' })).toBe(true);
  });

  it('reads RSS and Atom feeds and scores job posts', () => {
    const rss = `<rss><channel><item><title>Logo design needed for cafe</title><link>https://jobs.example.com/1</link><description><![CDATA[<p>We need a <b>logo</b> for a cafe in London. Budget £150.</p>]]></description><pubDate>${new Date().toUTCString()}</pubDate><guid>job-1</guid></item><item><title>Python developer</title><link>https://jobs.example.com/2</link><description>Backend role</description></item></channel></rss>`;
    const items = parseFeed(rss);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ id: 'job-1', url: 'https://jobs.example.com/1', title: 'Logo design needed for cafe' });
    expect(items[0].text).toBe('We need a logo for a cafe in London. Budget £150.');
    const atom = '<feed><entry><title>Need a mascot</title><link href="https://a.com/x"/><id>x1</id><updated>2026-12-01T10:00:00Z</updated><summary>mascot please</summary></entry></feed>';
    expect(parseFeed(atom)[0]).toMatchObject({ id: 'x1', url: 'https://a.com/x' });
    const rules = { keywords: ['logo', 'branding'], exclude: ['unpaid'], countries: ['GB'], min_score: 40 };
    expect(scoreFeedItem(items[0], rules)).toMatchObject({ matched: ['logo'], budget_text: '£150', countries: ['GB'] });
    expect(scoreFeedItem(items[0], rules)?.score).toBe(85);
    expect(scoreFeedItem(items[1], rules)).toBeNull();
  });
});

describe('Listings rules', () => {
  const listing = {
    title: 'Logo design',
    pitch: 'A custom logo for your small business.',
    description: 'Three ideas, unlimited changes, all files.',
    price: 49,
    price_from: true,
    currency: 'GBP',
    delivery_days: 5,
    included: ['3 concepts', 'Source files'],
    tags: ['logo', 'branding', 'small business'],
    url: 'https://designingsol.com/logo',
  };

  it('reads prices and delivery times', () => {
    expect(parsePrice('From £1,499')).toEqual({ price: 1499, currency: 'GBP', from: true });
    expect(parsePrice('Rs. 2,500')).toEqual({ price: 2500, currency: 'PKR', from: false });
    expect(parsePrice(null)).toEqual({ price: null, currency: null, from: false });
    expect(deliveryDays(['Ready in 5 working days'])).toBe(5);
    expect(deliveryDays(['Takes 2 weeks'])).toBe(14);
    expect(priceText(49, 'GBP', true)).toBe('From £49');
    expect(priceText('1200.5', 'USD')).toBe('$1200.50');
  });

  it('makes versions that fit each platform', () => {
    for (const platform of Object.keys(LISTING_LIMITS)) {
      const version = plainVersion(listing, platform);
      const limits = LISTING_LIMITS[platform];
      expect(version.text.length).toBeLessThanOrEqual(limits.text);
      if (limits.title) expect(version.title.length).toBeLessThanOrEqual(limits.title);
      else expect(version.title).toBe('');
    }
    expect(plainVersion(listing, 'x').text).toContain('From £49');
    expect(plainVersion(listing, 'fiverr').title).toBe('I will make logo design');
    expect(plainVersion(listing, 'instagram').text).toMatch(/#logo #branding #smallbusiness$/);
    expect(fit('word '.repeat(50), 20).length).toBeLessThanOrEqual(20);
  });

  it('refuses an AI version with another price', () => {
    expect(versionIsSafe('Only £49 today', listing)).toBe(true);
    expect(versionIsSafe('Now £39!', listing)).toBe(false);
    expect(versionIsSafe('Message us', { price: null })).toBe(true);
    expect(versionIsSafe('Just $5', { price: null })).toBe(false);
  });

  it('matches requests with listings and scores form requests', () => {
    const listings = [
      { id: 'a', title: 'Website design', tags: ['website', 'wordpress'], category: 'Services', pitch: '' },
      { id: 'b', title: 'Logo design', tags: ['logo', 'branding'], category: 'Services', pitch: '' },
    ];
    expect(bestListing('I need a new logo for my bakery', listings)?.listing.id).toBe('b');
    expect(bestListing('Need a plumber', listings)).toBeNull();
    expect(scoreRequest('Need a logo, budget $100, I am in London', ['logo'], ['GB'])).toMatchObject({ score: 80, budget_text: '$100' });
  });
});
