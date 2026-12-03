// Adds the missing RootController to api/src/app.module.ts (or undoes the half change).
const fs = require('fs');
const path = require('path');
const file = path.join(__dirname, 'api', 'src', 'app.module.ts');
let text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const root = `/** http://localhost:3000/api: a simple "running" page instead of 404. */
@Controller()
class RootController {
  @Public()
  @Get()
  root() {
    return { status: 'ok', message: 'DMW Sales Bot API is running. Open the dashboard at http://localhost:4200', health: '/api/health' };
  }
}

`;
if (text.includes('class RootController')) {
  console.log('OK: RootController is already there.');
} else if (text.includes("@Controller('health')") && /import \{[^}]*\bGet\b[^}]*\} from '@nestjs\/common'/.test(text) && text.includes('Public')) {
  text = text.replace("@Controller('health')", root + "@Controller('health')");
  fs.writeFileSync(file, text);
  console.log('FIXED: RootController added.');
} else {
  text = text.replace('controllers: [RootController, HealthController],', 'controllers: [HealthController],');
  fs.writeFileSync(file, text);
  console.log('FIXED: half change undone (the /api page is skipped, everything else works).');
}