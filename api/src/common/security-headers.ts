import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { widgetOrigins } from '../bot/widget';

/** Same rules as before; only who may put the page in a frame changes. */
export function cspDirectives(frameAncestors: string[]) {
  return {
    defaultSrc: ["'self'"],
    // Previews and proofs are shown from blob: links made in the browser.
    imgSrc: ["'self'", 'data:', 'blob:'],
    styleSrc: ["'self'", "'unsafe-inline'"],
    fontSrc: ["'self'", 'data:'],
    connectSrc: ["'self'", 'wss:', 'ws:'],
    scriptSrc: ["'self'"],
    objectSrc: ["'none'"],
    frameAncestors,
    upgradeInsecureRequests: null,
  };
}

/** Frame rules for the chat page: only this site and the shop addresses in WIDGET_ORIGINS. */
export function chatFrameAncestors(origins: string[]): string[] {
  return origins.length ? ["'self'", ...origins] : ["'none'"];
}

/**
 * Every page is blocked from framing (frame-ancestors 'none') except /chat,
 * and /chat only for the shops listed in WIDGET_ORIGINS.
 */
export function securityHeaders(origins: string[] = widgetOrigins()) {
  const normal = helmet({ contentSecurityPolicy: { directives: cspDirectives(["'none'"]) } });
  const chat = origins.length
    ? helmet({ contentSecurityPolicy: { directives: cspDirectives(chatFrameAncestors(origins)) }, frameguard: false })
    : normal;
  return (request: Request, response: Response, next: NextFunction) => (request.path === '/chat' || request.path === '/chat/' ? chat : normal)(request, response, next);
}
