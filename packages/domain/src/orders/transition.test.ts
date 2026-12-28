import { describe, expect, it } from "vitest";
import {
  type EarlyOrderStatus,
  HOLD_REASONS,
  IllegalTransitionError,
  ORDER_COMMANDS,
  ORDER_SOURCES,
  ORDER_STATUSES,
  type OrderCommand,
  type OrderFacts,
  type OrderState,
  readiness,
  READINESS_BLOCKERS,
  type ReadinessBlocker,
  type StockState,
  stockWanted,
  transition,
} from "./index";

type Facts = OrderFacts & { stockState: StockState };
const ready: Facts = {
  source: "shopify",
  channelPaid: true,
  insideArea: true,
  addressComplete: true,
  allLinesMapped: true,
  clientActive: true,
  shippingOnly: false,
  stockState: "reserved",
};

/** Every gate that can fail today. The store's hold gets its fact with the backfill (spec 0022). */
type Gate = Exclude<ReadinessBlocker, "channel_hold">;
const GATES = READINESS_BLOCKERS.filter((gate): gate is Gate => gate !== "channel_hold");

/** The one fact that makes each gate fail. */
const FAILS: Record<Gate, Partial<Facts>> = {
  outside_area: { insideArea: false },
  unpaid: { channelPaid: false },
  address_incomplete: { addressComplete: false },
  sku_unmapped: { allLinesMapped: false },
  client_inactive: { clientActive: false },
  stock_pending: { stockState: "pending" },
  stock_short: { stockState: "short" },
};

describe("readiness (spec 0013 AC-3)", () => {
  it("no failing gate is Ready to ship", () => {
    expect(readiness(ready, "NEW")).toEqual({ blockers: [], target: "READY_TO_SHIP" });
  });

  it.each(GATES)("%s alone", (gate) => {
    expect(readiness({ ...ready, ...FAILS[gate] }, "NEW")).toEqual({
      blockers: [gate],
      target: gate === "stock_short" ? "AWAITING_STOCK" : "NEW",
    });
  });

  it("every pair fails both gates in the fixed order and stays New", () => {
    for (const [i, a] of GATES.entries()) {
      for (const b of GATES.slice(i + 1)) {
        if (a === "stock_pending" && b === "stock_short") continue; // one stored answer
        expect(readiness({ ...ready, ...FAILS[b], ...FAILS[a] }, "NEW"), `${a} ${b}`).toEqual({
          blockers: [a, b],
          target: "NEW",
        });
      }
    }
  });

  it("gates every channel on payment, also one added later, and never a direct source", () => {
    const unpaid = (source: string) =>
      readiness({ ...ready, source, channelPaid: false }, "NEW").blockers;
    for (const source of ORDER_SOURCES) {
      expect(unpaid(source), source).toEqual(
        source === "manual" || source === "csv" ? [] : ["unpaid"],
      );
    }
    expect(unpaid("etsy")).toEqual(["unpaid"]);
  });

  it("a shipping only client never waits for stock", () => {
    for (const stockState of ["pending", "short", "reserved"] as const) {
      expect(readiness({ ...ready, shippingOnly: true, stockState }, "NEW").target).toBe(
        "READY_TO_SHIP",
      );
    }
  });

  it("AC-4: an inactive client stops New and On hold only", () => {
    const from = (status: EarlyOrderStatus) => readiness({ ...ready, clientActive: false }, status);
    expect(from("NEW").blockers).toEqual(["client_inactive"]);
    expect(from("ON_HOLD").blockers).toEqual(["client_inactive"]);
    expect(from("AWAITING_STOCK")).toEqual({ blockers: [], target: "READY_TO_SHIP" });
    expect(from("READY_TO_SHIP")).toEqual({ blockers: [], target: "READY_TO_SHIP" });
  });
});

/** An order whose every gate passes, unless told otherwise. */
const order = (over: Partial<OrderState> = {}, facts: Partial<OrderFacts> = {}): OrderState => ({
  status: "NEW",
  holdReason: over.status === "ON_HOLD" ? "other" : null,
  stockState: "reserved",
  blockers: [],
  facts: { ...ready, ...facts },
  ...over,
});
const user = { actor: "user" } as const;
const system = { actor: "system" } as const;

