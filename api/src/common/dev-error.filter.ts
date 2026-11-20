import { ArgumentsHost, Catch, HttpException, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import type { Response } from 'express';

/**
 * On a local machine, show the real reason behind a 500 error on the page,
 * so problems can be fixed without digging through the API window.
 * On Render (NODE_ENV=production) the normal "Internal server error" stays.
 */
@Catch()
export class DevErrorFilter extends BaseExceptionFilter {
  private readonly logger = new Logger('ServerError');

  catch(exception: unknown, host: ArgumentsHost) {
    if (exception instanceof HttpException || process.env.NODE_ENV === 'production' || host.getType() !== 'http') {
      return super.catch(exception, host);
    }
    const error = exception instanceof Error ? exception : new Error(String(exception));
    this.logger.error(error.message, error.stack);
    const reason = error.message.replace(/\s+/g, ' ').trim().slice(-400);
    host.switchToHttp().getResponse<Response>().status(500).json({
      statusCode: 500,
      message: `Server error: ${reason}`,
    });
  }
}
