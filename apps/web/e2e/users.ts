/**
 * Users the auth story creates, shared with the specs that run after it
 * (playwright.config.ts `dependencies`). A spec that needs someone else invites them
 * itself. Their passwords and sessions: `session.ts`.
 */
export const ADMIN = "owner@example.com";
export const OPERATOR = "operator.e2e@example.com";
export const CLIENT_ADMIN = "client.admin.e2e@example.com";
