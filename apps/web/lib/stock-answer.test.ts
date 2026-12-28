import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type OrderDetail, orderDetailKeys } from "./order-detail";
import { orderKeys } from "./orders";
import { awaitsStockAnswer, stockAnswerSlow, tellInToast, watchStockAnswer } from "./stock-answer";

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
      orderDetailKeys.detail(ID),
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

  it("reads no more than 15 times, also when a save joins late", async () => {
    const [first, second] = [vi.fn(), vi.fn()];
    watchStockAnswer(queryClient, PENDING, first);
    await seconds(25);
    watchStockAnswer(queryClient, PENDING, second);
    await seconds(120);
    expect(reads).toHaveBeenCalledTimes(15);
    expect(first.mock.calls).toEqual([[null]]);
    expect(second.mock.calls).toEqual([[null]]);
  });

  it("gives up after about 30 seconds on a connection that stalls", async () => {
    const tell = vi.fn();
    reads.mockImplementation(() => new Promise(() => {}));
    watchStockAnswer(queryClient, PENDING, tell);
    await seconds(30);
    expect(tell).not.toHaveBeenCalled();
    await seconds(2);
    expect(tell.mock.calls).toEqual([[null]]);
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it("gives a save that joins a stalled one its own 30 seconds, and the drawer none", async () => {
    const [first, second] = [vi.fn(), vi.fn()];
    reads.mockImplementation(() => new Promise(() => {}));
    watchStockAnswer(queryClient, PENDING, first);
    await seconds(20);
    watchStockAnswer(queryClient, PENDING, second);
    await seconds(20);
    watchStockAnswer(queryClient, PENDING); // the drawer
    expect(first).not.toHaveBeenCalled();
    await seconds(12);
    expect(first.mock.calls).toEqual([[null]]);
    expect(second.mock.calls).toEqual([[null]]);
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

  it.each([401, 403, 404])("ends at once on a %i", async (status) => {
    // Signed out, a read opens the sign in page.
    vi.stubGlobal("window", { location: { assign: vi.fn(), pathname: "/orders", search: "" } });
    const tell = vi.fn();
    reads.mockImplementation(answer(status, { code: "REFUSED", message: "No" }));
    watchStockAnswer(queryClient, PENDING, tell);
    await seconds(2);
    expect(tell.mock.calls).toEqual([[null]]);
    await seconds(60);
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it("looks again after it dropped a running read, and has the order read once more", async () => {
    const key = orderDetailKeys.detail(ID);
    const held = { ...READY, status: "ON_HOLD" as const, orderVersion: 3 };
    // A hold lands in the cache in the moment between the check and the write.
    vi.spyOn(queryClient, "cancelQueries").mockImplementation(() => {
      queryClient.setQueryData(key, held);
      return Promise.resolve();
    });
    reads.mockImplementation(answer(200, READY));
    const tell = vi.fn();
    watchStockAnswer(queryClient, PENDING, tell);
    await seconds(2);
    expect(queryClient.getQueryData(key)).toEqual(held);
    expect(tell.mock.calls).toEqual([[held]]);
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it("lets a newer read win that it had to drop", async () => {
    const key = orderDetailKeys.detail(ID);
    const held = { ...READY, status: "ON_HOLD" as const, orderVersion: 3 };
    const detail = vi.fn<() => Promise<OrderDetail>>().mockResolvedValue(PENDING);
    const drawer = new QueryObserver(queryClient, { queryKey: key, queryFn: detail });
    const close = drawer.subscribe(() => {});
    await seconds(0);
    reads.mockImplementation(answer(200, READY));
    watchStockAnswer(queryClient, PENDING);
    await seconds(1);
    // A hold was saved: its read is on the way as the watcher's older one arrives.
    detail.mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue(held);
    void queryClient.invalidateQueries({ queryKey: key });
    await seconds(2);
    expect(detail).toHaveBeenCalledTimes(3);
    expect(queryClient.getQueryData(key)).toEqual(held);
    close();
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
    expect(tell.mock.calls).toEqual([["left"]]);
  });
});

describe("tellInToast", () => {
  const textOf = (order: OrderDetail | null) => (order ? order.status : "slow");
  const shown = () =>
    toast.getToasts().map((t) => ("title" in t ? [t.id, t.title, t.duration] : [t.id]));
  beforeEach(() => vi.stubGlobal("requestAnimationFrame", vi.fn()));
  afterEach(() => {
    toast.dismiss();
    vi.unstubAllGlobals();
  });

  it("changes the save's own toast, with the answer or without one", () => {
    const id = toast.success("Checking stock.", { duration: Infinity });
    tellInToast(id, textOf)(READY);
    expect(shown()).toEqual([[id, "READY_TO_SHIP", 10_000]]);
    tellInToast(id, textOf)(null);
    expect(shown()).toEqual([[id, "slow", 10_000]]);
  });

  it("does not bring back a toast that was closed", () => {
    const id = toast.success("Checking stock.", { duration: Infinity });
    toast.dismiss(id);
    tellInToast(id, textOf)(READY);
    expect(shown()).toEqual([]);
  });

  it("takes the toast away when the page is no longer that person's", () => {
    const id = toast.success("Checking stock.", { duration: Infinity });
    tellInToast(id, textOf)("left");
    expect(shown()).toEqual([]);
  });
});
