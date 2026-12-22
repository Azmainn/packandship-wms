import { PgBoss } from "pg-boss";
import { DEAD_LETTER_QUEUE, PGBOSS_SCHEMA, queueDefinitions, scheduleDefinitions } from "./queues";

/** Every queue the app uses, dead letter first (its target must exist). */
export const allQueueNames = (): string[] => [
  DEAD_LETTER_QUEUE,
  ...queueDefinitions.map((q) => q.name),
];

/**
 * Installs or upgrades the pg-boss schema and creates or updates every queue, as
 * the migrator (spec 0003). Part of `pnpm db:migrate`; runs after the SQL
 * migrations, whose default privileges give the app and relay roles their rights
 * on the tables pg-boss creates here. Safe to run again.
 */
export async function setupQueues(migratorUrl: string): Promise<void> {
  const boss = new PgBoss({
    connectionString: migratorUrl,
    max: 1,
    application_name: "pns-queue-setup",
    schema: PGBOSS_SCHEMA,
    supervise: false,
    schedule: false,
  });
  boss.on("error", (error) => console.error(`queue setup: ${error.message}`));
  await boss.start();
  try {
    await boss.createQueue(DEAD_LETTER_QUEUE);
    for (const def of queueDefinitions) {
      if (await boss.getQueue(def.name)) {
        await boss.updateQueue(def.name, { ...def.options });
      } else {
        await boss.createQueue(def.name, { ...def.options });
      }
    }
    for (const sched of scheduleDefinitions) {
      await boss.schedule(sched.name, sched.cron, {}, { tz: "UTC" });
    }
  } finally {
    await boss.stop({ graceful: false });
  }
}
