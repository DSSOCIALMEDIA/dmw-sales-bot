import { Routes } from '@angular/router';
import { roleAllowed, signedIn, signedOut } from './core/auth';
import { BUILT_PAGES, NAV_ITEMS } from './core/nav';
import { LoginPage } from './pages/login.page';
import { PortalPage } from './pages/portal.page';
import { PlannedPage } from './pages/planned.page';
import { Shell } from './layout/shell';
import { InboxPage } from './pages/inbox.page';
import { ChatPage } from './pages/chat.page';
import { HandoversPage } from './pages/handovers.page';
import { KnowledgePage } from './pages/knowledge.page';
import { LeadDetailPage } from './pages/lead-detail.page';
import { PipelinePage } from './pages/pipeline.page';
import { LeadsPage } from './pages/leads.page';
import { OrderFormPage } from './pages/order-form.page';
import { FollowupsPage } from './pages/followups.page';
import { PayPage } from './pages/pay.page';
import { QuotesPaymentsPage } from './pages/quotes-payments.page';
import { QcPage } from './pages/qc.page';
import { OrderPage } from './pages/order.page';
import { TrainingPage } from './pages/training.page';
import { AnalyticsPage } from './pages/analytics.page';
import { GrowthPage } from './pages/growth.page';
import { CampaignsPage } from './pages/campaigns.page';
import { BrandsPage } from './pages/brands.page';
import { OrdersPage } from './pages/orders.page';
import { ProductsPage } from './pages/products.page';
import { AudiencePage } from './pages/audience.page';
import { ProspectsPage } from './pages/prospects.page';


const SALES_ROLES = ['SUPER_ADMIN', 'SELLER'];

const plannedPages = NAV_ITEMS.filter((item) => !BUILT_PAGES.includes(item.path)).map((item) => ({
  path: item.path,
  component: PlannedPage,
  canMatch: [roleAllowed],
  data: { roles: item.roles, item },
  title: `${item.label} | DMW Sales Agent`,
}));