describe("transition: recheck", () => {
  const recheck = { type: "recheck", cause: "client_change", ...system } as const;

  it("moves an early order to what the gates say, and back", () => {
    expect(transition(order({ blockers: ["client_inactive"] }), recheck)).toEqual({
      changed: true,
      status: "READY_TO_SHIP",
      holdReason: null,
      stockState: "reserved",
      blockers: [],
    });
    expect(
      transition(order({ status: "READY_TO_SHIP" }, { addressComplete: false }), recheck),
    ).toMatchObject({ changed: true, status: "NEW", blockers: ["address_incomplete"] });
    expect(
      transition(order({ status: "READY_TO_SHIP", stockState: "short" }), recheck),
    ).toMatchObject({ changed: true, status: "AWAITING_STOCK", blockers: ["stock_short"] });
  });

  it("says so when nothing changed", () => {
    expect(transition(order({ status: "READY_TO_SHIP" }), recheck).changed).toBe(false);
    expect(
      transition(order({ blockers: ["unpaid"] }, { channelPaid: false }), recheck).changed,
    ).toBe(false);
  });

  it("a new reason with the same status is a change", () => {
    expect(
      transition(order({ blockers: ["unpaid"] }, { addressComplete: false }), recheck),
    ).toMatchObject({ changed: true, status: "NEW", blockers: ["address_incomplete"] });
  });

  it("AC-4: a pause moves no order back", () => {
    const paused = { clientActive: false };
    for (const o of [
      order({ status: "READY_TO_SHIP" }, paused),
      order({ status: "AWAITING_STOCK", stockState: "short", blockers: ["stock_short"] }, paused),
    ]) {
      expect(transition(o, recheck)).toMatchObject({ changed: false, status: o.status });
    }
  });

  it("a held order keeps its status and only updates its reasons", () => {
    expect(
      transition(order({ status: "ON_HOLD" }, { clientActive: false }), recheck),
    ).toMatchObject({ changed: true, status: "ON_HOLD", blockers: ["client_inactive"] });
    expect(transition(order({ status: "ON_HOLD" }), recheck).changed).toBe(false);
  });
});

type Command = OrderCommand["type"];
const COMMANDS = ORDER_COMMANDS.filter((c): c is Command => c !== "import");
/** A command as sent, with a plain hold reason and the actor that may do everything. */
const send = (type: Command): Parameters<typeof transition>[1] =>
  type === "hold"
    ? { type, reason: "customer_request", ...user }
    : type === "recheck"
      ? { type, cause: "payment", ...user }
      : { type, ...user };
const outcome = (state: OrderState, command: Parameters<typeof transition>[1]): string => {
  try {
    return transition(state, command).status;
  } catch (e) {
    if (e instanceof IllegalTransitionError) return e.code;
    throw e;
  }
};

