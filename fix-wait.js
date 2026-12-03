// DMW Sales Bot: bot answers when Lily (Instagram app) or the team does not reply within 5 minutes.
// Save in C:\Projects\dmw-sales-bot and run: node fix-wait.js
// Changes nothing unless every change fits, so the code is never left half done.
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
  "file": "api/src/bot/bot.service.ts",
  "from": "const MAX_ATTEMPTS = 3;\n",
  "to": "const MAX_ATTEMPTS = 3;\n/** After a person (Instagram app or dashboard) has chatted, the bot waits this long for them before it answers. Bot settings can change it (human_wait_minutes). */\nconst HUMAN_WAIT_MINUTES = 5;\n"
 },
 {
  "file": "api/src/bot/bot.service.ts",
  "from": "        await this.process(job);\n",
  "to": "        const later = await this.process(job);\n        if (later instanceof Date) {\n          // A person may still answer: try again later, and count this as no attempt.\n          await this.prisma.botJob.update({\n            where: { id: job.id },\n            data: { status: WebhookStatus.PENDING, next_attempt_at: later, attempts: { decrement: 1 } },\n          });\n          continue;\n        }\n"
 },
 {
  "file": "api/src/bot/bot.service.ts",
  "from": "options: RunOptions = {}) {\n    if (job.outbound_message_id)",
  "to": "options: RunOptions = {}): Promise<Date | void> {\n    if (job.outbound_message_id)"
 },
 {
  "file": "api/src/bot/bot.service.ts",
  "from": "    if (!BOT_STAGES.includes(lead.stage)) return;\n",
  "to": "    if (!BOT_STAGES.includes(lead.stage)) return;\n    if (!options.promptVersion) {\n      const wait = await this.waitForPerson(lead.id);\n      if (wait === 'person_answered') return;\n      if (wait) return wait;\n    }\n"
 },
 {
  "file": "api/src/bot/bot.service.ts",
  "from": "  private async artTypes(): Promise<ScoreRateType[]> {",
  "to": "  /**\n   * A person (Lily in the Instagram app, or the team in the dashboard) may be talking to this client.\n   * - The person already answered the client's last message: the bot stays quiet.\n   * - The person chatted in the last 24 hours: the bot gives them a few minutes, then answers if they did not.\n   */\n  private async waitForPerson(leadId: string): Promise<Date | 'person_answered' | null> {\n    const [lastClient, lastPerson] = await Promise.all([\n      this.prisma.leadMessage.findFirst({ where: { lead_id: leadId, direction: MessageDirection.IN }, orderBy: { sent_at: 'desc' } }),\n      this.prisma.leadMessage.findFirst({ where: { lead_id: leadId, sender: MessageSender.HUMAN }, orderBy: { sent_at: 'desc' } }),\n    ]);\n    if (!lastClient || !lastPerson) return null;\n    if (lastPerson.sent_at > lastClient.sent_at) return 'person_answered';\n    if (Date.now() - lastPerson.sent_at.getTime() > 24 * 3_600_000) return null;\n    const settings = await this.prisma.botSettings.findUnique({ where: { id: 1 } });\n    const minutes = Number((settings?.data as { human_wait_minutes?: number } | undefined)?.human_wait_minutes ?? HUMAN_WAIT_MINUTES);\n    const due = new Date(lastClient.sent_at.getTime() + Math.max(0, minutes) * 60_000);\n    return due.getTime() > Date.now() ? due : null;\n  }\n\n  private async artTypes(): Promise<ScoreRateType[]> {"
 },
 {
  "file": "api/src/leads/leads.service.ts",
  "from": "            // A human reply pauses the bot until someone hands the chat back.\n            bot_paused: true,\n",
  "to": "            // No pause: if the client writes again and nobody answers within a few minutes, the bot does.\n            // Use the Pause button to keep the bot out of this chat completely.\n"
 },
 {
  "file": "api/src/leads/leads.service.ts",
  "from": "  private async ingestEcho(channel: Channel, event: InboundMessage) {\n    const lead = await this.prisma.lead.findUnique({ where: { channel_handle: { channel, handle: event.from } } });\n    if (!lead) return;\n",
  "to": "  private async ingestEcho(channel: Channel, event: InboundMessage) {\n    // Lily wrote first from the app (outreach): the chat joins the inbox now, so the bot knows a person started it.\n    const lead =\n      (await this.prisma.lead.findUnique({ where: { channel_handle: { channel, handle: event.from } } })) ??\n      (await this.prisma.lead\n        .create({ data: { channel, handle: event.from, language: detectLanguage(event.text), source_tag: `${channel.toLowerCase()}_outreach` } })\n        .catch(() => this.prisma.lead.findUnique({ where: { channel_handle: { channel, handle: event.from } } })));\n    if (!lead) return;\n"
 },
 {
  "file": "api/src/leads/leads.service.ts",
  "from": "        data: { bot_paused: true, last_message_at: event.sent_at, last_message_preview: preview(event.text, event.attachments.length > 0) },\n",
  "to": "        // No pause: the bot gives the person a few minutes and answers the client if they do not.\n        data: { last_message_at: event.sent_at, last_message_preview: preview(event.text, event.attachments.length > 0) },\n"
 },
 {
  "file": "api/src/leads/leads.service.ts",
  "from": "action: 'lead.bot_paused', entityType: 'lead', entityId: lead.id, details: { reason: `A person replied from the",
  "to": "action: 'lead.person_replied', entityType: 'lead', entityId: lead.id, details: { reason: `A person replied from the"
 }
];

