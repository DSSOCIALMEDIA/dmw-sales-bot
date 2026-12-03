import { RawPost } from './prospect-rules';

/**
 * Phase 15: reads public posts from Reddit, Bluesky and Tumblr. Only public, logged-out data
 * (Bluesky and Tumblr with the keys the admin added). Nothing is posted or sent from here.
 */

const AGENT = 'dmw-sales-bot:interested-people:1.0 (by the shop owner)';
const TIMEOUT = 20_000;

export class SourceError extends Error {}

async function getJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { headers: { 'User-Agent': AGENT, Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(TIMEOUT) });
  } catch (error) {
    throw new SourceError(error instanceof Error && error.name === 'TimeoutError' ? 'did not answer in time' : 'could not be reached');
  }
  if (response.status === 401 || response.status === 403) throw new SourceError(`refused the request (${response.status}). Check the key or try later.`);
  if (response.status === 429) throw new SourceError('asked us to slow down (429). It will try again on the next round.');
  if (!response.ok) throw new SourceError(`answered with error ${response.status}`);
  return response.json();
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------- Reddit ----------

interface RedditChild {
  data: {
    id: string;
    title?: string;
    selftext?: string;
    author?: string;
    permalink?: string;
    subreddit?: string;
    created_utc?: number;
    link_flair_text?: string | null;
    over_18?: boolean;
    removed_by_category?: string | null;
  };
}

function redditPosts(body: unknown): RawPost[] {
  const children = ((body as { data?: { children?: RedditChild[] } })?.data?.children ?? []) as RedditChild[];
  return children
    .map((child) => child.data)
    .filter((post) => post?.id && post.author && post.author !== '[deleted]' && !post.over_18 && !post.removed_by_category)
    .map((post) => ({
      source: 'REDDIT' as const,
      external_id: post.id,
      author: post.author as string,
      author_url: `https://www.reddit.com/user/${encodeURIComponent(post.author as string)}`,
      title: post.title ?? null,
      text: (post.selftext ?? '').slice(0, 4000),
      url: `https://www.reddit.com${post.permalink ?? `/comments/${post.id}`}`,
      community: post.subreddit ? `r/${post.subreddit}` : null,
      posted_at: new Date((post.created_utc ?? 0) * 1000),
      flair: post.link_flair_text ?? null,
    }));
}

/** New posts of one subreddit. Reddit allows only a few logged-out requests a minute, so callers wait between calls. */
export async function redditSubreddit(name: string): Promise<RawPost[]> {
  for (const host of ['https://www.reddit.com', 'https://old.reddit.com']) {
    try {
      return redditPosts(await getJson(`${host}/r/${encodeURIComponent(name)}/new.json?limit=100&raw_json=1`));
    } catch (error) {
      if (host.includes('old')) throw error;
    }
  }
  return [];
}

/** Posts of the last week that contain a phrase, from all of Reddit. */
export async function redditSearch(phrase: string): Promise<RawPost[]> {
  const q = encodeURIComponent(`"${phrase.replace(/"/g, '')}"`);
  return redditPosts(await getJson(`https://www.reddit.com/search.json?q=${q}&sort=new&t=week&limit=50&raw_json=1`));
}

export const REDDIT_PAUSE_MS = 2500;
export { sleep };

// ---------- Bluesky ----------

interface BskyPost {
  uri: string;
  author: { handle: string; displayName?: string };
  record: { text?: string; createdAt?: string };
  indexedAt?: string;
}

let bskySession: { handle: string; token: string; until: number } | null = null;

