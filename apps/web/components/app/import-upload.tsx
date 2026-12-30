"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { useClientPick } from "@/components/shell/use-client-pick";
import { Button } from "@/components/ui/button";
import { Field, FormError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api";
import { ME_CONTEXT_KEY, meContextSchema } from "@/lib/context";
import { useHydrated } from "@/lib/hydrated";
import {
  FILE_HINT,
  fileProblem,
  importKeys,
  importPath,
  readTemplate,
  uploadImport,
  uploadProblem,
} from "@/lib/imports";
import { clientOf } from "@/lib/orders";
import { useMounted } from "@/lib/use-mounted";
import { useOpenForm } from "@/lib/use-open-form";
import { Combobox } from "./combobox";
import { DownloadButton } from "./import-download";

interface Problems {
  client?: string;
  file?: string;
  form?: string;
}

/**
 * The upload of an order file (spec 0025 AC-1): one client, one file. It makes no order; the
 * page it opens shows what will happen to each row.
 */
export function ImportUpload() {
  const [chosen, setChosen] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const mounted = useMounted();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const router = useRouter();
  useOpenForm(file !== null);

  const context = useQuery({
    queryKey: ME_CONTEXT_KEY,
    queryFn: () => api("/api/v1/me/context", { schema: meContextSchema }),
  });
  const clients = context.data?.clients ?? [];
  const [picked] = useClientPick();
  const { clientId, fixed } = clientOf(
    { clientId: chosen, linesClientId: null },
    context.data?.clients,
    picked,
  );

  async function upload() {
    if (busy) return;
    const wrongFile = fileProblem(file);
    if (!clientId || !file || wrongFile) {
      setProblems({
        ...(clientId ? {} : { client: "Choose a client." }),
        ...(wrongFile ? { file: wrongFile } : {}),
      });
      if (wrongFile) input.current?.focus();
      return;
    }
    setProblems({});
    setBusy(true);
    try {
      // Read here first: a file that was changed or moved since it was chosen fails with a
      // reason, and not halfway through the upload.
      const bytes = await file.arrayBuffer().catch(() => null);
      if (!bytes) {
        setProblems({ file: "The file could not be read. Choose it again." });
        return;
      }
      const job = await uploadImport(clientId, new Blob([bytes], { type: "text/csv" }), file.name);
      queryClient.setQueryData(importKeys.detail(job.id), job);
      if (!mounted.current) return;
      if (job.status !== "previewed") toast.info("This file was uploaded before. Here it is.");
      router.push(importPath(job.id));
    } catch (error) {
      if (mounted.current) setProblems({ form: uploadProblem(error) });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <form
      method="post"
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void upload();
      }}
      className="grid max-w-lg gap-6"
    >
      {fixed ? (
        <div className="grid gap-1">
          <span className="text-xs text-muted-foreground">Client</span>
          <span>{fixed.name}</span>
        </div>
      ) : (
        <Field
          label="Client"
          error={
            problems.client ??
            (context.isError && !context.data
              ? "Your clients could not be loaded. Reload the page."
              : undefined)
          }
        >
          {(control) => (
            <Combobox
              {...control}
              options={clients.map((c) => ({ value: c.id, label: c.name }))}
              value={clientId}
              onChange={(id) => {
                setChosen(id ?? clientId);
                setProblems({});
              }}
              placeholder={context.isPending ? "Loading…" : "Choose a client"}
              searchLabel="Search clients"
              disabled={busy || clients.length === 0}
            />
          )}
        </Field>
      )}
      <Field label="File" hint={FILE_HINT} error={problems.file}>
        {(control) => (
          <Input
            {...control}
            ref={input}
            type="file"
            accept=".csv,text/csv"
            disabled={busy}
            className="cursor-pointer py-1"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setProblems({});
            }}
          />
        )}
      </Field>
      <p className="text-sm text-muted-foreground">
        One row for each product. Rows with the same order reference make one order. Nothing is
        imported yet: you see first what will happen to each row.
      </p>
      <FormError>{problems.form}</FormError>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" type="submit" loading={busy} disabled={!hydrated}>
          Upload and check
        </Button>
        <DownloadButton label="Download template" name="orders-template.csv" read={readTemplate} />
      </div>
    </form>
  );
}