const files = {};
let problems = 0;
for (const [index, patch] of patches.entries()) {
  const target = path.join(root, patch.file);
  if (!(patch.file in files)) {
    if (!fs.existsSync(target)) { console.log('MISSING ' + patch.file); problems++; continue; }
    files[patch.file] = fs.readFileSync(target, 'utf8').replace(/\r\n/g, '\n');
  }
  const text = files[patch.file];
  if (text.includes(patch.to)) { console.log('OK      part ' + (index + 1) + ' already done'); continue; }
  const count = text.split(patch.from).length - 1;
  if (count !== 1) { console.log('NO FIT  part ' + (index + 1) + ' in ' + patch.file); problems++; continue; }
  files[patch.file] = text.replace(patch.from, patch.to);
  console.log('READY   part ' + (index + 1));
}
if (problems) {
  console.log('');
  console.log('Stopped: ' + problems + ' part(s) do not fit your code. NOTHING was changed.');
  console.log('Send this screen to Claude, with the files api\\src\\bot\\bot.service.ts and api\\src\\leads\\leads.service.ts.');
  process.exit(1);
}
for (const [name, text] of Object.entries(files)) {
  const target = path.join(root, name);
  fs.copyFileSync(target, target + '.before-wait');
  fs.writeFileSync(target, text);
  console.log('SAVED   ' + name + '  (old copy: ' + path.basename(name) + '.before-wait)');
}

// Chats that were paused only because Lily replied from the app get the bot back.
(async () => {
  const need = (name) => require(path.join(api, 'node_modules', name));
  need('dotenv').config({ path: path.join(api, '.env'), quiet: true });
  const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!url) return console.log('Paused chats: skipped (no DATABASE_URL in api\\.env).');
  const { Client } = need('pg');
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 30000 });
  try {
    await client.connect();
    const result = await client.query(`
      UPDATE leads l SET bot_paused = false
      WHERE l.bot_paused = true
        AND NOT EXISTS (SELECT 1 FROM handovers h WHERE h.lead_id = l.id AND h.closed_at IS NULL
                        AND h.kind NOT IN ('qualified','payment','payment_late','deadline','unsure'))
        AND (SELECT a.details->>'reason' FROM audit_log a
             WHERE a.entity_type = 'lead' AND a.entity_id = l.id::text AND a.action IN ('lead.bot_paused','lead.bot_resumed')
             ORDER BY a.created_at DESC LIMIT 1) LIKE 'A person replied from the%'`);
    console.log('Paused chats: bot switched back on in ' + result.rowCount + ' chat(s) paused by an app reply.');
  } catch (error) {
    console.log('Paused chats: FAILED: ' + String(error && error.message ? error.message : error).replace(/postgres(ql)?:\/\/\S+/g, '(link hidden)').slice(0, 200));
  } finally {
    await client.end().catch(() => undefined);
  }
  console.log('');
  console.log('Done. The API window restarts by itself (watch mode). If not: Ctrl + C, then npm run start:dev in the api folder.');
})();