import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, inList, timestamps } from "./columns";
import { clients, organizations } from "./tenancy";

export const IDEMPOTENCY_STATUSES = ["in_progress", "completed"] as const;

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    command: text("command").notNull(),
    key: text("key").notNull(),
    requestHash: text("request_hash").notNull(),
    status: text("status", { enum: IDEMPOTENCY_STATUSES }).notNull().default("in_progress"),
    response: jsonb("response"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (t) => [
    primaryKey({ name: "idempotency_keys_pkey", columns: [t.orgId, t.command, t.key] }),
    check("idempotency_keys_status_check", inList("status", IDEMPOTENCY_STATUSES)),
  ],
);

/** Append only. The row id is the event id; the relay (feature 8) sets `sent_at`. */
export const outbox = pgTable(
  "outbox",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    clientId: uuid("client_id"),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    // Checked only when client_id is set: an event can't name another org's client.
    foreignKey({
      name: "outbox_client_fk",
      columns: [t.clientId, t.orgId],
      foreignColumns: [clients.id, clients.orgId],
    }).onDelete("restrict"),
    index("outbox_unsent_idx")
      .on(t.occurredAt)
      .where(sql`sent_at IS NULL`),
  ],
);

/** Append only. A consumer records each event it handled, so a redelivery is a no-op. */
export const processedEvents = pgTable(
  "processed_events",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    consumer: text("consumer").notNull(),
    eventId: uuid("event_id").notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "processed_events_pkey", columns: [t.consumer, t.eventId] })],
);
