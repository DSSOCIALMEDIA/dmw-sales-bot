import { Component, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatSnackBar } from '@angular/material/snack-bar';
import { errorText } from '../../core/auth';
import { ArtType, RateCard, TierPrices } from '../../core/models';
import { SettingsApi, toKey } from '../../core/settings-api';
import { VersionHistory } from './version-history';

@Component({
  selector: 'app-rate-card-tab',
  imports: [FormsModule, VersionHistory],
  template: `
    @if (card(); as c) {
      <form class="stack" (input)="dirty.set(true)" (change)="dirty.set(true)" (ngSubmit)="publish()">
        @if (exampleData()) {
          <div class="alert alert-warning">
            <span class="icon" aria-hidden="true">warning</span>
            These are example prices. Enter your real prices before the bot goes live.
          </div>
        }

        <section class="card">
          <div class="card-header">
            <div>
              <h2>Base prices</h2>
              <p>Price of one headshot, with one character, by tier.</p>
            </div>
            <div class="row">
              <span class="chip">Live v{{ version() }}</span>
              <button class="btn btn-secondary" type="button" (click)="addType(c)">
                <span class="icon" aria-hidden="true">add</span>Add art type
              </button>
            </div>
          </div>
          <div class="table-wrap">
            <table class="table">
              <thead>
                <tr>
                  <th>Art type</th>
                  <th>Days</th>
                  @for (code of c.currencies; track code) {
                    @for (tier of tiers; track tier; let first = $first) {
                      <th [class.group-start]="first">{{ code }} {{ tier }}</th>
                    }
                  }
                  <th><span class="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                @for (type of c.art_types; track $index; let i = $index) {
                  <tr>
                    <td><input class="input input-name" [name]="'label' + i" aria-label="Art type name" required [(ngModel)]="type.label" /></td>
                    <td><input class="input input-number" type="number" min="1" [name]="'days' + i" aria-label="Production days" [(ngModel)]="type.production_days" /></td>
                    @for (code of c.currencies; track code) {
                      @for (tier of tiers; track tier; let first = $first) {
                        <td [class.group-start]="first">
                          <input class="input input-number" type="number" min="0" [name]="type.key + code + tier + i" [attr.aria-label]="type.label + ' ' + code + ' ' + tier" [(ngModel)]="type.prices[code][tier]" />
                        </td>
                      }
                    }
                    <td>
                      <button class="btn btn-ghost btn-icon" type="button" [attr.aria-label]="'Remove ' + type.label" [disabled]="c.art_types.length === 1" (click)="removeType(c, i)">
                        <span class="icon" aria-hidden="true">delete</span>
                      </button>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </section>

        <section class="card">
          <div class="card-header"><h2>Price rules</h2></div>
          <div class="card-body stack">
            <div>
              <p class="field-label">Framing multiplier</p>
              <div class="form-grid">
                <label class="field"><span>Headshot</span><input class="input" type="number" step="0.1" name="headshot" [(ngModel)]="c.framing.headshot" /></label>
                <label class="field"><span>Half body</span><input class="input" type="number" step="0.1" name="half" [(ngModel)]="c.framing.half_body" /></label>
                <label class="field"><span>Full body</span><input class="input" type="number" step="0.1" name="full" [(ngModel)]="c.framing.full_body" /></label>
              </div>
            </div>
            <div>
              <p class="field-label">Add-ons (percent)</p>
              <div class="form-grid">
                <label class="field"><span>Each extra character</span><input class="input" type="number" name="extra" [(ngModel)]="c.extra_character_percent" /></label>
                <label class="field"><span>Simple background</span><input class="input" type="number" name="bgSimple" [(ngModel)]="c.background_percent.simple" /></label>
                <label class="field"><span>Detailed background</span><input class="input" type="number" name="bgDetailed" [(ngModel)]="c.background_percent.detailed" /></label>
                <label class="field"><span>Source file</span><input class="input" type="number" name="source" [(ngModel)]="c.source_file_percent" /></label>
                <label class="field"><span>Commercial license from</span><input class="input" type="number" name="comMin" [(ngModel)]="c.commercial_license_percent.min" /></label>
                <label class="field"><span>Commercial license to</span><input class="input" type="number" name="comMax" [(ngModel)]="c.commercial_license_percent.max" /></label>
                <label class="field"><span>Rush from</span><input class="input" type="number" name="rushMin" [(ngModel)]="c.rush_percent.min" /></label>
                <label class="field"><span>Rush to</span><input class="input" type="number" name="rushMax" [(ngModel)]="c.rush_percent.max" /></label>
              </div>
            </div>
            <div>
              <p class="field-label">Quote rules</p>
              <div class="form-grid">
                <label class="field"><span>Partner client discount (percent)</span><input class="input" type="number" name="partner" [(ngModel)]="c.partner_affiliate_percent" /></label>
                <label class="field"><span>Quote valid for (hours)</span><input class="input" type="number" name="valid" [(ngModel)]="c.quote_valid_hours" /></label>
                <label class="field">
                  <span>Default currency</span>
                  <select class="input" name="currency" [(ngModel)]="c.default_currency">
                    @for (code of c.currencies; track code) { <option [value]="code">{{ code }}</option> }
                  </select>
                </label>
              </div>
            </div>
          </div>
        </section>

        @if (errors().length) {
          <div class="alert alert-danger" role="alert">
            <span class="icon" aria-hidden="true">error</span>
            <div>Could not publish:<ul>@for (text of errors(); track text) { <li>{{ text }}</li> }</ul></div>
          </div>
        }

        <div class="publish-bar">
          <input class="input" name="note" placeholder="What changed? (optional)" aria-label="Change note" [(ngModel)]="note" />
          <button class="btn btn-primary" type="submit" [disabled]="!dirty() || busy()">
            {{ busy() ? 'Publishing...' : 'Publish new version' }}
          </button>
        </div>
      </form>
      <app-version-history kind="rate-card" [current]="version()" (restored)="load()" />
    } @else {
      <div class="stack"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div>
    }
  `,
})
export class RateCardTab implements OnInit {
  private readonly api = inject(SettingsApi);
  private readonly toast = inject(MatSnackBar);
  readonly tiers: (keyof TierPrices)[] = ['basic', 'standard', 'premium'];
  readonly card = signal<RateCard | null>(null);
  readonly version = signal(0);
  readonly exampleData = signal(false);
  readonly dirty = signal(false);
  readonly busy = signal(false);
  readonly errors = signal<string[]>([]);
  note = '';

