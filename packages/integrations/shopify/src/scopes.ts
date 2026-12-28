/** The required access that was not granted. Write access to a thing includes reading it. */
export const missingScopes = (granted: readonly string[], required: readonly string[]): string[] =>
  required.filter(
    (scope) => !granted.includes(scope) && !granted.includes(scope.replace(/^read_/, "write_")),
  );
