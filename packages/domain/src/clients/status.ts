/**
 * Client statuses and the five commands that move between them (spec 0015 AC-4). The API
 * changes a status only through `nextClientStatus`, and the web offers only the commands
 * `clientCommandsFrom` lists, so both read one table.
 */
export const CLIENT_STATUSES = ["onboarding", "active", "paused", "archived"] as const;
export type ClientStatus = (typeof CLIENT_STATUSES)[number];

export const CLIENT_COMMANDS = ["activate", "pause", "resume", "archive", "restore"] as const;
export type ClientCommand = (typeof CLIENT_COMMANDS)[number];

const MOVES: Record<ClientCommand, { from: readonly ClientStatus[]; to: ClientStatus }> = {
  activate: { from: ["onboarding"], to: "active" },
  pause: { from: ["active"], to: "paused" },
  resume: { from: ["paused"], to: "active" },
  archive: { from: ["onboarding", "active", "paused"], to: "archived" },
  // Paused, not Active: nothing ships until someone resumes on purpose.
  restore: { from: ["archived"], to: "paused" },
};

/** The status `command` leads to, or null when the current status does not allow it. */
export function nextClientStatus(command: ClientCommand, from: ClientStatus): ClientStatus | null {
  const move = MOVES[command];
  return move.from.includes(from) ? move.to : null;
}

/** The commands a client in `status` takes. */
export const clientCommandsFrom = (status: ClientStatus): ClientCommand[] =>
  CLIENT_COMMANDS.filter((command) => nextClientStatus(command, status) !== null);
