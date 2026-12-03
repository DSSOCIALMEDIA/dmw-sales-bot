import { budgetOf, cleanList, countriesIn, defaultDraft, hasWord, isRequest, RawPost, scorePost } from './prospect-rules';

const now = Date.UTC(2026, 11, 2, 12);
const post = (over: Partial<RawPost>): RawPost => ({
  source: 'REDDIT',
  external_id: 'x',
  author: 'jane',
  author_url: null,
  title: null,
  text: '',
  url: 'https://www.reddit.com/r/x/1',
  community: 'r/HungryArtists',
  posted_at: new Date(now - 3 * 3_600_000),
  ...over,
});
const art = { keywords: ['portrait', 'pet portrait', 'illustration'], exclude: ['nsfw', 'free'], countries: ['GB'], min_score: 40, hiring_communities: ['HungryArtists'] };

describe('Interested People rules', () => {
  it('finds a buyer in a hiring room and scores budget and country', () => {
    const scored = scorePost(post({ title: '[Hiring] Pet portrait of my dog, UK, £80-120', text: 'Comment below with your portfolio.' }), art, now);
    expect(scored).not.toBeNull();
    expect(scored?.matched).toEqual(['portrait', 'pet portrait']);
    expect(scored?.countries).toEqual(['GB']);
    expect(scored?.budget_text).toBe('£80 - £120');
    expect(scored?.score).toBeGreaterThanOrEqual(90);
  });

  it('skips sellers, closed jobs and excluded words', () => {
    expect(scorePost(post({ title: '[For Hire] Portraits from $30', text: 'commissions open' }), art, now)).toBeNull();
    expect(scorePost(post({ title: '[Hiring] portrait', flair: 'Position Filled' }), art, now)).toBeNull();
    expect(scorePost(post({ title: '[Hiring] free portrait for exposure' }), art, now)).toBeNull();
    expect(scorePost(post({ title: 'Look at my new portrait!' }), art, now)).toBeNull();
  });

  it('needs a word of the brand', () => {
    expect(scorePost(post({ title: '[Hiring] Shopify developer, $500' }), art, now)).toBeNull();
  });

  it('finds requests outside hiring rooms by the way people ask', () => {
    const bluesky = post({ source: 'BLUESKY', community: 'search: looking for an artist', text: 'Looking for an artist to do a portrait of my parents for their anniversary!' });
    expect(isRequest(bluesky)).toBe(true);
    expect(scorePost(bluesky, art, now)?.matched).toEqual(['portrait']);
  });

  it('drops old posts', () => {
    expect(scorePost(post({ title: '[Hiring] portrait $50', posted_at: new Date(now - 10 * 86_400_000) }), art, now)).toBeNull();
  });

  it('reads budgets and countries', () => {
    expect(budgetOf('budget is 300 USD').text).toBe('$300');
    expect(budgetOf('around $1.5k').min).toBe(1500);
    expect(budgetOf('no money talk').min).toBeNull();
    expect(countriesIn('US only please')).toEqual(['US']);
    expect(countriesIn('I live in Dubai')).toEqual(['AE']);
    expect(countriesIn('a business idea')).toEqual([]);
  });

  it('matches whole words and plurals', () => {
    expect(hasWord('two portraits please', 'portrait')).toBe(true);
    expect(hasWord('a portraiture class', 'portrait')).toBe(false);
    expect(hasWord('need a landing page', 'landing page')).toBe(true);
  });

  it('finds several-word keywords in any order and skips artists looking for work', () => {
    expect(hasWord('A portrait of my cat, digital is fine', 'digital portrait')).toBe(true);
    expect(hasWord('A portrait of my cat', 'digital portrait')).toBe(false);
    expect(isRequest(post({ source: 'BLUESKY', text: 'Hi! I am looking for commissions, portraits from $20' }))).toBe(false);
    expect(isRequest(post({ source: 'BLUESKY', text: 'comms open! boosts appreciated' }))).toBe(false);
  });

  it('cleans lists and gives a first draft', () => {
    expect(cleanList(' logo, Logo ,\n website ,,')).toEqual(['logo', 'website']);
    expect(defaultDraft({ name: 'DMW', sells: 'ART' }, []).subreddits).toContain('HungryArtists');
    expect(defaultDraft({ name: 'Designing Solution', sells: 'GOODS' }, []).keywords).toContain('website');
    expect(defaultDraft({ name: 'Noor', sells: 'GOODS' }, ['Rosemary Hair Oil']).keywords).toContain('rosemary');
  });
});
