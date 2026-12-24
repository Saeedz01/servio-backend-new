import {
  ForbiddenException,
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Observable } from 'rxjs';
import type { AppRole, AuthUser } from './auth-user.js';
import {
  IDENTITY_KEY,
  ROLES_KEY,
  type IdentityOptions,
  type IdentityRule,
} from './identity.decorator.js';

// Runs after the authentication guard and before validation pipes:
// enforces @RequireRole, then writes the caller's identity into the
// fields declared with @Identity (see identity.decorator.ts).
@Injectable()
export class IdentityInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const targets = [context.getHandler(), context.getClass()];
    const roles = this.reflector.getAllAndOverride<AppRole[] | undefined>(ROLES_KEY, targets);
    const identity = this.reflector.getAllAndOverride<IdentityOptions | undefined>(
      IDENTITY_KEY,
      targets,
    );
    if (!roles && !identity) return next.handle();

    const request = context.switchToHttp().getRequest<{
      user?: AuthUser | null;
      body?: unknown;
      query?: Record<string, unknown>;
    }>();
    const user = request.user;
    if (!user) {
      // Only reachable on a @Public() route that also declares an
      // identity rule — a programming error, never a client error.
      throw new ForbiddenException('Sign in to continue.');
    }
    if (roles && !roles.includes(user.role)) {
      throw new ForbiddenException('You do not have access to this action.');
    }
    if (identity?.body) {
      const body =
        request.body && typeof request.body === 'object' ? (request.body as Record<string, unknown>) : {};
      applyRules(body, identity.body, user);
      request.body = body;
    }
    if (identity?.query) {
      // Express 5 exposes req.query through a getter that re-parses
      // the URL; replace it with a plain, writable copy.
      const query = { ...(request.query ?? {}) };
      applyRules(query, identity.query, user);
      Object.defineProperty(request, 'query', {
        value: query,
        writable: true,
        configurable: true,
        enumerable: true,
      });
    }
    return next.handle();
  }
}

function applyRules(target: Record<string, unknown>, rules: Record<string, IdentityRule>, user: AuthUser) {
  for (const [field, rule] of Object.entries(rules)) {
    const source = typeof rule === 'string' ? rule : rule[user.role];
    if (source === 'keep') continue;
    if (source === undefined) {
      delete target[field];
      continue;
    }
    if (source === 'providerId') {
      if (!user.providerId) {
        throw new ForbiddenException('Only providers can do this.');
      }
      target[field] = user.providerId;
    } else {
      target[field] = user.id;
    }
  }
}
