import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC = "pns:public";
export const ALLOW_WITHOUT_MFA = "pns:allow-without-mfa";

/** The route needs no session (health, invite preview and accept). CSRF still applies. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** A required role that hasn't set up two factor may still call this route (AC-5). */
export const AllowWithoutMfa = () => SetMetadata(ALLOW_WITHOUT_MFA, true);
