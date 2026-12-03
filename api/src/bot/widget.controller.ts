import { Controller, Get, Header } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../auth/auth.decorators';
import { WIDGET_JS } from './widget-script';

/** GET /api/widget.js: the script a shop page loads to show the chat. */
@Controller('widget.js')
export class WidgetController {
  @Public()
  @SkipThrottle()
  @Get()
  @Header('Content-Type', 'application/javascript; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=300')
  // The default (same-origin) would stop a shop on another address from loading this script.
  @Header('Cross-Origin-Resource-Policy', 'cross-origin')
  script() {
    return WIDGET_JS;
  }
}