async function bskyToken(handle: string, password: string): Promise<string> {
  if (bskySession && bskySession.handle === handle && bskySession.until > Date.now()) return bskySession.token;
  let response: Response;
  try {
    response = await fetch('https://bsky.social/xrpc/com.atproto.server.createSession', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': AGENT },
      body: JSON.stringify({ identifier: handle, password }),
      signal: AbortSignal.timeout(TIMEOUT),
    });
  } catch {
    throw new SourceError('could not be reached');
  }
  if (response.status === 401) throw new SourceError('did not accept the handle or app password. Make a new app password in Bluesky, Settings, Privacy and security, App passwords.');
  if (!response.ok) throw new SourceError(`sign-in answered with error ${response.status}`);
  const body = (await response.json()) as { accessJwt?: string };
  if (!body.accessJwt) throw new SourceError('sign-in gave no token');
  // Access tokens last about two hours. A new one is made well before that.
  bskySession = { handle, token: body.accessJwt, until: Date.now() + 60 * 60_000 };
  return body.accessJwt;
}

/** Latest posts with a phrase. With an app password it signs in; without one it tries the public search. */
export async function blueskySearch(phrase: string, login: { handle: string; password: string } | null): Promise<RawPost[]> {
  const q = encodeURIComponent(phrase);
  let body: unknown;
  if (login) {
    const token = await bskyToken(login.handle, login.password);
    body = await getJson(`https://bsky.social/xrpc/app.bsky.feed.searchPosts?q=${q}&sort=latest&limit=50`, { Authorization: `Bearer ${token}` });
  } else {
    try {
      body = await getJson(`https://api.bsky.app/xrpc/app.bsky.feed.searchPosts?q=${q}&sort=latest&limit=50`);
    } catch (error) {
      if (error instanceof SourceError && /refused/.test(error.message)) {
        throw new SourceError('search needs a Bluesky handle and app password. Add them in Settings on this page.');
      }
      throw error;
    }
  }
  const posts = ((body as { posts?: BskyPost[] })?.posts ?? []) as BskyPost[];
  return posts
    .filter((post) => post?.uri && post.author?.handle)
    .map((post) => {
      const rkey = post.uri.split('/').pop() ?? '';
      const text = (post.record?.text ?? '').slice(0, 4000);
      return {
        source: 'BLUESKY' as const,
        external_id: post.uri,
        author: post.author.handle,
        author_url: `https://bsky.app/profile/${post.author.handle}`,
        title: null,
        text,
        url: `https://bsky.app/profile/${post.author.handle}/post/${rkey}`,
        community: `search: ${phrase}`,
        posted_at: new Date(post.record?.createdAt ?? post.indexedAt ?? 0),
      };
    });
}

export function resetBlueskySession() {
  bskySession = null;
}

// ---------- Tumblr ----------

interface TumblrPost {
  id_string?: string;
  id?: number;
  blog_name?: string;
  post_url?: string;
  timestamp?: number;
  title?: string | null;
  summary?: string;
  body?: string;
  caption?: string;
  question?: string;
  answer?: string;
  type?: string;
}

function plain(html: string | undefined): string {
  return (html ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** Latest posts with a tag. Needs a Tumblr API key (the OAuth consumer key of a free Tumblr app). */
export async function tumblrTagged(tag: string, apiKey: string): Promise<RawPost[]> {
  const body = await getJson(`https://api.tumblr.com/v2/tagged?tag=${encodeURIComponent(tag)}&api_key=${encodeURIComponent(apiKey)}&filter=text`);
  const posts = ((body as { response?: TumblrPost[] })?.response ?? []) as TumblrPost[];
  return posts
    .filter((post) => (post.id_string || post.id) && post.blog_name && post.post_url)
    .map((post) => ({
      source: 'TUMBLR' as const,
      external_id: post.id_string ?? String(post.id),
      author: post.blog_name as string,
      author_url: `https://${post.blog_name}.tumblr.com`,
      title: post.title ? plain(post.title) : null,
      text: plain([post.body, post.caption, post.question, post.answer].filter(Boolean).join('\n') || post.summary).slice(0, 4000),
      url: post.post_url as string,
      community: `#${tag}`,
      posted_at: new Date((post.timestamp ?? 0) * 1000),
    }));
}