describe("the status table (spec 0013 AC-2)", () => {
  // Written out by hand from the spec, so the code's own table is not its own judge.
  const EARLY = ["NEW", "AWAITING_STOCK", "READY_TO_SHIP"];
  const LEGAL: Partial<Record<Command, readonly string[]>> = {
    recheck: [...EARLY, "ON_HOLD"],
    stock_reserved: [...EARLY, "ON_HOLD"],
    stock_short: [...EARLY, "ON_HOLD"],
    hold: EARLY,
    release: ["ON_HOLD"],
    cancel: [...EARLY, "ON_HOLD"],
  };
  const DECLARED: Partial<Record<Command, readonly string[]>> = {
    claim: ["READY_TO_SHIP"],
    label_purchased: ["PROCESSING", "PARTIALLY_SHIPPED"],
    label_voided: ["SHIPPED"],
    delivered: ["SHIPPED"],
    rma_created: ["SHIPPED"],
  };
  const cells = COMMANDS.flatMap((command) =>
    ORDER_STATUSES.map((status) => ({
      command,
      status,
      kind: LEGAL[command]?.includes(status)
        ? "legal"
        : DECLARED[command]?.includes(status)
          ? "declared"
          : command === "hold" && status === "ON_HOLD"
            ? "by reason"
            : "illegal",
    })),
  );

  it("has 110 cells: 20 legal, 1 by reason, 6 declared, 83 illegal", () => {
    const count = (kind: string) => cells.filter((c) => c.kind === kind).length;
    expect(cells).toHaveLength(110);
    expect(["legal", "by reason", "declared", "illegal"].map(count)).toEqual([20, 1, 6, 83]);
  });

  it("every refused cell throws its code, whoever asks", () => {
    for (const { command, status, kind } of cells) {
      if (kind !== "declared" && kind !== "illegal") continue;
      for (const actor of [user, system]) {
        expect(
          outcome(order({ status }), { ...send(command), ...actor }),
          `${command} ${status}`,
        ).toBe(kind === "declared" ? "TRANSITION_NOT_WIRED" : "ILLEGAL_TRANSITION");
      }
    }
  });

  it("every legal cell gives exactly the result of the table, for each outcome of the gates", () => {
    const worlds = [
      { facts: {}, blockers: [], target: "READY_TO_SHIP" },
      { facts: { shippingOnly: true }, blockers: [], target: "READY_TO_SHIP" },
      { facts: { addressComplete: false }, blockers: ["address_incomplete"], target: "NEW" },
    ] as const;
    let checked = 0;
    for (const { command, status, kind } of cells) {
      if (kind !== "legal") continue;
      checked++;
      for (const world of worlds) {
        const state = order({ status, blockers: ["sku_unmapped"] }, world.facts);
        const result = transition(state, send(command));
        const label = `${command} ${status} ${world.blockers.join()}`;
        if (command === "hold" || command === "cancel") {
          // No gate decision: the stored reasons and the stock answer stay.
          expect(result, label).toEqual({
            changed: true,
            status: command === "hold" ? "ON_HOLD" : "CANCELLED",
            holdReason: command === "hold" ? "customer_request" : null,
            stockState: "reserved",
            blockers: ["sku_unmapped"],
          });
          continue;
        }
        const short = command === "stock_short";
        const shippingOnly = "shippingOnly" in world.facts;
        const blockers =
          short && !shippingOnly ? [...world.blockers, "stock_short"] : world.blockers;
        const target = blockers.join() === "stock_short" ? "AWAITING_STOCK" : world.target;
        const stays = status === "ON_HOLD" && command !== "release";
        expect(result, label).toEqual({
          changed: true,
          status: stays ? "ON_HOLD" : target,
          holdReason: stays ? "other" : null,
          stockState: short ? "short" : "reserved",
          blockers,
        });
      }
    }
    expect(checked).toBe(20);
  });

  it("is this table, and a change to it is reviewed", () => {
    const table = COMMANDS.map(
      (command) =>
        `${command}: ${ORDER_STATUSES.map(
          (status) => `${status} -> ${outcome(order({ status }), send(command))}`,
        )
          .filter((cell) => !cell.endsWith("ILLEGAL_TRANSITION"))
          .join(", ")}`,
    );
    const request = { type: "hold", reason: "cancellation_requested", ...user } as const;
    table.push(`hold, by reason: ON_HOLD -> ${outcome(order({ status: "ON_HOLD" }), request)}`);
    expect(table).toMatchInlineSnapshot(`
      [
        "recheck: NEW -> READY_TO_SHIP, READY_TO_SHIP -> READY_TO_SHIP, ON_HOLD -> ON_HOLD, AWAITING_STOCK -> READY_TO_SHIP",
        "stock_reserved: NEW -> READY_TO_SHIP, READY_TO_SHIP -> READY_TO_SHIP, ON_HOLD -> ON_HOLD, AWAITING_STOCK -> READY_TO_SHIP",
        "stock_short: NEW -> AWAITING_STOCK, READY_TO_SHIP -> AWAITING_STOCK, ON_HOLD -> ON_HOLD, AWAITING_STOCK -> AWAITING_STOCK",
        "hold: NEW -> ON_HOLD, READY_TO_SHIP -> ON_HOLD, AWAITING_STOCK -> ON_HOLD",
        "release: ON_HOLD -> READY_TO_SHIP",
        "cancel: NEW -> CANCELLED, READY_TO_SHIP -> CANCELLED, ON_HOLD -> CANCELLED, AWAITING_STOCK -> CANCELLED",
        "claim: READY_TO_SHIP -> TRANSITION_NOT_WIRED",
        "label_purchased: PROCESSING -> TRANSITION_NOT_WIRED, PARTIALLY_SHIPPED -> TRANSITION_NOT_WIRED",
        "label_voided: SHIPPED -> TRANSITION_NOT_WIRED",
        "delivered: SHIPPED -> TRANSITION_NOT_WIRED",
        "rma_created: SHIPPED -> TRANSITION_NOT_WIRED",
        "hold, by reason: ON_HOLD -> ON_HOLD",
      ]
    `);
  });
});

