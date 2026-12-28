import { HOLD_REASONS, ROLES } from "@pns/domain/browser";
import { describe, expect, it } from "vitest";
import { ApiFailure, ApiTimeout } from "./api";
import {
  actorText,
  audienceText,
  channelText,
  counterText,
  emptyNote,
  latestNoteText,
  lineStockText,
  noteAnswer,
  noteErrors,
  notesSchemaFor,
  noteTypeOptions,
  noteUnclearText,
  type OrderDetail,
  orderPartUrl,
  readNote,
  shipToLines,
  stockText,
  waitText,
} from "./order-detail";

const NOBODY: OrderDetail["shipTo"] = {
  name: null,
  company: null,
  address1: null,
  address2: null,
  city: null,
  region: null,
  postalCode: null,
  country: "US",
  phone: null,
  email: null,
  unreadable: false,
};

describe("the order drawer's texts (spec 0018)", () => {
  it("AC-20: why the order waits, and nothing for one that waits for nothing", () => {
    const by = { kind: "system", name: null } as const;
    const at = "2026-12-26T10:00:00.000Z";
    const wait = (over: Partial<Parameters<typeof waitText>[0]>) =>
      waitText({ status: "NEW", hold: null, blockers: [], ...over });
    expect(wait({ blockers: ["address_incomplete", "sku_unmapped"] })).toBe(
      "Can't ship yet: Address incomplete, Product not matched",
    );
    expect(wait({ status: "AWAITING_STOCK", blockers: ["stock_short"] })).toBe(
      "Can't ship yet: Not enough stock",
    );
    for (const reason of HOLD_REASONS) {
      // The hold is the reason, not the checks that would fail after it.
      expect(wait({ status: "ON_HOLD", hold: { reason, at, by }, blockers: ["unpaid"] })).toMatch(
        /^On hold: [A-Z]/,
      );
    }
    for (const status of ["READY_TO_SHIP", "CANCELLED", "SHIPPED"] as const) {
      expect(wait({ status, blockers: ["client_inactive"] }), status).toBeNull();
    }
    expect(wait({})).toBeNull();
  });

  it("AC-20: the address as on a parcel, with the parts that are there", () => {
    expect(
      shipToLines({
        ...NOBODY,
        name: "Jane Doe",
        company: "Doe Works",
        address1: "1 Main St",
        address2: "Dock 4",
        city: "Austin",
        region: "TX",
        postalCode: "78701",
      }),
    ).toEqual(["Jane Doe", "Doe Works", "1 Main St", "Dock 4", "Austin, TX 78701"]);
    expect(shipToLines({ ...NOBODY, postalCode: "78701" })).toEqual(["78701"]);
    expect(shipToLines({ ...NOBODY, city: "Austin" })).toEqual(["Austin"]);
    expect(shipToLines({ ...NOBODY, name: "Jane", country: "CA" })).toEqual(["Jane", "CA"]);
    // A country alone is no address: every order has one.
    expect(shipToLines({ ...NOBODY, country: "CA" })).toEqual([]);
  });

  it("AC-18: who did it, for staff and for a client", () => {
    const client = { kind: "client", name: "Kim" } as const;
    expect(actorText(client, "operator")).toBe("Kim (client)");
    expect(actorText(client, "client_viewer")).toBe("Kim");
    expect(actorText({ kind: "staff", name: "Sam" }, "finance")).toBe("Sam");
    expect(actorText({ kind: "organization", name: "Pack and Ship" }, "client_admin")).toBe(
      "Pack and Ship",
    );
    expect(actorText({ kind: "system", name: null }, "admin")).toBe("Automatic");
  });

  it("AC-19: the store's channel shows unless its name says it; stock by the client's mode", () => {
    const id = "x";
    expect(channelText({ id, name: "Manual and CSV", channel: "manual" })).toBeNull();
    expect(channelText({ id, name: "Maple shop", channel: "shopify" })).toBe("Shopify");
    expect(stockText({ shippingOnly: true, stockState: "short" })).toBe(
      "Not tracked (shipping only)",
    );
    expect(stockText({ shippingOnly: false, stockState: "short" })).toBe("Not enough stock");
  });

  it("AC-22: the row's note is its heading, then its text", () => {
    const createdAt = "2026-12-26T10:00:00.000Z";
    const note = { type: "internal", holdReason: null, text: "Check the box", createdAt } as const;
    expect(latestNoteText(null)).toBeNull();
    expect(latestNoteText(note)).toBe("Internal · Check the box");
    // Without words, or when it can't be read, the heading alone.
    expect(latestNoteText({ ...note, text: null })).toBe("Internal");
    expect(latestNoteText({ ...note, type: "hold_reason", holdReason: "stock_problem" })).toBe(
      "Hold reason: Stock problem · Check the box",
    );
  });

  it("each part is read at its own size", () => {
    expect(orderPartUrl("o1", "notes")).toBe("/api/v1/orders/o1/notes?limit=20");
    expect(orderPartUrl("o1", "history", "c=1")).toBe(
      "/api/v1/orders/o1/history?limit=10&cursor=c%3D1",
    );
  });

  it("a client's notes are read by the shape without visibility", () => {
    const note = {
      id: "6b0f3c1e-6f0f-4b53-9f0a-0d5b8c3f7a11",
      type: "customer_issue",
      text: "x",
      unreadable: false,
      holdReason: null,
      author: { kind: "system", name: null },
      createdAt: "2026-12-26T10:00:00.000Z",
    };
    const page = { items: [note], nextCursor: null };
    expect(notesSchemaFor("client_admin").safeParse(page).success).toBe(true);
    expect(notesSchemaFor("operator").safeParse(page).success).toBe(false);
  });
});

