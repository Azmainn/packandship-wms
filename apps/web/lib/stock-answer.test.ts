import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type OrderDetail, orderDetailKeys } from "./order-detail";
import { orderKeys } from "./orders";
import { awaitsStockAnswer, stockAnswerSlow, watchStockAnswer } from "./stock-answer";

// Spec 0021 AC-25. The browser half (the toasts, the lists on screen) is in
// `e2e/stock-reservation.spec.ts`.
const ID = "0b6f1c2e-0000-4000-8000-000000000001";
const PENDING: OrderDetail = {
  id: ID,
  number: "PS-000123",
  status: "NEW",
  orderVersion: 1,
  source: "manual",
  placedAt: "2026-12-28T10:00:00.000Z",
  servicePromise: null,
  tags: [],
  client: { id: "0b6f1c2e-0000-4000-8000-000000000002", code: "MAPLE", name: "Maple Orders" },
  store: { id: "0b6f1c2e-0000-4000-8000-000000000003", name: "Manual and CSV", channel: "manual" },
  payment: { gated: false, paid: false },
  shippingOnly: false,
  stockState: "pending",
  blockers: ["stock_pending"],
  addressProblems: [],
  hold: null,
  shipTo: {
    name: "Jane Doe",
    company: null,
    address1: "1 Main St",
    address2: null,
    city: "Austin",
    region: "TX",
    postalCode: "78701",
    country: "US",
    phone: null,
    email: null,
    unreadable: false,
  },
  lines: [],
};
const READY: OrderDetail = {
  ...PENDING,
  status: "READY_TO_SHIP",
  stockState: "reserved",
  blockers: [],
  orderVersion: 2,
};

describe("awaitsStockAnswer", () => {
  it("is true only for New with the stock check and nothing else", () => {
    expect(awaitsStockAnswer(PENDING)).toBe(true);
    for (const other of [
      { blockers: [] },
      { blockers: ["stock_short" as const] },
      { blockers: ["address_incomplete" as const, "stock_pending" as const] },
      { status: "ON_HOLD" as const },
      { status: "AWAITING_STOCK" as const, blockers: ["stock_short" as const] },
      { status: "READY_TO_SHIP" as const, blockers: [] },
    ]) {
      expect(awaitsStockAnswer({ ...PENDING, ...other }), JSON.stringify(other)).toBe(false);
    }
  });
});

describe("watchStockAnswer", () => {
  const answer = (status: number, body: unknown) => () =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));
  const reads = vi.fn<(url: string) => Promise<Response>>();
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.useFakeTimers();
    reads.mockReset().mockImplementation(answer(200, PENDING));
    vi.stubGlobal("fetch", reads);
    queryClient = new QueryClient();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  const seconds = (n: number) => vi.advanceTimersByTimeAsync(n * 1_000);

  it("reads every 2 seconds until the answer, then shows it everywhere and stops", async () => {
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const tell = vi.fn();
    watchStockAnswer(queryClient, PENDING, tell);
    await seconds(1.9);
    expect(reads).toHaveBeenCalledTimes(0);
    await seconds(2.2);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(reads.mock.calls[0]![0]).toBe(`/api/v1/orders/${ID}`);
    expect(tell).not.toHaveBeenCalled();
    reads.mockImplementation(answer(200, READY));
    await seconds(2);
    expect(tell.mock.calls).toEqual([[READY]]);
    expect(queryClient.getQueryData(orderDetailKeys.detail(ID))).toEqual(READY);
    expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
      orderKeys.lists,
      orderDetailKeys.history(ID),
    ]);
    await seconds(60);
    expect(reads).toHaveBeenCalledTimes(3);
  });

  it("says that it takes longer after 15 reads, and reads no more", async () => {
    const tell = vi.fn();
    watchStockAnswer(queryClient, PENDING, tell);
    await seconds(29);
    expect(tell).not.toHaveBeenCalled();
    await seconds(120);
    expect(tell.mock.calls).toEqual([[null]]);
    expect(reads).toHaveBeenCalledTimes(15);
    expect(stockAnswerSlow("PS-000123")).toBe(
      "Order PS-000123 saved. The stock check is taking longer than usual.",
    );
    // Asked again later, it starts again.
    watchStockAnswer(queryClient, PENDING);
    await seconds(2);
    expect(reads).toHaveBeenCalledTimes(16);
  });

  it("runs once per order, and tells every save that joined", async () => {
    const [first, second] = [vi.fn(), vi.fn()];
    watchStockAnswer(queryClient, PENDING); // the drawer
    watchStockAnswer(queryClient, PENDING, first);
    watchStockAnswer(queryClient, PENDING, second);
    await seconds(2);
    expect(reads).toHaveBeenCalledTimes(1);
    reads.mockImplementation(answer(200, READY));
    await seconds(2);
    expect(first.mock.calls).toEqual([[READY]]);
    expect(second.mock.calls).toEqual([[READY]]);
  });

  it("does nothing for an order that awaits no answer", async () => {
    watchStockAnswer(queryClient, READY, vi.fn());
    await seconds(60);
    expect(reads).not.toHaveBeenCalled();
  });

  it("goes on after a read that failed, and stops when the order is out of reach", async () => {
    const tell = vi.fn();
    reads.mockImplementationOnce(() => Promise.reject(new TypeError("offline")));
    reads.mockImplementationOnce(answer(500, { code: "INTERNAL", message: "Fault" }));
    watchStockAnswer(queryClient, PENDING, tell);
    await seconds(4);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(tell).not.toHaveBeenCalled();
    reads.mockImplementation(answer(404, { code: "NOT_FOUND", message: "Order not found" }));
    await seconds(60);
    expect(reads).toHaveBeenCalledTimes(3);
    expect(tell.mock.calls).toEqual([[null]]);
  });

  it("never puts an older read over what a save brought meanwhile", async () => {
    const tell = vi.fn();
    const held = { ...READY, status: "ON_HOLD" as const, orderVersion: 3 };
    watchStockAnswer(queryClient, PENDING, tell);
    queryClient.setQueryData(orderDetailKeys.detail(ID), held);
    await seconds(2);
    expect(queryClient.getQueryData(orderDetailKeys.detail(ID))).toEqual(held);
    expect(tell.mock.calls).toEqual([[held]]);
  });

  it("does not survive the page: signed out or another person, it reads and says nothing", async () => {
    let person: string | null = "person-1";
    vi.stubGlobal("document", {
      querySelector: () => (person === null ? null : { getAttribute: () => person }),
    });
    const tell = vi.fn();
    watchStockAnswer(queryClient, PENDING, tell);
    await seconds(2);
    expect(reads).toHaveBeenCalledTimes(1);
    person = null;
    await seconds(60);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(tell).not.toHaveBeenCalled();
  });
});
