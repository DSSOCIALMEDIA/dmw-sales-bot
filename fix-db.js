// DMW Sales Bot: puts the two Neon database lines in api\.env correctly.
// Save in C:\Projects\dmw-sales-bot and run: node fix-db.js
// It asks for the Neon password in this black window only. Nothing is sent anywhere except to Neon to test it.
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const root = __dirname;
const envFile = path.join(root, 'api', '.env');
const POOLED = 'ep-patient-waterfall-bcv0ulyq-pooler.c-16.us-east-1.aws.neon.tech';
const DIRECT = 'ep-patient-waterfall-bcv0ulyq.c-16.us-east-1.aws.neon.tech';
const USER = 'neondb_owner';
const DB = 'neondb';
const OPTIONS = 'sslmode=require&channel_binding=require&connect_timeout=30';

if (!fs.existsSync(path.join(root, 'api', 'package.json'))) {
  console.log('Stopped: put this file in C:\\Projects\\dmw-sales-bot and run it there.');
  process.exit(1);
}

/** Asks without showing what is typed. */
function askHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let shown = false;
    rl._writeToOutput = (text) => {
      if (!shown) {
        process.stdout.write(text);
        shown = true;
      } else if (text.includes('\n')) {
        process.stdout.write('\n');
      } else {
        process.stdout.write('*');
      }
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

async function testConnection(url) {
  let pg;
  try {
    pg = require(path.join(root, 'api', 'node_modules', 'pg'));
  } catch {
    return 'skipped (pg not found)';
  }
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 20000 });
  try {
    await client.connect();
    await client.query('select 1');
    return 'OK';
  } catch (error) {
    const message = String(error && error.message ? error.message : error);
    return 'FAILED: ' + message.replace(/postgres(ql)?:\/\/[^\s]+/g, '(link hidden)').slice(0, 200);
  } finally {
    await client.end().catch(() => undefined);
  }
}

(async () => {
  console.log('');
  console.log('Neon: Branches, main, Roles, neondb_owner. Copy the password from there.');
  console.log('Paste it here with a right click, then press Enter. It shows as stars.');
  const password = await askHidden('Neon password: ');
  if (password.length < 8 || /\s/.test(password) || password.includes('postgres')) {
    console.log('Stopped: paste only the password (no spaces, not the whole link). Nothing was changed.');
    process.exit(1);
  }
  const secret = encodeURIComponent(password);
  const pooled = `postgresql://${USER}:${secret}@${POOLED}/${DB}?${OPTIONS}`;
  const direct = `postgresql://${USER}:${secret}@${DIRECT}/${DB}?${OPTIONS}`;

  console.log('Testing the password with Neon...');
  const result = await testConnection(direct);
  console.log('Database test: ' + result);
  if (result.startsWith('FAILED') && /password authentication failed/i.test(result)) {
    console.log('Stopped: Neon says this password is wrong. Copy it again from Neon. Nothing was changed.');
    process.exit(1);
  }

  const before = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '';
  if (before) fs.writeFileSync(envFile + '.before-fix', before);
  const kept = before
    .split(/\r?\n/)
    .filter((line) => !/^\s*(DATABASE_URL|DIRECT_URL)\s*=/.test(line))
    // Lines left over from a broken paste (part of an old link) are removed too.
    .filter((line) => !/neon\.tech|^\s*postgres(ql)?:\/\//.test(line))
    .filter((line) => /^\s*(#|$|[A-Z_][A-Z0-9_]*\s*=)/.test(line));
  const out = [`DATABASE_URL="${pooled}"`, `DIRECT_URL="${direct}"`, ...kept].join('\r\n').replace(/(\r\n)+$/, '') + '\r\n';
  fs.writeFileSync(envFile, out);

  console.log('');
  console.log('============================================================');
  console.log(' api\\.env now has both database lines:');
  console.log('   DATABASE_URL -> ' + POOLED);
  console.log('   DIRECT_URL   -> ' + DIRECT);
  console.log(' Your other lines (JWT_SECRET and the rest) are kept.');
  console.log(' The old file is saved as api\\.env.before-fix');
  console.log(' Now stop the API (Ctrl + C) and start it again: npm run start:dev');
  console.log('============================================================');
})();
