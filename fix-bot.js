// DMW Sales Bot: login fix + bot "tum se baat" fix + /api page. Save in C:\Projects\dmw-sales-bot and run: node fix-bot.js
const fs = require('fs');
const path = require('path');

const root = __dirname;
const api = path.join(root, 'api');
if (!fs.existsSync(path.join(api, 'package.json'))) {
  console.log('Stopped: put this file in C:\\Projects\\dmw-sales-bot and run it there.');
  process.exit(1);
}

const patches = [
  {
    file: 'api/src/bot/bot.service.ts',
    from: `    const last = await this.prisma.leadMessage.findFirst({ where: { lead_id: lead.id, direction: MessageDirection.IN }, orderBy: { sent_at: 'desc' } });
    // Only a simple "I want a person" or a failed bot can be undone by the client. Angry, refund, legal and IP stay with the team.
    if (['human', 'bot_failed'].includes(open.kind) && WANTS_BOT.test(last?.text ?? '')) {`,
    to: `    // Every client message since the handover counts, so "tum se baat karni hai" followed by "hi" still works.
    const sinceHandover = await this.prisma.leadMessage.findMany({
      where: { lead_id: lead.id, direction: MessageDirection.IN, sent_at: { gte: open.opened_at } },
      orderBy: { sent_at: 'desc' },
      take: 20,
    });
    const wantsBot = sinceHandover.some((message) => WANTS_BOT.test(message.text ?? ''));
    // Only a simple "I want a person" or a failed bot can be undone by the client. Angry, refund, legal and IP stay with the team.
    if (['human', 'bot_failed'].includes(open.kind) && wantsBot) {`,
  },
  {
    file: 'api/src/bot/bot.service.ts',
    from: `await this.handover(lead, 'bot_failed', 'The bot could not answer. Please reply to the client.')`,
    to: `await this.handover(lead, 'bot_failed', \`The bot could not answer (\${message.slice(0, 200)}). Please reply to the client, and check Settings, Bot AI.\`)`,
  },
  {
    file: 'api/src/app.module.ts',
    from: `export const API_BUILD = 8;`,
    to: `export const API_BUILD = 9;

/** http://localhost:3000/api: a simple "running" page instead of 404. */
@Controller()
class RootController {
  @Public()
  @Get()
  root() {
    return { status: 'ok', message: 'DMW Sales Bot API is running. Open the dashboard at http://localhost:4200', health: '/api/health' };
  }
}`,
  },
  {
    file: 'api/src/app.module.ts',
    from: `  controllers: [HealthController],`,
    to: `  controllers: [RootController, HealthController],`,
  },
];

let changed = 0;
for (const patch of patches) {
  const target = path.join(root, patch.file);
  if (!fs.existsSync(target)) { console.log('SKIP  ' + patch.file + ' (file not found)'); continue; }
  const text = fs.readFileSync(target, 'utf8').replace(/\r\n/g, '\n');
  if (text.includes(patch.to)) { console.log('OK    ' + patch.file + ' (already fixed)'); continue; }
  if (!text.includes(patch.from)) { console.log('SKIP  ' + patch.file + ' (code is different, send this to Claude)'); continue; }
  fs.writeFileSync(target, text.replace(patch.from, patch.to));
  console.log('FIXED ' + patch.file);
  changed++;
}
console.log('Code: ' + changed + ' change(s).');

(async () => {
  const need = (name) => require(path.join(api, 'node_modules', name));
  need('dotenv').config({ path: path.join(api, '.env'), quiet: true });
  const email = (process.env.SEED_ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD || '';
  const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!email.includes('@') || password.length < 10) { console.log('Login: skipped. Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD (10+ characters) in api\\.env'); return; }
  if (!url) { console.log('Login: skipped. DATABASE_URL is missing in api\\.env'); return; }
  const bcrypt = need('bcryptjs');
  const { Client } = need('pg');
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 30000 });
  try {
    await client.connect();
    const hash = await bcrypt.hash(password, 12);
    const updated = await client.query(
      'UPDATE users SET password_hash = $1, is_active = true, token_version = token_version + 1, updated_at = now() WHERE lower(email) = $2',
      [hash, email],
    );
    if (updated.rowCount === 0) {
      await client.query(
        `INSERT INTO users (id, name, email, password_hash, role, is_active, token_version, created_at, updated_at)
         VALUES (gen_random_uuid(), $1, $2, $3, 'SUPER_ADMIN', true, 0, now(), now())`,
        [(process.env.SEED_ADMIN_NAME || 'Super Admin').trim(), email, hash],
      );
      console.log('Login: new super admin created for ' + email);
    } else {
      console.log('Login: password updated for ' + email);
    }
  } catch (error) {
    const text = String(error && error.message ? error.message : error).replace(/postgres(ql)?:\/\/\S+/g, '(link hidden)');
    console.log('Login: FAILED: ' + text.slice(0, 200));
  } finally {
    await client.end().catch(() => undefined);
  }
  console.log('Done. Now restart the API: Ctrl + C in the API window, then: npm run start:dev');
})();