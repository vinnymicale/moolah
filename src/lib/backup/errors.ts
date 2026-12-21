/** A backup problem explained for the person fixing it. Anything else stays in the log. */
export class BackupError extends Error {}

export function backupErrorMessage(e: unknown, fallback = "Backup failed. The server log has the details."): string {
  return e instanceof BackupError ? e.message : fallback;
}
