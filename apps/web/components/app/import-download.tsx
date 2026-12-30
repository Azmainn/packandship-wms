"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { messageOf } from "@/lib/api";

function save(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // The browser has taken the file over by then.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Saves a file the API makes. Not a plain link: a browser would save a refusal (an import that
 * is gone, a session that ended) as if it were the file. It is told in a toast instead.
 */
export function DownloadButton({
  label,
  name,
  read,
}: {
  label: string;
  /** The name it is saved under. */
  name: string;
  read: () => Promise<Blob>;
}) {
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try {
      save(await read(), name);
    } catch (error) {
      toast.error(messageOf(error));
    }
    setBusy(false);
  }
  return (
    <Button loading={busy} onClick={() => void run()}>
      {label}
    </Button>
  );
}