describe("transition: a recheck after an edit or a new SKU match (AC-17)", () => {
  const recheck = (cause: "edited" | "sku_mapping" | "payment", resetStock?: boolean) =>
    ({ type: "recheck", cause, resetStock, ...system }) as const;

  it("an edit is always a change, also of a held order that stays as it is", () => {
    for (const status of ["READY_TO_SHIP", "ON_HOLD"] as const) {
      expect(transition(order({ status }), recheck("edited"))).toMatchObject({
        changed: true,
        status,
        stockState: "reserved",
        blockers: [],
      });
      expect(transition(order({ status }), recheck("payment")).changed).toBe(false);
    }
  });

  it("resetStock, and every new SKU match, forgets the stock answer", () => {
    for (const command of [
      recheck("edited", true),
      recheck("payment", true),
      recheck("sku_mapping"),
      recheck("sku_mapping", false),
    ]) {
      expect(transition(order({ status: "READY_TO_SHIP" }), command)).toMatchObject({
        changed: true,
        status: "NEW",
        stockState: "pending",
        blockers: ["stock_pending"],
      });
      expect(transition(order({ status: "ON_HOLD" }), command)).toMatchObject({
        status: "ON_HOLD",
        holdReason: "other",
        stockState: "pending",
      });
    }
    expect(transition(order({ status: "READY_TO_SHIP" }), recheck("edited", false))).toMatchObject({
      status: "READY_TO_SHIP",
      stockState: "reserved",
    });
  });
});

describe("stockWanted (AC-16)", () => {
  it("New with only the stock check left, or Awaiting stock, and never shipping only", () => {
    const wanted = (status: OrderState["status"], blockers: ReadinessBlocker[]) =>
      stockWanted({ status, blockers }, false);
    expect(wanted("NEW", ["stock_pending"])).toBe(true);
    expect(wanted("AWAITING_STOCK", ["stock_short"])).toBe(true);
    expect(wanted("NEW", [])).toBe(false);
    expect(wanted("NEW", ["unpaid"])).toBe(false);
    expect(wanted("NEW", ["unpaid", "stock_pending"])).toBe(false);
    for (const status of ORDER_STATUSES) {
      if (status === "NEW" || status === "AWAITING_STOCK") continue;
      expect(wanted(status, ["stock_pending"]), status).toBe(false);
    }
    expect(stockWanted({ status: "NEW", blockers: ["stock_pending"] }, true)).toBe(false);
  });
});

describe("transition: hold, release, cancel and the stock answers", () => {
  it("AC-6: over a hold only a cancellation request, once, and nothing over a request", () => {
    for (const current of HOLD_REASONS) {
      for (const reason of HOLD_REASONS) {
        const legal = reason === "cancellation_requested" && current !== "cancellation_requested";
        for (const actor of [user, system]) {
          const state = order({ status: "ON_HOLD", holdReason: current, blockers: ["unpaid"] });
          const run = () => transition(state, { type: "hold", reason, ...actor });
          if (legal) {
            expect(run(), `${reason} over ${current}`).toEqual({
              changed: true,
              status: "ON_HOLD",
              holdReason: reason,
              stockState: "reserved",
              blockers: ["unpaid"],
            });
          } else {
            expect(run, `${reason} over ${current}`).toThrow(
              expect.objectContaining({ code: "ILLEGAL_TRANSITION" }),
            );
          }
        }
      }
    }
  });

  it("AC-6: a release goes where the gates say now, never back to a remembered status", () => {
    const release = { type: "release", ...user } as const;
    const from = (stockState: StockState, facts: Partial<OrderFacts> = {}) =>
      transition(order({ status: "ON_HOLD", stockState }, facts), release);
    expect(from("reserved")).toMatchObject({ status: "READY_TO_SHIP", holdReason: null });
    expect(from("short")).toMatchObject({ status: "AWAITING_STOCK", blockers: ["stock_short"] });
    expect(from("reserved", { clientActive: false })).toMatchObject({
      status: "NEW",
      blockers: ["client_inactive"],
    });
  });

  it("AC-7: the system may hold, never release or cancel", () => {
    const hold = { type: "hold", reason: "payment_or_fraud_check", ...system } as const;
    expect(outcome(order(), hold)).toBe("ON_HOLD");
    for (const type of ["release", "cancel"] as const) {
      expect(outcome(order({ status: "ON_HOLD" }), { type, ...system })).toBe("ACTOR_NOT_ALLOWED");
      // The table wins when both refuse.
      expect(outcome(order({ status: "SHIPPED" }), { type, ...system })).toBe("ILLEGAL_TRANSITION");
    }
    expect(outcome(order(), { type: "release", ...system })).toBe("ILLEGAL_TRANSITION");
  });

  it("a stock answer equal to the stored one changes nothing", () => {
    const short = order({
      status: "AWAITING_STOCK",
      stockState: "short",
      blockers: ["stock_short"],
    });
    expect(transition(short, { type: "stock_short", ...system }).changed).toBe(false);
    expect(transition(short, { type: "stock_reserved", ...system })).toMatchObject({
      changed: true,
      status: "READY_TO_SHIP",
    });
  });
});
