"use client";

import { IMPORT_FIELDS, type ImportField } from "@pns/domain/browser";
import type { ImportJob } from "@pns/shared/imports";
import { Field } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { columnNames, fieldLabel } from "@/lib/imports";

const NONE = "none";

/**
 * Which column of the file each field was read from (spec 0025 AC-2). A change is saved at once
 * and the preview worked out again; until then none other can be made.
 */
export function ImportColumns({
  job,
  busy,
  onChange,
}: {
  job: Pick<ImportJob, "header" | "mapping" | "missingFields">;
  busy: boolean;
  onChange: (field: ImportField, column: number | null) => void;
}) {
  const names = columnNames(job.header);
  return (
    <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
      {IMPORT_FIELDS.map((field) => (
        <Field
          key={field}
          label={fieldLabel(field)}
          error={job.missingFields.includes(field) ? "Choose a column" : undefined}
        >
          {(control) => (
            <Select
              value={String(job.mapping[field] ?? NONE)}
              disabled={busy}
              onValueChange={(value) => onChange(field, value === NONE ? null : Number(value))}
            >
              <SelectTrigger {...control}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>Not in the file</SelectItem>
                {names.map((name, column) => (
                  <SelectItem key={column} value={String(column)}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </Field>
      ))}
    </div>
  );
}
