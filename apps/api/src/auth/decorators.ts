import { SetMetadata } from "@nestjs/common";
import type { Action } from "@pns/domain";

export const IS_PUBLIC = "pns:public";
export const ALLOW_WITHOUT_MFA = "pns:allow-without-mfa";
export const CAN = "pns:can";
export const SIGNED_BY_CALLER = "pns:signed-by-caller";

/** The route needs no session (health, invite preview and accept). CSRF still applies. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/**
 * No browser calls this route: another company's server does, and proves itself with a signature
 * of the raw body, which the route checks before anything else. So the one thing it has to lack is
 * our origin, and the CSRF guard lets it pass (spec 0026 AC-1). Goes with `@Public()`; a test
 * lists every route that has it.
 */
export const SignedByCaller = (): MethodDecorator => SetMetadata(SIGNED_BY_CALLER, true);

/** A required role that hasn't set up two factor may still call this route (AC-5). */
export const AllowWithoutMfa = () => SetMetadata(ALLOW_WITHOUT_MFA, true);

/**
 * The one policy action this route performs (spec 0005). Every non public route has
 * one. A second `@Can` on the same method or class throws at load, so a stacked
 * decorator can never silently replace the action (AC-2).
 */
export const Can =
  (action: Action): MethodDecorator & ClassDecorator =>
  (target: object, key?: string | symbol, descriptor?: PropertyDescriptor) => {
    const holder = (descriptor?.value ?? target) as object;
    if (Reflect.hasOwnMetadata(CAN, holder)) {
      const where = key === undefined ? "class" : String(key);
      throw new Error(`@Can used twice on ${where}: one action per route`);
    }
    SetMetadata(CAN, action)(target, key as string | symbol, descriptor as PropertyDescriptor);
  };