export const routes: Routes = [
  { path: 'login', component: LoginPage, canMatch: [signedOut], title: 'Sign in | DMW Sales Agent' },
  { path: 'chat', component: ChatPage, title: 'Chat | Digital Maker World' },
  { path: 'request', loadComponent: () => import('./pages/request.page').then((m) => m.RequestPage), title: 'Post your request' },
  { path: 'order', component: OrderFormPage, title: 'Order custom artwork | Digital Maker World' },
  { path: 'pay/:token', component: PayPage, title: 'Your quote | Digital Maker World' },
  {
    path: 'portal',
    component: PortalPage,
    canMatch: [signedIn, roleAllowed],
    data: { roles: ['CLIENT'] },
    title: 'Client portal | DMW',
  },
  {
    path: '',
    component: Shell,
    canMatch: [signedIn],
    children: [
      ...plannedPages,
      { path: 'inbox', component: InboxPage, canMatch: [roleAllowed], data: { roles: SALES_ROLES }, title: 'Inbox | DMW Sales Agent' },
      { path: 'inbox/:id', component: InboxPage, canMatch: [roleAllowed], data: { roles: SALES_ROLES }, title: 'Inbox | DMW Sales Agent' },
      { path: 'pipeline', component: PipelinePage, canMatch: [roleAllowed], data: { roles: ['SUPER_ADMIN', 'SELLER', 'PM'] }, title: 'Pipeline | DMW Sales Agent' },
      { path: 'quotes-payments', component: QuotesPaymentsPage, canMatch: [roleAllowed], data: { roles: ['SUPER_ADMIN', 'FINANCE', 'SELLER'] }, title: 'Quotes and Payments | DMW Sales Agent' },
      { path: 'follow-ups', component: FollowupsPage, canMatch: [roleAllowed], data: { roles: ['SUPER_ADMIN', 'SELLER'] }, title: 'Follow-ups | DMW Sales Agent' },
      { path: 'qc', component: QcPage, canMatch: [roleAllowed], data: { roles: ['SUPER_ADMIN', 'PM', 'ARTIST'] }, title: 'QC | DMW Sales Agent' },
      { path: 'qc/:id', component: OrderPage, canMatch: [roleAllowed], data: { roles: ['SUPER_ADMIN', 'PM', 'ARTIST'] }, title: 'Order | DMW Sales Agent' },
      { path: 'bot-training', component: TrainingPage, canMatch: [roleAllowed], data: { roles: ['SUPER_ADMIN', 'SELLER'] }, title: 'Bot Training | DMW Sales Agent' },
      { path: 'growth', component: GrowthPage, canMatch: [roleAllowed], data: { roles: ['SUPER_ADMIN', 'SELLER'] }, title: 'Growth | DMW Sales Agent' },
      { path: 'campaigns', component: CampaignsPage, canMatch: [roleAllowed], data: { roles: ['SUPER_ADMIN', 'SELLER'] }, title: 'Campaigns | DMW Sales Agent' },
      { path: 'orders', component: OrdersPage, canMatch: [roleAllowed], data: { roles: ['SUPER_ADMIN', 'SELLER', 'FINANCE'] }, title: 'Orders | DMW Sales Agent' },
      { path: 'products', component: ProductsPage, canMatch: [roleAllowed], data: { roles: ['SUPER_ADMIN', 'SELLER'] }, title: 'Products | DMW Sales Agent' },
      { path: 'interested-people', component: ProspectsPage, canMatch: [roleAllowed], data: { roles: ['SUPER_ADMIN', 'SELLER'] }, title: 'Interested People | DMW Sales Agent' },
      { path: 'audience', component: AudiencePage, canMatch: [roleAllowed], data: { roles: ['SUPER_ADMIN', 'SELLER'] }, title: 'Audience | DMW Sales Agent' },
      { path: 'brands', component: BrandsPage, canMatch: [roleAllowed], data: { roles: ['SUPER_ADMIN'] }, title: 'Brands | DMW Sales Agent' },
      { path: 'analytics', component: AnalyticsPage, canMatch: [roleAllowed], data: { roles: ['SUPER_ADMIN'] }, title: 'Analytics | DMW Sales Agent' },
      { path: 'handovers', component: HandoversPage, canMatch: [roleAllowed], data: { roles: SALES_ROLES }, title: 'Handovers | DMW Sales Agent' },
      { path: 'platforms', loadComponent: () => import('./pages/platforms-hub.page').then((m) => m.PlatformsHubPage), canMatch: [roleAllowed], data: { roles: ['SUPER_ADMIN', 'SELLER'] }, title: 'Platforms | DMW Sales Agent' },
      { path: 'listings', loadComponent: () => import('./pages/listings.page').then((m) => m.ListingsPage), canMatch: [roleAllowed], data: { roles: ['SUPER_ADMIN', 'SELLER'] }, title: 'Listings | DMW Sales Agent' },
      { path: 'client-requests', loadComponent: () => import('./pages/client-requests.page').then((m) => m.ClientRequestsPage), canMatch: [roleAllowed], data: { roles: ['SUPER_ADMIN', 'SELLER'] }, title: 'Client requests | DMW Sales Agent' },
      { path: 'website-brain', loadComponent: () => import('./pages/website-brain.page').then((m) => m.WebsiteBrainPage), canMatch: [roleAllowed], data: { roles: ['SUPER_ADMIN', 'SELLER'] }, title: 'Website Brain | DMW Sales Agent' },
      { path: 'knowledge', component: KnowledgePage, canMatch: [roleAllowed], data: { roles: ['SUPER_ADMIN'] }, title: 'Knowledge Base | DMW Sales Agent' },
      { path: 'leads', component: LeadsPage, canMatch: [roleAllowed], data: { roles: SALES_ROLES }, title: 'Leads | DMW Sales Agent' },
      { path: 'leads/:id', component: LeadDetailPage, canMatch: [roleAllowed], data: { roles: SALES_ROLES }, title: 'Lead | DMW Sales Agent' },
      {
        path: 'settings',
        canMatch: [roleAllowed],
        data: { roles: ['SUPER_ADMIN'] },
        title: 'Settings | DMW Sales Agent',
        loadChildren: () => import('./pages/settings/settings.routes').then((m) => m.SETTINGS_ROUTES),
      },
      { path: '', pathMatch: 'full', component: PlannedPage, canMatch: [roleAllowed], data: {} },
    ],
  },
  { path: '**', redirectTo: '' },
];
