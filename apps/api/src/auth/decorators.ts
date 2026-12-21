import { SetMetadata } from "@nestjs/common";
import type { Action } from "@pns/domain";

export const IS_PUBLIC = "pns:public";
export const ALLOW_WITHOUT_MFA = "pns:allow-without-mfa";
export const CAN = "pns:can";

/** The route needs no session (health, invite preview and accept). CSRF still applies. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** A required role that hasn't set up two factor may still call this route (AC-5). */
export const AllowWithoutMfa = () => SetMetadata(ALLOW_WITHOUT_MFA, true);

/** The one policy action this route performs (spec 0005). Every non public route has one. */
export const Can = (action: Action) => SetMetadata(CAN, action);
