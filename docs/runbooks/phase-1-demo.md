# Phase 1 demo on staging

A walk through of what Phase 1 has built so far, for Ayaz, on free staging. About 45 minutes. Each step says who signs in, what to click and what you should see. If a step shows something else, note the step number and what you saw; that is the useful part.

What is in it: everything merged on `main` up to 29 Dec 2026 (see `CHANGELOG.md`, "Unreleased: Phase 1"). What is not in it yet: the CSV import screens (#162), the Shopify order backfill (#157), address and item edits (#164) and Shopify webhooks (spec 0026).

**Made up data only.** Every shop, person and address below is invented. Use `example.com` emails, which never reach anyone. Never type a real customer, a real address, a secret or a token into staging, and don't paste any of them into this file.

## Before you start

1. **Check `main` is green.** On GitHub, the newest commit on `main` has a green tick.
2. **Redeploy staging.** Render, service `pns-staging-free`, **Manual Deploy > Deploy latest commit**. Wait for **Live**. The full steps are in `docs/runbooks/staging-free.md`, section 3.
3. **Deploy order.** The API goes before the web app, because the orders list now reads new fields (`orderVersion`, `hold.by`, from #158). Free staging runs both in one service, so one deploy covers both. On the paid setup later, deploy the API first, then the web app.
4. **Data keys.** Both `DATA_ENCRYPTION_KEYS` and `DATA_INDEX_KEY` must be set in the service's environment, or the new version won't start (the old one keeps running and the log names the missing key). The worker needs them too. Never change them once orders exist.
5. **Check the version.** `/healthz` and `/api/health` on the staging address show the same, new `commit`.
6. **Two browsers.** Keep a normal window for the admin and a private window for each invited person, so sessions don't mix. If an old tab says someone else signed in, that is the new guard (#134): reload it.

## The cast (all made up)

| Who | Role | Email |
| --- | --- | --- |
| You | admin | your staging admin |
| Dana Reyes | supervisor | `dana@example.com` |
| Sam Ortiz | client admin of Juniper Tea Co. | `sam@juniper.example.com` |
| Lee Park | finance | `lee@example.com` |

Clients: **Juniper Tea Co.** (we keep its stock) and **Copper Kettle Goods** (shipping only).

## A. Admin: clients, stores and people

1. **Sign in as admin** with your password and two factor code. You see Overview and the left menu, with Orders, Inventory, Store management and User management.
2. **Store management > New client.** Name `Juniper Tea Co.`, a made up US return address (for example `100 Sample Street, Springfield, IL 62701`). Save. The client drawer opens with its setup list.
3. **Add a store** in Juniper's drawer: **Add store**, name `Juniper Tea Shop`, shop address `juniper-tea-demo.myshopify.com`. It shows "Not connected". Don't connect it (see step 27).
4. **New client** `Copper Kettle Goods`, then **Edit client** and turn on shipping only. Save. Use the search and the status filter on Store management to find each client.
5. **Invite people.** In Juniper's drawer, **Invite user**: Sam Ortiz as client admin. Then from User management, **Invite someone**: Dana Reyes as supervisor, Lee Park as finance. Email is log only on staging: in Render, `pns-staging-free` > **Logs**, search `mail:log` to find each link. Keep the links for parts C to E.

## B. Admin: products, stock and orders

6. **Inventory > New product** for Juniper: SKU `JT-SENCHA-100`, name `Sencha tin 100 g`, a made up barcode, weight and size. Add a second one, `JT-OOLONG-50`, `Oolong tin 50 g`.
7. **Try a duplicate.** Add `JT-SENCHA-100` again for Juniper: it is refused. Add the same SKU for Copper Kettle Goods: it is accepted, because SKUs are per client.
8. **Opening stock.** Inventory > **Stock** tab > **Opening stock**. Juniper, `JT-SENCHA-100` = 3, `JT-OOLONG-50` = 10. Confirm. The Stock tab shows On hand 3 and 10. Try another opening count for the same product: it is refused as already counted.
9. **Correct stock.** Open `JT-OOLONG-50`, **Correct stock**, remove 1 with the reason "Damaged". Try to remove 50: it is refused (stock never goes below zero). The history shows who, when and why.
10. **Orders > New order.** Client Juniper, 2 of `JT-SENCHA-100`, ship to `Alex Rivera, 200 Example Road, Madison, WI 53703`. Save. A message goes from "Checking stock." to the answer, and the order shows under **Ready to ship**. On the Stock tab Sencha now shows Reserved 2 and Available 1.
11. **One too many.** Another order, 2 of `JT-SENCHA-100`, ship to `Jordan Lee, 300 Placeholder Lane, Austin, TX 78701`. It waits in Awaiting stock: find it on **All orders** with its reason. Open it: the line shows what it needs (2) and what is available (1).
12. **Stock arrives.** Correct `JT-SENCHA-100` by adding 5, reason "Found in the back room". The waiting order moves to Ready to ship by itself (refresh the list).
13. **An incomplete order.** New order for Juniper, leave out the ZIP, and add a typed line `Gift card` that is not in the catalog. You get a warning; choose **Save anyway**. The order is on All orders with the reasons it waits, never on Ready to ship.
14. **Complete it.** Open that order's drawer. Fill in the missing address, then match the typed line to `JT-OOLONG-50` with **Match product**. Its checks run again, and it moves to Ready to ship.
15. **Notes.** In any order's drawer, **Add note**: one staff only note ("Fragile, pack with extra paper"), and one the client may see ("Ships Monday"). The form says who will see each one. The newest note shows on the order's row. There is no way to edit or delete a note.
16. **Hold and release.** In a drawer, **Hold** with a reason. The **On hold** tab shows the reason, how long ago and who placed it ("Overdue" appears after 24 hours). Then pick two orders on Ready to ship, **Hold** them in bulk, go to On hold, pick both and **Release**: the answer says how many were released, and why any could not be.
17. **Cancel.** Open the order from step 10, **Cancel order**, give a reason. The Stock tab shows Sencha's Available go back up by 2.
18. **Find orders.** On All orders, use the store filter, the time range and the Product filter. Reload the page: the filters stay (they are in the address bar). Search `Rivera`: the order from step 10 comes up, and the address bar holds no search words.
19. **Saved view.** **Views > Save view**, name `Juniper this week`. Clear the filters, then open the view: it comes back exactly.
20. **By SKU.** On Ready to ship, switch from List to **By SKU**. You see one card per product with its order and unit counts. Open the Sencha card: the list shows only those orders, with "Only this product" on the Product filter.
21. **Outside our area.** On All orders, the filter for "Outside our area" exists. It stays empty for now, because such orders come from Shopify, which isn't connected yet.

## C. Client admin: Sam Ortiz

22. **Accept Sam's invite** in a private window, choose a password and set up two factor. Sam sees only Juniper Tea Co.: its orders, its products and the number on hand, but no stock history and no Store management.
23. **What a client sees in an order.** Open an order with notes: Sam sees "Ships Monday" but not the staff only note, and sees the organization's name, never a staff member's name. Sam then chooses **Request cancellation** on one Ready to ship order, with a reason.

## D. Admin: answer the request

24. **Decline it.** Back as admin, open that order. It shows only **Confirm cancellation** and **Decline**. Choose **Decline** with a reason. In Sam's window, after a refresh, the order has a note "Cancellation declined: (your reason)".

## E. Supervisor and finance

25. **Dana (supervisor).** Accept the invite in a new private window. Dana can add products, correct stock, place and release holds, but sees no User management and no Store management.
26. **Lee (finance).** Accept the invite (finance needs two factor). Customer names and addresses are masked and say "Shown in part". Search finds orders by order number only, not by a customer's name.

## F. Admin: users, archive and Shopify

27. **Shopify connect, only if the Shopify app is ready** (ADR 0006, "What Ayaz sets up for Shopify"). In Juniper's drawer, connect the test store with the app's two keys, approve once in Shopify, and check its products appear for matching. Type the keys straight into the form; never paste them anywhere else. If the app isn't ready, skip this step.
28. **Change a role.** User management, Dana, **Edit role and access**, make Dana an operator. In Dana's window, after a refresh, **Correct stock** is gone (operators only look). Try to deactivate your own account: it is refused.
29. **Deactivate Lee.** Lee's window loses its session on the next click. **Reactivate** brings Lee back.
30. **Archive rules.** Try to archive Juniper Tea Co.: it is refused, because it has open orders and stock on hand. Archive Copper Kettle Goods: it works. **Restore** it again.

## After the demo

- Write down any step that didn't match, with its number, and tell the session (or open a Phase 1 issue).
- Leave the made up data in place; the next demo can reuse it. The free database expires 30 days after it was made (`docs/runbooks/staging-free.md`, section 5).