describe("the stock of a line (spec 0021 AC-24)", () => {
  const stock = (reserved: number, needed: number, available: number) => ({
    stock: { reserved, needed, available },
  });
  it("says what a line holds, whatever the order waits for", () => {
    for (const status of ["READY_TO_SHIP", "ON_HOLD", "NEW"] as const) {
      expect(lineStockText(stock(3, 3, 0), status), status).toBe("Reserved");
    }
  });
  it("names the product that is short while the order can still wait for it", () => {
    for (const status of ["NEW", "AWAITING_STOCK", "ON_HOLD"] as const) {
      expect(lineStockText(stock(0, 8, 5), status), status).toBe("Needs 8, 5 available");
      expect(lineStockText(stock(0, 5, 5), status), status).toBeNull();
    }
    expect(lineStockText(stock(0, 1200, 0), "AWAITING_STOCK")).toBe("Needs 1,200, 0 available");
    for (const status of ["CANCELLED", "SHIPPED", "READY_TO_SHIP"] as const) {
      expect(lineStockText(stock(0, 8, 5), status), status).toBeNull();
    }
  });
  it("says nothing without a product or stock control", () => {
    expect(lineStockText({ stock: null }, "NEW")).toBeNull();
  });
});

describe("the note form (spec 0018 AC-21)", () => {
  it("offers what the role may write, and starts hidden from the client", () => {
    for (const role of ROLES) {
      const client = role.startsWith("client");
      expect(
        noteTypeOptions(role).map((o) => o.label),
        role,
      ).toEqual(
        client
          ? ["Customer issue", "OK to dispatch"]
          : ["Internal", "Customer issue", "OK to dispatch"],
      );
      expect(emptyNote(role), role).toEqual({
        type: client ? "customer_issue" : "internal",
        text: "",
        show: false,
      });
    }
  });

  it("says plainly who will read it", () => {
    const hidden = "Only our team will see this. The client won't.";
    expect(audienceText({ type: "internal", show: false }, "admin")).toBe(hidden);
    expect(audienceText({ type: "customer_issue", show: false }, "admin")).toBe(hidden);
    expect(audienceText({ type: "customer_issue", show: true }, "admin")).toBe(
      "The client will see this, and it can't be taken back.",
    );
    // An Internal note is never shown, whatever the box said before.
    expect(audienceText({ type: "internal", show: true }, "admin")).toBe(hidden);
    expect(audienceText({ type: "customer_issue", show: false }, "client_admin")).toBe(
      "The warehouse team and everyone on your account will see this.",
    );
  });

  it("counts from 1,800 characters on, past the end too", () => {
    expect(counterText("x".repeat(1_799))).toBeNull();
    expect(counterText(` ${"x".repeat(1_800)} `)).toBe("1,800 of 2,000 characters");
    expect(counterText("x".repeat(2_001))).toBe("2,001 of 2,000 characters");
  });

  it("sends what was typed; a client is never asked about showing", () => {
    const draft = { type: "customer_issue", text: " Wrong size\n", show: true } as const;
    expect(readNote(draft, "operator")).toEqual({
      ok: true,
      body: { type: "customer_issue", body: "Wrong size", visibleToClient: true },
    });
    expect(readNote({ ...draft, type: "internal" }, "operator")).toMatchObject({
      body: { visibleToClient: false },
    });
    expect(readNote(draft, "client_admin")).toEqual({
      ok: true,
      body: { type: "customer_issue", body: "Wrong size" },
    });
    for (const text of ["", " \n", "x".repeat(2_001)]) {
      expect(readNote({ ...draft, text }, "operator")).toEqual({
        ok: false,
        errors: { body: "Write a note of up to 2,000 characters." },
      });
    }
  });

  it("puts a refusal under its field, else on the form", () => {
    const refused = (code: string, details?: unknown) =>
      noteErrors(new ApiFailure(422, code, "Server says no", details));
    const at = (path: string) => refused("VALIDATION_FAILED", { issues: [{ path }] });
    expect(at("body")).toEqual({ body: "Write a note of up to 2,000 characters." });
    expect(Object.keys(at("visibleToClient"))).toEqual(["visibleToClient"]);
    expect(at("idempotency-key")).toEqual({ form: "Server says no" });
    expect(refused("NOTE_TYPE_NOT_ALLOWED")).toEqual({ type: "Server says no" });
    expect(refused("NOTE_REQUEST_KEY_CONFLICT")).toEqual({ form: "Server says no" });
  });

  it("after an unclear try only a saved note or a taken key settles it", () => {
    const refused = (status: number, code: string) => new ApiFailure(status, code, "x");
    const taken = refused(409, "NOTE_REQUEST_KEY_CONFLICT");
    expect([noteAnswer(taken, false), noteAnswer(taken, true)]).toEqual(["exists", "exists"]);
    for (const error of [new ApiTimeout(true), new TypeError("lost"), refused(500, "X")]) {
      expect([noteAnswer(error, false), noteAnswer(error, true)]).toEqual(["unclear", "unclear"]);
    }
    // Another person may be asking by now: a no to them says nothing about the first try.
    for (const [status, code] of [
      [401, "UNAUTHENTICATED"],
      [403, "FORBIDDEN"],
      [404, "NOT_FOUND"],
      [422, "NOTE_TYPE_NOT_ALLOWED"],
      [422, "VALIDATION_FAILED"],
    ] as const) {
      const error = refused(status, code);
      expect([noteAnswer(error, false), noteAnswer(error, true)], code).toEqual([
        "refused",
        "unclear",
      ]);
    }
  });

  it("after no clear answer, says what Check again does", () => {
    expect(noteUnclearText(new ApiTimeout(true))).toBe(
      "The note may not be saved. Check again asks once more and never adds it twice.",
    );
    expect(noteUnclearText(new ApiFailure(401, "UNAUTHENTICATED", "x"))).toContain(
      "sign in again in a new tab first",
    );
    // The server refuses the person, the order or the words before it looks for the key, so
    // asking again never tells: the form must not keep somebody waiting.
    for (const status of [403, 404, 422]) {
      expect(noteUnclearText(new ApiFailure(status, "X", "x")), String(status)).toBe(
        "The note may not be saved. Check again can't tell right now. Reload the page and look at the notes before you add it again.",
      );
    }
    expect(noteUnclearText(new ApiFailure(429, "X", "x"))).toContain("Check again asks once more");
  });
});
