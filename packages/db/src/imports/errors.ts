/** Why an import can't do what was asked; its code is what the API answers. */
export class ImportJobError extends Error {
  constructor(
    readonly code:
      | "CLIENT_NOT_FOUND"
      | "CLIENT_ARCHIVED"
      | "IMPORT_STARTED"
      | "IMPORT_RUNNING"
      | "MAPPING_INCOMPLETE"
      | "ROWS_PURGED",
  ) {
    super(code);
    this.name = "ImportJobError";
  }
}