  ngOnInit() {
    this.load();
  }

  load() {
    this.api.active<RateCard>('rate-card').subscribe({
      next: (row) => {
        this.card.set(row.data);
        this.version.set(row.version);
        this.exampleData.set(row.version === 1);
        this.dirty.set(false);
        this.errors.set([]);
        this.note = '';
      },
      error: (error) => this.errors.set(errorText(error)),
    });
  }

  addType(card: RateCard) {
    const prices = Object.fromEntries(
      card.currencies.map((code) => [code, { basic: 0, standard: 0, premium: 0 }]),
    );
    const type: ArtType = { key: '', label: '', production_days: 7, prices };
    card.art_types = [...card.art_types, type];
    this.dirty.set(true);
  }

  removeType(card: RateCard, index: number) {
    card.art_types = card.art_types.filter((_, i) => i !== index);
    this.dirty.set(true);
  }

  publish() {
    const card = this.card();
    if (!card) return;
    card.art_types.forEach((type) => (type.key ||= toKey(type.label)));
    this.busy.set(true);
    this.errors.set([]);
    this.api.publish('rate-card', this.version(), card, this.note).subscribe({
      next: (row) => {
        this.toast.open(`Rate card v${row.version} is live`);
        this.busy.set(false);
        this.load();
      },
      error: (error) => {
        this.errors.set(errorText(error));
        this.busy.set(false);
      },
    });
  }
}
