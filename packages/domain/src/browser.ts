/**
 * `@pns/domain/browser`: the only part of this package that may reach a browser, so
 * the web app imports values from here, never from `@pns/domain` (ESLint and the
 * web's bundle.spec.ts check it). Name each export, and never pricing, markup or cost
 * (CLAUDE.md rule 8).
 */
export { clientCreateInputSchema, suggestClientCode } from "./clients/code";
export { CLIENT_ROLES, roleKind, ROLES, type Role } from "./policy/roles";
