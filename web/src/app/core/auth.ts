import { HttpClient, HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { computed, inject, Injectable, signal } from '@angular/core';
import { CanMatchFn, Route, Router } from '@angular/router';
import { catchError, firstValueFrom, of, tap, throwError } from 'rxjs';
import { AuthUser, Role } from './models';
import { firstPageFor } from './nav';

const TOKEN_KEY = 'dmw_session';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  readonly user = signal<AuthUser | null>(null);
  readonly role = computed(() => this.user()?.role ?? null);

  get token(): string | null {
    return sessionStorage.getItem(TOKEN_KEY);
  }

  /** Runs once when the app opens, to bring back an existing session. */
  restore(): Promise<unknown> {
    if (!this.token) return Promise.resolve();
    return firstValueFrom(
      this.http.get<AuthUser>('/api/auth/me').pipe(
        tap((user) => this.user.set(user)),
        catchError(() => {
          sessionStorage.removeItem(TOKEN_KEY);
          return of(null);
        }),
      ),
    );
  }

  login(email: string, password: string) {
    return this.http
      .post<{ token: string; user: AuthUser }>('/api/auth/login', { email, password })
      .pipe(
        tap(({ token, user }) => {
          sessionStorage.setItem(TOKEN_KEY, token);
          this.user.set(user);
        }),
      );
  }

  logout() {
    sessionStorage.removeItem(TOKEN_KEY);
    this.user.set(null);
    void this.router.navigateByUrl('/login');
  }
}

export const authInterceptor: HttpInterceptorFn = (request, next) => {
  const auth = inject(AuthService);
  const token = auth.token;
  const authed = token && !request.headers.has('Authorization')
    ? request.clone({ setHeaders: { Authorization: `Bearer ${token}` } })
    : request;
  return next(authed).pipe(
    catchError((error: HttpErrorResponse) => {
      const isLogin = request.url.endsWith('/auth/login');
      if (error.status === 401 && !isLogin && auth.user()) auth.logout();
      return throwError(() => error);
    }),
  );
};

export const signedIn: CanMatchFn = () => {
  const auth = inject(AuthService);
  return auth.user() ? true : inject(Router).createUrlTree(['/login']);
};

export const signedOut: CanMatchFn = () => {
  const auth = inject(AuthService);
  const role = auth.role();
  return role ? inject(Router).createUrlTree([firstPageFor(role)]) : true;
};

/** Hides a page from roles that are not listed in its route data. */
export const roleAllowed: CanMatchFn = (route: Route) => {
  const role = inject(AuthService).role();
  const roles = route.data?.['roles'] as Role[] | undefined;
  if (role && (!roles || roles.includes(role))) return true;
  return inject(Router).createUrlTree([role ? firstPageFor(role) : '/login']);
};

export function errorText(error: unknown): string[] {
  if (!(error instanceof HttpErrorResponse)) return ['Something went wrong. Please try again.'];
  if (error.status === 0) return ['The server cannot be reached. Is the API running?'];
  // The dev proxy answers with plain text when the API window is not running.
  if (error.status >= 500 && (!error.error || typeof error.error !== 'object')) return ['The API is not running. Start it and try again.'];
  // Nest answers "Cannot GET /api/..." for a route it does not have: the API window runs older code.
  const missing = (error.error as { message?: unknown } | null)?.message;
  if (error.status === 404 && typeof missing === 'string' && /^Cannot (GET|POST|PUT|PATCH|DELETE) \/api\//.test(missing)) {
    return ['The API window is running an older version. Close all black windows (or double-click stop-bot), then double-click start-bot.'];
  }
  if (error.status === 413) return ['This image is too large. The limit is 5 MB.'];
  if (error.status === 429) return ['Too many attempts. Please wait one minute.'];
  const body = error.error as {
    message?: string | string[];
    issues?: { path: string; message: string }[];
  } | null;
  if (body?.issues?.length) {
    return body.issues.map((issue) => {
      const place = issue.path
        .replace(/^data\./, '')
        .replace(/art_types\.(\d+)/, (_, index) => `Art type ${Number(index) + 1}`)
        .replace(/items\.(\d+)/, (_, index) => `Policy ${Number(index) + 1}`)
        .replace(/[._]/g, ' ');
      return place ? `${place}: ${issue.message}` : issue.message;
    });
  }
  if (Array.isArray(body?.message)) return body.message;
  return [body?.message ?? `Something went wrong (code ${error.status}). Check the API window for the red error line.`];
}