// Fixes web/src/app/pages/chat.page.ts for Phase 12 (keeps your widget/embed code) and tells setup-phase12.js to leave that file alone.
// Save in C:\Projects\dmw-sales-bot and run: node fix-phase12-chat.js   (then: node setup-phase12.js)
const fs = require('fs');
const path = require('path');
const chat = path.join(__dirname, 'web', 'src', 'app', 'pages', 'chat.page.ts');
const setup = path.join(__dirname, 'setup-phase12.js');
if (!fs.existsSync(chat) || !fs.existsSync(setup)) { console.error('Stopped: run this in C:\\Projects\\dmw-sales-bot'); process.exit(1); }
const raw = fs.readFileSync(chat, 'utf8');
const crlf = raw.includes('\r\n');
let t = raw.replace(/\r\n/g, '\n');
const edits = [
  ['</span>Digital Maker World@if (embed)', '</span>{{ brandName() }}@if (embed)'],
  ["  readonly embed = this.query.get('embed') === '1';\n",
   "  readonly embed = this.query.get('embed') === '1';\n  /** Phase 12: /chat?brand=... opens the chat of that brand. Each brand keeps its own chat in this browser. */\n  private readonly brand = (this.query.get('brand') ?? '').match(/^[0-9a-f-]{36}$/i)?.[0];\n  private readonly storeKey = this.brand ? `${STORE_KEY}:${this.brand}` : STORE_KEY;\n"],
  ["  readonly busy = signal(false);\n", "  readonly busy = signal(false);\n  /** Phase 12: the brand of this chat, shown in the header. */\n  readonly brandName = signal('Digital Maker World');\n"],
  ['saved = localStorage.getItem(STORE_KEY);', 'saved = localStorage.getItem(this.storeKey);'],
  ["{ source: this.source }).subscribe", "{ source: this.source, brand: this.brand }).subscribe"],
  ['localStorage.setItem(STORE_KEY, token);', 'localStorage.setItem(this.storeKey, token);'],
  ['localStorage.removeItem(STORE_KEY);', 'localStorage.removeItem(this.storeKey);'],
  ["    this.load();\n    this.shareArtwork();\n",
   "    this.load();\n    this.http.get<{ name: string }>('/api/public/chat/brand', { headers: this.headers() }).subscribe({ next: ({ name }) => this.brandName.set(name), error: () => undefined });\n    this.shareArtwork();\n"],
];
if (t.includes('brandName')) console.log('chat.page.ts already has the Phase 12 changes.');
else {
  for (const [a, b] of edits) {
    const i = t.indexOf(a);
    if (i < 0 || t.indexOf(a, i + 1) >= 0) { console.error('Stopped, nothing changed. Could not place: ' + a.slice(0, 60)); process.exit(1); }
    t = t.replace(a, () => b);
  }
  fs.copyFileSync(chat, chat + '.before-phase12');
  fs.writeFileSync(chat, crlf ? t.replace(/\n/g, '\r\n') : t);
  console.log('OK  chat.page.ts updated (copy: chat.page.ts.before-phase12)');
}
let s = fs.readFileSync(setup, 'utf8');
const marker = "if (item.skip) {";
if (s.includes("item.f.endsWith('chat.page.ts')")) console.log('setup-phase12.js already skips chat.page.ts.');
else if (!s.includes(marker)) { console.error('Could not patch setup-phase12.js'); process.exit(1); }
else {
  s = s.replace(marker, "if (item.skip || item.f.endsWith('chat.page.ts')) {");
  fs.writeFileSync(setup, s);
  console.log('OK  setup-phase12.js will keep chat.page.ts as it is now');
}
console.log('Now run: node setup-phase12.js');