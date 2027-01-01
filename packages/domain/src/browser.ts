/**
 * `@pns/domain/browser`: the only part of this package that may reach a browser, so
 * the web app imports values from here, never from `@pns/domain` (ESLint and the
 * web's bundle.spec.ts check it). Name each export, and never pricing, markup or cost
 * (CLAUDE.md rule 8).
 */
export { CLIENT_NAME_MAX, clientCreateInputSchema, suggestClientCode } from "./clients/code";
export {
  clientEditInputSchema,
  RETURN_ADDRESS_MAX,
  type ReturnAddress,
  US_REGIONS,
} from "./clients/edit";
export {
  CLIENT_STATUSES,
  type ClientCommand,
  clientCommandsFrom,
  type ClientStatus,
  nextClientStatus,
} from "./clients/status";
export {
  nextStoreStatus,
  STORE_CHANNELS,
  STORE_NAME_MAX,
  STORE_STATUSES,
  type StoreChannel,
  type StoreCommand,
  storeCommandsFrom,
  type StoreCreateInput,
  storeCreateInputSchema,
  type StoreRenameInput,
  storeRenameInputSchema,
  type StoreStatus,
} from "./clients/stores";
export {
  HANDLING_FLAG_LABELS,
  HANDLING_FLAGS,
  type HandlingFlag,
  SKU_BARCODE_MAX,
  SKU_BARCODES_MAX,
  SKU_CHANGED_FIELDS,
  SKU_CODE_MAX,
  SKU_NAME_MAX,
  SKU_STATUSES,
  skuCreateInputSchema,
  type SkuEditInput,
  skuEditInputSchema,
} from "./skus/product";
export { CLIENT_ROLES, roleKind, ROLES, type Role } from "./policy/roles";
export {
  DIRECT_ORDER_SOURCES,
  EARLY_ORDER_STATUSES,
  OPEN_ORDER_STATUSES,
  ORDER_COMMANDS,
  ORDER_PARTS,
  ORDER_SOURCE_LABELS,
  ORDER_SOURCES,
  ORDER_STATUS_LABELS,
  ORDER_STATUSES,
  READINESS_BLOCKER_LABELS,
  READINESS_BLOCKERS,
  type ReadinessBlocker,
  RECHECK_CAUSES,
  STOCK_STATE_LABELS,
  STOCK_STATES,
  isDirectOrderSource,
  type OrderStatus,
} from "./orders/statuses";
export {
  HOLD_OVERDUE_HOURS,
  HOLD_REASON_LABELS,
  HOLD_REASONS,
  type HoldReason,
  isHoldOverdue,
} from "./orders/holds";
export {
  ORDER_TAB_DIRECTIONS,
  ORDER_TAB_STATUSES,
  ORDER_TIME_RANGES,
  type OrderTimeRange,
} from "./orders/queue";
export {
  ADDRESS_PROBLEM_LABELS,
  ADDRESS_PROBLEMS,
  type AddressProblem,
  checkAddress,
  normalizeShipTo,
  SHIP_TO_REGIONS,
} from "./orders/address";
export {
  COMMAND_NOTE_TYPES,
  NOTE_BODY_MAX,
  noteBodySchema,
  noteHeading,
  noteTypeForCommand,
  noteTypesFor,
  ORDER_NOTE_TYPE_LABELS,
  ORDER_NOTE_TYPES,
  resolveNoteVisibility,
} from "./orders/notes";
export {
  STOCK_DIRECTIONS,
  STOCK_LINES_MAX,
  STOCK_MOVEMENT_TYPE_LABELS,
  STOCK_MOVEMENT_TYPES,
  STOCK_NOTE_MAX,
  STOCK_QUANTITY_MAX,
  STOCK_REASON_CODES,
  STOCK_REASON_DIRECTIONS,
  STOCK_REASON_LABELS,
  type StockDirection,
  type StockReason,
} from "./stock/movement";
export { openingStockInputSchema, stockCorrectionInputSchema } from "./stock/inputs";
export {
  IMPORT_FIELD_LABELS,
  IMPORT_FIELDS,
  type ImportField,
  type ImportMapping,
  REQUIRED_IMPORT_FIELDS,
} from "./imports/columns";
export { IMPORT_ROW_ERROR_LABELS, IMPORT_ROW_ERRORS } from "./imports/errors";
export {
  checkPackage,
  filledWeightOz,
  isBelowProductsTotal,
  itemsSignatureText,
  PACKAGE_LIMITS,
  PACKAGE_PROBLEM_LABELS,
  PACKAGE_PROBLEMS,
  PACKAGE_SET_BY,
  PACKAGE_WARNINGS,
  packageReadiness,
  productsWeight,
  WEIGHT_SOURCES,
} from "./packages/package";
export {
  hintPresetIds,
  isPresetUsable,
  matchesPreset,
  PRESET_KIND_LABELS,
  PRESET_KINDS,
  PRESET_NAME_MAX,
  PRESET_STATUSES,
  presetCreateInputSchema,
  presetEditInputSchema,
  PRESETS_MAX,
  suggestPackage,
} from "./packages/preset";
export { applyPackage } from "./packages/apply";
