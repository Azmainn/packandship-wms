# Verify: free staging (spec 0007 amendment, AC-13 to AC-24)

22 Dec 2026. The real Docker image could not be built in the build session (the image
registries were blocked or limited), so this ran the same production build output, with the
real `start.sh` and `free-start.js`, in a container with the free plan's limits: 512 MB, no
swap, 0.1 CPU. The image itself is proven by the CI images job, which runs the same script,
`deploy/free/ci-check.sh`.

| AC | How | Result |
|---|---|---|
| 13 | `check-render-yaml.mjs render.free.yaml` | passes schema and the "stays free" rules |
| 14 | image content checks | CI only |
| 15 | first start and a restart on the same database | ready in 64 to 69 s; the restart changed nothing |
| 16 | `/proc/<pid>/environ` of every process, from outside | no owner login, password or first admin value; the web app has no login; the check first finds the API's own login |
| 17 | tests: two runs at once on an empty database, lock held too long, lock connection lost | pass |
| 18 | `docker stop`; killing the API | see CI |
| 19 | port 4000 inside and on the machine's other address | answers inside, refused outside; test for both settings |
| 20, 21 | tests, and one link after two starts | pass |
| 22 | heap after a forced clean up under 400 sign ins and 300 pages | API 55 MB, web 32 MB; caps 128 and 96 MB; no memory kill |
| 23 | `ci-check.sh` in the images job | CI |
| 24 | `docs/runbooks/staging-free.md` | written; its Render steps are walked when staging is created |

`pnpm run ci` passes (domain 63, db 88, api 179, worker 26, web 353, shared 10, email 5, spike 5).

**On the real image** (CI, commit `7b3887d`): ready after 57 seconds, at most 197 MB in use of 512,
exit 0 on a stop request, exit 1 when the API is killed. That run still had the sign in limit
on; later runs turn it off, so all 200 sign ins do the password work, and also check that a
start step that fails ends the container before any port opens.
