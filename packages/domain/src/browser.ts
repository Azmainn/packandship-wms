/**
 * `@pns/domain/browser`: the only part of this package that may reach a browser, so
 * the web app imports values from here, never from `@pns/domain` (ESLint and the
 * web's bundle.spec.ts check it). Name each export, and never pricing, markup or cost
 * (CLAUDE.md rule 8).
 */
export { clientCreateInputSchema, suggestClientCode } from "./clients/code";
export { CLIENT_ROLES, roleKind, ROLES, type Role } from "./policy/roles";
export {
  DIRECT_ORDER_SOURCES,
  EARLY_ORDER_STATUSES,
  OPEN_ORDER_STATUSES,
  ORDER_COMMANDS,
  ORDER_SOURCES,
  ORDER_STATUS_LABELS,
  ORDER_STATUSES,
  READINESS_BLOCKER_LABELS,
  READINESS_BLOCKERS,
  RECHECK_CAUSES,
  STOCK_STATES,
  isDirectOrderSource,
  type OrderStatus,
} from "./orders/statuses";
export { HOLD_REASON_LABELS, HOLD_REASONS } from "./orders/holds";
export { ADDRESS_PROBLEMS } from "./orders/address";
