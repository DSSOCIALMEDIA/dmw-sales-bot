import { Component } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet, Routes } from '@angular/router';
import { AuditTab } from './audit.tab';
import { BotAiTab } from './bot-ai.tab';
import { BotLimitsTab } from './bot-limits.tab';
import { ChannelsTab } from './channels.tab';
import { PoliciesTab } from './policies.tab';
import { RateCardTab } from './rate-card.tab';
import { UsersTab } from './users.tab';

@Component({
  selector: 'app-settings-page',
  imports: [RouterLink, RouterLinkActive, RouterOutlet],
  template: `
    <div class="page-head">
      <h1>Settings</h1>
      <p>Prices, policies and limits here are the rules the bot must follow.</p>
    </div>
    <div class="stack">
      <nav class="tabs" aria-label="Settings sections">
        @for (tab of tabs; track tab.path) {
          <a class="tab" [routerLink]="tab.path" routerLinkActive="active">
            <span class="icon" aria-hidden="true">{{ tab.icon }}</span>{{ tab.label }}
          </a>
        }
      </nav>
      <router-outlet />
    </div>
  `,
})
export class SettingsPage {
  readonly tabs = [
    { path: 'rate-card', label: 'Rate card', icon: 'sell' },
    { path: 'policies', label: 'Policies', icon: 'gavel' },
    { path: 'bot-limits', label: 'Bot limits', icon: 'tune' },
    { path: 'bot-ai', label: 'Bot AI', icon: 'smart_toy' },
    { path: 'channels', label: 'Channels', icon: 'hub' },
    { path: 'users', label: 'Users and roles', icon: 'manage_accounts' },
    { path: 'audit', label: 'Audit log', icon: 'history' },
  ];
}

export const SETTINGS_ROUTES: Routes = [
  {
    path: '',
    component: SettingsPage,
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'rate-card' },
      { path: 'rate-card', component: RateCardTab },
      { path: 'policies', component: PoliciesTab },
      { path: 'bot-limits', component: BotLimitsTab },
      { path: 'bot-ai', component: BotAiTab },
      { path: 'channels', component: ChannelsTab },
      { path: 'users', component: UsersTab },
      { path: 'audit', component: AuditTab },
    ],
  },
];
