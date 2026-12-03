// DMW Sales Bot: fixes the database password, sets a new dashboard login password and starts the bot.
// Run in C:\Projects\dmw-sales-bot with: node fix-login.js
// Nothing is sent anywhere. Everything stays on this computer.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execSync, spawn } = require('child_process');

const api = path.join(__dirname, 'api');
const envFile = path.join(api, '.env');
if (!fs.existsSync(path.join(api, 'package.json'))) stop('api folder not found. Put this file in C:\\Projects\\dmw-sales-bot');
if (!fs.existsSync(envFile)) stop('api\\.env not found.');
const { Client } = require(path.join(api, 'node_modules', 'pg'));
const bcrypt = require(path.join(api, 'node_modules', 'bcryptjs'));

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const lines = [];
const waiting = [];
rl.on('line', (line) => (waiting.length ? waiting.shift()(line.trim()) : lines.push(line.trim())));
const ask = (q) => {
  process.stdout.write(q);
  return new Promise((done) => (lines.length ? done(lines.shift()) : waiting.push(done)));
};

main().catch((error) => stop(String(error && error.message ? error.message : error).replace(/postgres(ql)?:\/\/[^\s]+/g, '[address hidden]')));

async function main() {
  console.log('');
  console.log('Step 1 of 4: stopping the old bot...');
  stopOldBot();

  console.log('Step 2 of 4: checking the database...');
  let env = fs.readFileSync(envFile, 'utf8');
  let direct = readUrl(env, 'DIRECT_URL') || readUrl(env, 'DATABASE_URL');
  if (!direct) stop('No database address in api\\.env.');
  let result = await tryDb(direct);
  while (result !== 'ok') {
    if (result !== 'password') stop('Could not reach the database: ' + result);
    console.log('');
    console.log('The database password in api\\.env is old.');
    console.log('In Neon: Connect > Parameters only > copy only the text after PGPASSWORD=');
    let text = (await ask('Paste the Neon password here (right-click), then Enter: ')).replace(/^PGPASSWORD=/i, '').replace(/^['"]|['"]$/g, '');
    if (!text || /\s/.test(text)) {
      console.log('That is not a password (it has spaces or is empty). Try again.');
      continue;
    }
    if (/^postgres(ql)?:\/\//i.test(text)) {
      direct = text;
    } else {
      const u = new URL(direct);
      u.password = encodeURIComponent(text);
      direct = u.toString();
    }
    result = await tryDb(direct);
    if (result === 'password') console.log('Neon says this password is wrong. Copy it again from Neon.');
  }
  saveDbUrls(direct);
  console.log('Database OK.');

  console.log('');
  console.log('Step 3 of 4: dashboard login');
  env = fs.readFileSync(envFile, 'utf8');
  const email = (/^SEED_ADMIN_EMAIL="?([^"\r\n]+)"?/m.exec(env) || [])[1];
  const client = new Client({ connectionString: direct, connectionTimeoutMillis: 30000 });
  await client.connect();
  let user = email ? (await client.query('select id, email from users where lower(email) = lower($1)', [email])).rows[0] : null;
  if (!user) user = (await client.query("select id, email from users where role = 'SUPER_ADMIN' order by created_at limit 1")).rows[0];
  if (!user) {
    await client.end();
    stop('No admin user in the database. Run: cd api && npm run db:seed');
  }
  let password = '';
  while (password.length < 8) {
    password = await ask('Type a NEW dashboard password (8 or more characters), then Enter: ');
    if (password.length < 8) console.log('Too short. Use 8 or more characters.');
  }
  const hash = await bcrypt.hash(password, 12);
  await client.query('update users set password_hash = $1, is_active = true, token_version = token_version + 1, updated_at = now() where id = $2', [hash, user.id]);
  await client.end();
  rl.close();
  console.log('');
  console.log('============================================================');
  console.log(' Login email:    ' + user.email);
  console.log(' Login password: the one you just typed');
  console.log(' Dashboard:      http://localhost:3000');
  console.log('============================================================');

  console.log('');
  console.log('Step 4 of 4: starting the bot. Keep this window open. Wait for "API running", then open the dashboard.');
  spawn('npm run start:dev', { cwd: api, stdio: 'inherit', shell: true });
}

function stopOldBot() {
  if (process.platform !== 'win32') return;
  try {
    const out = execSync('netstat -ano', { encoding: 'utf8' });
    const pids = new Set();
    for (const line of out.split(/\r?\n/)) {
      if (/:3000\s/.test(line) && /LISTENING/.test(line)) pids.add(line.trim().split(/\s+/).pop());
    }
    for (const pid of pids) {
      if (pid && pid !== '0' && pid !== String(process.pid)) {
        try { execSync('taskkill /F /T /PID ' + pid, { stdio: 'ignore' }); } catch { /* already closed */ }
      }
    }
  } catch { /* netstat not available */ }
}

function readUrl(env, key) {
  const m = new RegExp('^' + key + '="?([^"\\r\\n]+)"?', 'm').exec(env);
  return m ? m[1] : null;
}

async function tryDb(url) {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 30000 });
  try {
    await client.connect();
    await client.query('select 1');
    await client.end();
    return 'ok';
  } catch (error) {
    try { await client.end(); } catch { /* ignore */ }
    const msg = String(error && error.message ? error.message : error);
    return /password authentication failed/i.test(msg) ? 'password' : msg;
  }
}

function saveDbUrls(directText) {
  const direct = new URL(directText);
  const parts = direct.hostname.split('.');
  const first = parts[0].replace(/-pooler$/, '');
  direct.hostname = [first, ...parts.slice(1)].join('.');
  const pooled = new URL(direct.toString());
  if (direct.hostname.endsWith('.neon.tech')) pooled.hostname = [first + '-pooler', ...parts.slice(1)].join('.');
  for (const u of [pooled, direct]) {
    if (!u.searchParams.get('sslmode')) u.searchParams.set('sslmode', 'require');
    u.searchParams.set('connect_timeout', '30');
  }
  let env = fs.readFileSync(envFile, 'utf8');
  if (!fs.existsSync(path.join(api, '.env.backup'))) fs.writeFileSync(path.join(api, '.env.backup'), env);
  for (const [key, value] of [['DATABASE_URL', pooled.toString()], ['DIRECT_URL', direct.toString()]]) {
    const re = new RegExp('^' + key + '=.*$', 'm');
    const line = key + '="' + value + '"';
    env = re.test(env) ? env.replace(re, () => line) : env.replace(/\s*$/, '\n') + line + '\n';
  }
  fs.writeFileSync(envFile, env);
}

function stop(message) {
  console.error('');
  console.error('Stopped: ' + message);
  process.exit(1);
}
