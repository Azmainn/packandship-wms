import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { formText } from "@/lib/api";

/** Password and confirm fields; the API makes the real checks (length, breach list). */
export function NewPasswordFields() {
  return (
    <>
      <Field label="New password (at least 12 characters)">
        {(control) => (
          <Input
            {...control}
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={128}
            required
          />
        )}
      </Field>
      <Field label="Type it again">
        {(control) => (
          <Input {...control} name="confirm" type="password" autoComplete="new-password" required />
        )}
      </Field>
    </>
  );
}

/** The new password from the form, or an error line when the two fields differ. */
export function readNewPassword(form: FormData): { password: string } | { error: string } {
  const password = formText(form, "password");
  if (password !== formText(form, "confirm")) return { error: "The two passwords differ." };
  return { password };
}
