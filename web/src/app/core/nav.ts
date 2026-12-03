import { Role } from './models';

export interface NavItem {
  path: string;
  label: string;
  icon: string;
  roles: Role[];
  phase: number;
  summary: string;
}

const S: Role = 'SUPER_ADMIN';

/** One list drives the sidebar, the routes and page access (PDF Section 5). */
export const NAV_ITEMS: NavItem[] = [
  { path: 'inbox', label: 'Inbox', icon: 'inbox', roles: [S, 'SELLER'], phase: 2, summary: 'Every client conversation will arrive here in one place.' },
  { path: 'pipeline', label: 'Pipeline', icon: 'view_kanban', roles: [S, 'SELLER', 'PM'], phase: 3, summary: 'Move each lead through its stages on one board.' },
  { path: 'leads', label: 'Leads', icon: 'group', roles: [S, 'SELLER'], phase: 2, summary: 'Search and edit every lead record.' },
  { path: 'quotes-payments', label: 'Quotes and Payments', icon: 'request_quote', roles: [S, 'FINANCE', 'SELLER'], phase: 5, summary: 'Build quotes and verify payments.' },
  { path: 'follow-ups', label: 'Follow-ups', icon: 'schedule_send', roles: [S, 'SELLER'], phase: 6, summary: 'See scheduled touches and manual tasks.' },
  { path: 'qc', label: 'QC', icon: 'verified', roles: [S, 'PM', 'ARTIST'], phase: 7, summary: 'Check each order through the four quality gates.' },
  { path: 'handovers', label: 'Handovers', icon: 'support_agent', roles: [S, 'SELLER'], phase: 3, summary: 'Chats waiting for a person, sorted by time left.' },
  { path: 'knowledge', label: 'Knowledge Base', icon: 'menu_book', roles: [S], phase: 3, summary: 'Services, FAQs and portfolio the bot can use.' },
  { path: 'bot-training', label: 'Bot Training', icon: 'model_training', roles: [S, 'SELLER'], phase: 8, summary: 'Review replies and run the 20 test conversations.' },
  { path: 'website-brain', label: 'Website Brain', icon: 'travel_explore', roles: [S, 'SELLER'], phase: 17, summary: 'Websites the bot reads, as a map of sections it answers from.' },
  { path: 'campaigns', label: 'Campaigns', icon: 'campaign', roles: [S, 'SELLER'], phase: 10, summary: 'Country, website, keyword and sample pictures for each campaign.' },
  { path: 'orders', label: 'Orders', icon: 'local_shipping', roles: [S, 'SELLER', 'FINANCE'], phase: 13, summary: 'Cash on delivery orders the bot took.' },
  { path: 'products', label: 'Products', icon: 'inventory_2', roles: [S, 'SELLER'], phase: 13, summary: 'Products and prices the bot may offer.' },
  { path: 'client-requests', label: 'Client requests', icon: 'assignment_ind', roles: [S, 'SELLER'], phase: 19, summary: 'What buyers ask for: radar, feeds, the request form and posts added by hand.' },
  { path: 'interested-people', label: 'Request radar', icon: 'person_search', roles: [S, 'SELLER'], phase: 15, summary: 'Reddit, Bluesky and Tumblr search settings for each brand.' },
  { path: 'listings', label: 'Listings', icon: 'sell', roles: [S, 'SELLER'], phase: 19, summary: 'Your offers, with a version for each platform.' },
  { path: 'audience', label: 'Audience', icon: 'groups', roles: [S, 'SELLER'], phase: 14, summary: 'Lists of interested people for Meta ads and follow-up.' },
  { path: 'brands', label: 'Brands', icon: 'storefront', roles: [S], phase: 11, summary: 'Brands and their Instagram accounts and Facebook Pages.' },
  { path: 'platforms', label: 'Platforms', icon: 'hub', roles: [S, 'SELLER'], phase: 18, summary: 'Telegram, mailboxes, LinkedIn, feeds: where clients write and what the bot may do there.' },
  { path: 'growth', label: 'Growth', icon: 'trending_up', roles: [S, 'SELLER'], phase: 9, summary: 'Merch and prints, referrals, occasions and cart reminders.' },
  { path: 'analytics', label: 'Analytics', icon: 'monitoring', roles: [S], phase: 8, summary: 'Weekly sales, quality and delivery numbers.' },
  { path: 'settings', label: 'Settings', icon: 'settings', roles: [S], phase: 1, summary: '' },
];

/** Screens that are built. The rest show a Coming soon page. */
export const BUILT_PAGES = ['inbox', 'pipeline', 'leads', 'quotes-payments', 'follow-ups', 'qc', 'handovers', 'knowledge', 'website-brain', 'platforms', 'listings', 'client-requests', 'bot-training', 'growth', 'campaigns', 'brands', 'orders', 'products', 'interested-people', 'audience', 'analytics', 'settings'];

export function navFor(role: Role | null): NavItem[] {
  return role ? NAV_ITEMS.filter((item) => item.roles.includes(role)) : [];
}

export function firstPageFor(role: Role): string {
  return role === 'CLIENT' ? '/portal' : `/${navFor(role)[0]?.path ?? 'portal'}`;
}
