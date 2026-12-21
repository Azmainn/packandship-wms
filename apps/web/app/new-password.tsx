import { formText } from "../lib/api";
import { Field } from "./ui";

/** Password and confirm fields; the API makes the real checks (length, breach list). */
export function NewPasswordFields() {
  return (
    <>
      <Field
        label="New password (at least 12 characters)"
        name="password"
        type="password"
        autoComplete="new-password"
        minLength={12}
        maxLength={128}
        required
      />
      <Field
        label="Type it again"
        name="confirm"
        type="password"
        autoComplete="new-password"
        required
      />
    </>
  );
}

/** The new password from the form, or an error line when the two fields differ. */
export function readNewPassword(form: FormData): { password: string } | { error: string } {
  const password = formText(form, "password");
  if (password !== formText(form, "confirm")) return { error: "The two passwords differ." };
  return { password };
}
