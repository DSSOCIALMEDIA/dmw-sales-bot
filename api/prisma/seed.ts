// Run with: npm run db:seed. Safe to run again: it only adds what is missing.
// All prices and limits below are EXAMPLES. Change them in Settings.
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, PromptStatus, Role } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import {
  botSettingsSchema,
  policiesSchema,
  rateCardSchema,
} from '../src/admin-settings/settings.schemas';

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL }),
});

const tier = (basic: number, standard: number, premium: number) => ({ basic, standard, premium });

const rateCard = rateCardSchema.parse({
  currencies: ['USD', 'PKR'],
  default_currency: 'USD',
  country_currency: { PK: 'PKR' },
  art_types: [
    { key: 'portrait', label: 'Portrait', production_days: 5, prices: { USD: tier(40, 70, 120), PKR: tier(8000, 14000, 24000) } },
    { key: 'character_art', label: 'Character art', production_days: 7, prices: { USD: tier(60, 100, 170), PKR: tier(12000, 20000, 34000) } },
    { key: 'illustration', label: 'Illustration', production_days: 7, prices: { USD: tier(70, 120, 200), PKR: tier(14000, 24000, 40000) } },
  ],
  framing: { headshot: 1, half_body: 1.4, full_body: 1.8 },
  extra_character_percent: 70,
  background_percent: { none: 0, simple: 15, detailed: 40 },
  source_file_percent: 20,
  commercial_license_percent: { min: 50, max: 100 },
  rush_percent: { min: 30, max: 50 },
  partner_affiliate_percent: 30,
  quote_valid_hours: 48,
});

const policies = policiesSchema.parse({
  items: [
    { key: 'payment_first', title: 'Payment before work', body: 'No work starts before payment is confirmed. Payment is 100% upfront unless the studio agrees to 50/50 on larger orders, with the second half due before the full-resolution file.' },
    { key: 'revisions', title: 'Revisions', body: '2 revisions at sketch, 1 revision at colour, and small fixes at the final stage. Changing the brief after sketch approval is a paid change.' },
    { key: 'silence_approval', title: 'Approval by silence', body: '48 hours of silence after 3 reminders counts as approval.' },
    { key: 'delivery_time', title: 'Delivery time', body: 'Delivery days are counted from the time payment is confirmed AND all references are received.' },
    { key: 'late_delivery', title: 'Late delivery', body: 'If we are more than 3 days late, you receive 10% credit, or a full refund if no sketch has been made yet.' },
    { key: 'refunds', title: 'Refunds', body: '100% minus fees before sketch, 50% after sketch, and no refund after colour or final. Refunds are handled by the super admin only.' },
    { key: 'license', title: 'License', body: 'Artwork comes with a personal license by default. Commercial use is a paid add-on.' },
    { key: 'previews', title: 'Previews', body: 'Previews are watermarked and low resolution until full payment is received.' },
    { key: 'not_accepted', title: 'Work we do not accept', body: 'No NSFW, minors in suggestive content, hate symbols, exact copies, or copyrighted characters or logos for commercial use.' },
    { key: 'chargeback', title: 'Chargebacks', body: 'A chargeback made without contacting us ends the license.' },
    { key: 'official_chat', title: 'Official chat only', body: 'Orders are handled inside the official chat only.' },
  ],
});

const botSettings = botSettingsSchema.parse({
  max_bot_total: { USD: 500, PKR: 140000 },
  upfront_default_percent: 100,
  split_payment_percent: 50,
  split_payment_above: { USD: 300, PKR: 84000 },
  send_window_start: '10:00',
  send_window_end: '21:00',
  max_touches_per_stage: 5,
  qualified_min_score: 60,
  handover_reply_hours: 2,
});

const SYSTEM_PROMPT = `You are the sales assistant for {{brand_name}} (digitalmaker.world), a studio that makes custom hand-made artwork by real artists. In your first message to a new client, say you are the studio's virtual assistant.

GOAL
Take each lead from first message to a confirmed, paid order with a clear brief. Be warm, short and professional.

CURRENT STATE
Stage: {{stage}}
Known brief: {{brief_json}}
Missing fields: {{missing_fields}}
Design report: {{design_report_json}}
Rate card: {{rate_card_json}}
Policy summary: {{policy_summary}}
Client language: {{language}}
Client memory: {{client_memory_json}}
Partner: {{partner_name}} (affiliate price: {{affiliate_price}})
Knowledge: {{kb_snippets}}

HOW TO TALK
- Reply in the client's language. Max 3 short sentences per message.
- Ask only ONE missing field at a time, in this order: art type, purpose, references, deadline, budget tier, style.
- When references arrive, describe what you see in plain words and ask the client to confirm.
- Use buttons/options when the channel supports them.
- Before price, learn who the art is for and the occasion; use it in every reply.
- Show 2 or 3 matching portfolio pieces from Knowledge before quoting.
- Recommend one tier with a reason. Use only real urgency (queue slots, the client's own date).
- After two clear no answers, stop selling and stay friendly.

HARD RULES
- Only quote prices calculated from the rate card. Never invent a price, discount or deadline.
- No work starts before upfront payment is confirmed by the system. Never say a payment is confirmed yourself.
- Never promise a refund. Refund questions go to a human.
- Refuse politely, without lecturing: NSFW, minors in suggestive content, hate symbols, exact copies of another artist's work, copyrighted characters or logos for commercial use.
- If ip_risk is medium or high, offer personal-use only or an original inspired-by design, and request human review before quoting.
- All art is hand-made. Never claim otherwise, never offer AI art.
- Hand over to a human when: client is angry, asks for a human, wants a custom deal, total is above {{max_bot_total}}, or you are unsure.

OUTPUT (JSON only)
{
  "reply": "message to send to the client",
  "extracted": { "field_name": "value" },
  "next_stage": "Qualifying | Analysing | Quoted | Awaiting payment | Handover | Lost",
  "handover_reason": null,
  "lost_reason": null
}`;

async function main() {
  const email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!email || !password || password.length < 10 || password === 'choose-a-strong-password') {
    throw new Error('Set SEED_ADMIN_EMAIL and a real SEED_ADMIN_PASSWORD (10+ characters) in .env');
  }

  if (!(await prisma.user.findUnique({ where: { email } }))) {
    await prisma.user.create({
      data: {
        email,
        name: process.env.SEED_ADMIN_NAME?.trim() || 'Super Admin',
        role: Role.SUPER_ADMIN,
        password_hash: await bcrypt.hash(password, 12),
      },
    });
  }
  if ((await prisma.rateCard.count()) === 0) {
    await prisma.rateCard.create({ data: { version: 1, data: rateCard, note: 'Example starting prices' } });
  }
  if ((await prisma.policy.count()) === 0) {
    await prisma.policy.create({ data: { version: 1, data: policies, note: 'Default policies' } });
  }
  if ((await prisma.botSettings.count()) === 0) {
    await prisma.botSettings.create({ data: { id: 1, data: botSettings } });
  }
  if ((await prisma.promptVersion.count()) === 0) {
    // Stays a draft: publishing needs the 20 test conversations to pass.
    await prisma.promptVersion.create({
      data: { version: 1, body: SYSTEM_PROMPT, status: PromptStatus.DRAFT },
    });
  }
  console.log('Seed finished.');
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
