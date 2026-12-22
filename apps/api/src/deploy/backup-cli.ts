import { readFile, writeFile } from "node:fs/promises";
import { decryptFile, generateBackupKeyPair } from "./backup-crypto";

const USAGE = `Usage:
  node apps/api/dist/deploy/backup-cli.js keygen <private key file>
      writes a new private key (keep it offline) and prints BACKUP_PUBLIC_KEY
  node apps/api/dist/deploy/backup-cli.js decrypt <backup file> <private key file> <output .dump>
      decrypts a backup for pg_restore`;

/** Owner tools for backups (spec 0007, AC-7). Never run on Render. */
export async function backupCli(
  argv: string[],
  out: Pick<NodeJS.WriteStream, "write"> = process.stdout,
): Promise<number> {
  const [command, ...args] = argv;
  if (command === "keygen" && args.length === 1) {
    const { privatePem, publicKeyEnv } = generateBackupKeyPair();
    await writeFile(args[0]!, privatePem, { mode: 0o600, flag: "wx" });
    out.write(`BACKUP_PUBLIC_KEY=${publicKeyEnv}\n`);
    return 0;
  }
  if (command === "decrypt" && args.length === 3) {
    const [input, keyFile, output] = args as [string, string, string];
    // decryptFile removes a partial output itself and never touches an existing file.
    await decryptFile(input, output, await readFile(keyFile, "utf8"));
    out.write(`decrypted to ${output}; check it with: pg_restore --list ${output}\n`);
    return 0;
  }
  console.error(USAGE);
  return 2;
}

if (require.main === module) {
  backupCli(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : "backup command failed");
      process.exit(1);
    },
  );
}
