# NestJS Boilerplate

A production-shaped **NestJS 11 + Prisma 6** API starter. Authentication, authorization, uploads, mail, audit logs and API docs are already wired — clone it, point it at Postgres, and start building features instead of plumbing.

```
NestJS 11 · Prisma 6 · PostgreSQL · zod · JWT (refresh rotation) · TOTP 2FA
RBAC (company + project) · invitations · Cloudinary/S3 uploads + quotas · Brevo mail
Swagger · audit trail · health probes · Docker
```

---

## What is already built

| Area | What you get |
| --- | --- |
| **Auth** | Register, login, refresh with **idempotent rotation**, logout (this device), logout everywhere, password reset, password change, email verification, TOTP **2FA** setup/enable/disable/login, session list + revoke |
| **Authorization** | Company roles (`owner/admin/member/viewer`) and project roles (`owner/manager/member/viewer`), `entity.action` permissions, `@Permissions()`/`@Roles()` guards, service-level project access |
| **Workspaces** | Personal projects and company workspaces, memberships, invitations (hashed single-use tokens, 7-day expiry), role changes, offboarding that also clears project access |
| **Projects** | Project CRUD, project members, archived projects, filtering/search/sort/pagination |
| **Uploads** | Signed **direct uploads** to **Cloudinary or S3** (the API never buffers the file), private delivery by default, server-minted identity, provider-side verification, signed read URLs, per-workspace storage quotas, cleanup sweeper |
| **Mail** | Brevo REST adapter; logs instead of sending when unconfigured. Verification, reset, invitation and welcome templates |
| **Audit** | Best-effort `AuditLog` rows with secret redaction, company trail endpoint |
| **Ops** | Response envelope, error envelope with stable UPPER_SNAKE codes, request ids, request logging, slow-query logging, throttling, helmet, CORS, health/live/ready, Swagger UI, Dockerfile + compose |
| **Quality** | TypeScript strict-null checking, ESLint 9 flat config, Prettier, Jest unit tests, committed initial migration, seed script |

---

## Quick start

**Requirements:** Node.js 20+ and PostgreSQL 14+ (Docker is the easy path).

```bash
# 1. Database
docker compose up -d          # Postgres on localhost:5432

# 2. Environment
cp .env.example .env          # Windows: copy .env.example .env

# 3. Install + database
npm install
npm run db:setup              # prisma generate + migrate deploy + seed

# 4. Run
npm run start:dev
```

Open:

- API: <http://localhost:4000>
- Swagger UI: <http://localhost:4000/docs>
- Health: <http://localhost:4000/health>

**Seeded account**

| Email | Password |
| --- | --- |
| `admin@example.com` | `Admin123!` |

The seed creates a personal project, the **Acme Inc** company (you are owner) and a demo company project. Override with `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`.

`npm run db:setup` is safe to re-run: the seed upserts.

---

## Scripts

| Command | What it does |
| --- | --- |
| `npm run start:dev` | Nest watch mode |
| `npm run start:prod` | Run the compiled `dist/main.js` |
| `npm run build` | `prisma generate` + compile to `dist/` |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` / `lint:fix` | ESLint |
| `npm test` / `test:cov` | Jest |
| `npm run prisma:generate` | Regenerate the Prisma client |
| `npm run prisma:migrate` | `prisma migrate deploy` (production) |
| `npm run prisma:migrate:dev` | Create/apply a migration in development |
| `npm run seed` | Seed demo data |
| `npm run db:setup` | generate + migrate + seed |

---

## Project structure

```
prisma/
  schema.prisma              # single source of truth for the database
  migrations/                # committed initial migration
  seed.ts                    # demo owner + company + projects
src/
  main.ts                    # bootstrap: CORS, helmet, body limits, Swagger
  app.module.ts              # global guards, filter, interceptors, modules
  app.controller.ts          # GET / (service index)
  common/
    cloudinary/              # Cloudinary signing, lookup, destroy, URL helpers
    constants/               # enums (from Prisma $Enums), RBAC matrix
    crypto/                  # scrypt password hashing (no native deps)
    decorators/              # @Public, @Permissions, @Roles, @CurrentUser, @RawText
    dto/                     # shared pagination/list/param schemas
    filters/                 # AllExceptionsFilter -> error envelope
    guards/                  # JwtAuthGuard, RbacGuard, token verification
    health/                  # /health, /health/live, /health/ready
    interceptors/            # TransformInterceptor -> success envelope
    logging/                 # request id + request logging
    mail/                    # Brevo adapter + templates
    permissions/             # authoritative permission resolution
    pipes/                   # ZodValidationPipe
    prisma/                  # PrismaService + global module
    storage/                 # Cloudinary + S3 drivers, provider switch, quota
    swagger/                 # envelope/error schemas, zod -> OpenAPI
    types/                   # AuthenticatedUser, envelopes, ProjectAccess
    utils/                   # audit log, project access, slug, pagination
    workspace/               # resolves the company a request acts on
  modules/
    auth/                    # controller, service, token, sessions, 2FA, DTOs
    users/                   # profile + search
    companies/               # workspace CRUD + members
    invitations/             # invite / preview / accept / revoke
    projects/                # projects + project members
    media/                   # reserve/link/read/release/usage + sweeper
    audit/                   # company audit trail
```

Feature modules never import each other for infrastructure. `PrismaModule`, `StorageModule` and `StorageQuotaModule` are `@Global()`, so `PrismaService`, `PermissionService`, `WorkspaceService`, `StorageService` (Cloudinary or S3) and `StorageQuotaService` are injectable everywhere.

---

## Response contract

Every successful response is wrapped by `TransformInterceptor`:

```json
{ "success": true, "data": { }, "pagination": { "page": 1, "pageSize": 25, "total": 42, "totalPages": 2 } }
```

Every failure is normalized by `AllExceptionsFilter`:

```json
{ "success": false, "error": { "code": "INVALID_INVITATION_ROLE", "message": "A project invitation role must be one of: manager, member, viewer" } }
```

- Plain arrays pass through as `data`.
- `@RawText()` (or `@Res()`) bypasses the envelope — used by redirects.
- Validation failures are `400 VALIDATION_ERROR`, with the zod flatten in `error.details`.
- A bare Nest exception gets a code derived from its status (`404 NOT_FOUND`), never `INTERNAL_ERROR`.
- A Prisma `P2021`/`P2022` (schema drift) is logged with the missing column but the client gets a generic 500 — deployment internals are not leaked.

---

## Authentication

```
POST /auth/register            -> user + company? + tokens (also emails verification)
POST /auth/login               -> tokens, or { requires2FA, temporaryToken }
POST /auth/2fa/login           -> tokens (temporaryToken + TOTP code)
POST /auth/refresh             -> new pair (idempotent rotation)
POST /auth/logout              -> revoke this device
POST /auth/logout-all          -> revoke every device (bumps tokenVersion)
POST /auth/revoke-refresh      -> kill a family with only the refresh token (public)
POST /auth/forgot-password     -> emails a 30m reset link
POST /auth/reset-password      -> set password, revoke every session
POST /auth/change-password     -> current + new password, fresh pair for this device
POST /auth/verify-email        -> mark verified
POST /auth/resend-verification -> new link
GET  /auth/me                  -> profile + memberships
POST /auth/2fa/setup|enable|disable
GET  /auth/sessions            -> one row per device
DELETE /auth/sessions/:id
POST /auth/sessions/revoke-others
```

**How the token model stays honest**

- Access tokens are short-lived (`JWT_EXPIRES_IN`, default 15m) and carry a `jti` and a refresh-family id (`fam`).
- Refresh tokens are single-use and **rotated**; a replay inside the 2-minute grace window returns the exact pair that was issued (`refresh_rotations`), so a dropped response or two tabs never sign a user out. Once the successor has been used, replaying its predecessor is treated as theft and the family is killed.
- `RevokedToken` is a `jti`/`family` blacklist. `logout-all` and password reset also bump `User.tokenVersion`, so every token minted earlier is refused.
- `verifyAccessToken` (one implementation, used by the guard) checks token type, jti, family, tokenVersion, a deleted user row and suspension. A database failure is a **503**, never a 401 — an infrastructure blip must not log everyone out.
- Passwords use **scrypt** (`scrypt$N$r$p$salt$hash`) from Node's crypto, so `npm install` needs no native toolchain. Parameters are stored with the digest, so they can be raised later.
- Invitation tokens are stored as SHA-256 hashes; the raw token exists only in the email.
- With `REQUIRE_EMAIL_VERIFICATION=true`, an unverified account cannot log in (`403 EMAIL_NOT_VERIFIED`). Otherwise verification is advisory.

Outside production, `register`, `forgot-password`, `resend-verification` and invite creation return the raw token/link so you can develop without an inbox. They never do in production.

---

## Authorization

A permission is `entity.action` (`asset.create`, `project_member.update`, …) or a special permission (`audit.read`, `company.manage`, `invitation.revoke`). The matrix lives in `src/common/constants/rbac.ts`.

Two independent axes:

| Axis | Holds | Enforced by |
| --- | --- | --- |
| Company role | `membership.role` for one company | `@Permissions()` / `@Roles()` → `RbacGuard` |
| Project role | `project_members.role` for one project | `assertProjectAccess()` in the service |

**Company context** is resolved from `X-Company-Id`, a `:companyId` route param, `?companyId=` or a body `companyId` (in that order). `@Permissions` with no company context answers `403 COMPANY_CONTEXT_REQUIRED`; membership is always re-read from the database, so a revoked permission applies on the next request rather than at token expiry.

```ts
@Permissions('company.update')
@Patch(':companyId')
update(...) {}

@Roles('owner')
@Delete(':companyId')
remove(...) {}
```

**Project routes** do not use the company guard: the project must be loaded first. They call:

```ts
const access = await assertProjectAccess(prisma, userId, projectId, 'member');
if (!access.elevated) throw new ForbiddenException(...);
```

`assertProjectAccess` returns the effective role and `elevated` (owner/manager, or company owner/admin). On a company project any company member can read it (a `project_members` row refines the role); on a personal project the creator owns it and collaborators are added through `project_members`.

`owner` is never grantable through the API: member role DTOs exclude it and a company owner cannot be removed or demoted.

---

## API surface

| Tag | Endpoints |
| --- | --- |
| Auth | `/auth/*` (above) |
| Users | `GET/PATCH /users/me`, `GET /users/search`, `GET /users/:id` |
| Companies | `POST/GET /companies`, `GET/PATCH/DELETE /companies/:companyId`, `GET /companies/:companyId/me`, `GET /companies/:companyId/members`, `PATCH/DELETE /companies/:companyId/members/:userId` |
| Invitations | `POST /invitations`, `GET /invitations?companyId=|projectId=`, `GET /invitations/:token/preview`, `POST /invitations/:token/accept`, `POST /invitations/:id/resend`, `DELETE /invitations/:id` |
| Projects | `POST/GET /projects`, `GET/PATCH/DELETE /projects/:projectId`, `GET/POST /projects/:projectId/members`, `PATCH/DELETE /projects/:projectId/members/:userId` |
| Media | `POST /media/reserve`, `POST /media/:assetId/link`, `GET /media/:assetId/url`, `GET /media/:assetId/raw`, `DELETE /media/:assetId`, `GET /media/usage`, `GET /media?refType=&refId=` |
| Audit | `GET /audit/trail`, `GET /audit/trail/:entityType/:entityId` |
| Health | `GET /health`, `GET /health/live`, `GET /health/ready` |

Full request/response schemas and error codes: **`/docs`**.

---

## Uploads (Cloudinary or S3)

Files go **browser → storage directly**; the API never buffers them. Both providers share one asset registry and one identity rule. Pick one with `STORAGE_PROVIDER=cloudinary|s3` (when unset, a configured Cloudinary wins, then S3).

### The flow (three steps)

**1. Reserve** — the server mints the identity and returns a signed upload target:

```http
POST /media/reserve
Authorization: Bearer <token>

{ "kind": "attachment", "mime": "image/png", "sizeBytes": 48213,
  "originalName": "screenshot.png", "projectId": "<uuid>", "refType": "project", "refId": "<uuid>" }
```

**Cloudinary** returns `method: "POST"` + multipart fields:

```json
{
  "success": true,
  "data": {
    "assetId": "…",
    "provider": "cloudinary",
    "uploadUrl": "https://api.cloudinary.com/v1_1/<cloud>/image/upload",
    "method": "POST",
    "formParams": { "cloud_name": "…", "api_key": "…", "timestamp": "…", "signature": "…", "type": "authenticated", "public_id": "assets/ab/…" },
    "headers": {}
  }
}
```

POST `multipart/form-data` to `uploadUrl` with the file under `file` and every `formParams` field.

**S3** returns `method: "PUT"` + headers:

```json
{
  "success": true,
  "data": {
    "assetId": "…",
    "provider": "s3",
    "uploadUrl": "https://<bucket>.s3.<region>.amazonaws.com/assets/ab/…?X-Amz-Signature=…",
    "method": "PUT",
    "formParams": {},
    "headers": { "Content-Type": "image/png" }
  }
}
```

`PUT` the raw file bytes to `uploadUrl` with the returned `headers` (the Content-Type is part of the signature) — a normal `fetch(uploadUrl, { method: 'PUT', headers, body: file })`. No multipart wrapper.

**2. Link** — verify and activate:

```http
POST /media/<assetId>/link
{ "mime": "image/png", "sizeBytes": 48213 }
```

Linking asks the provider for the authoritative bytes (Cloudinary Admin API / S3 `HeadObject`) and promotes `pending → active`. A missing upload is `400 ASSET_UPLOAD_NOT_FOUND`; a storage fault is `503 ASSET_VERIFY_UNAVAILABLE` (retry) — never conflated. Re-linking an active asset is idempotent.

### S3 setup

```bash
STORAGE_PROVIDER="s3"
S3_REGION="us-east-1"
S3_BUCKET="my-app-uploads"
S3_ACCESS_KEY_ID="…"
S3_SECRET_ACCESS_KEY="…"
# Optional:
# S3_ENDPOINT="https://<account>.r2.cloudflarestorage.com"   # R2 / MinIO / B2 (path-style auto)
# S3_FORCE_PATH_STYLE="true"
# S3_PUBLIC_BASE_URL="https://cdn.example.com"               # only for delivery=upload
```

- Keep the bucket **private** and block public access. Reads are presigned GETs; `STORAGE_READ_URL_TTL_SECONDS` (default 1h) controls their life.
- Add a bucket **CORS** rule so browsers can PUT directly:
  ```json
  [{ "AllowedOrigins": ["http://localhost:3000"], "AllowedMethods": ["PUT", "GET"], "AllowedHeaders": ["*"], "ExposeHeaders": ["ETag"], "MaxAgeSeconds": 3000 }]
  ```
- Credentials may be omitted when the process runs with an IAM role / instance profile.
- Cloudflare R2 and MinIO work through `S3_ENDPOINT`; path-style addressing is enabled automatically when an endpoint is set.
- Every asset remembers its provider (`Asset.provider`), so switching `STORAGE_PROVIDER` keeps old files readable/deletable. Keep the previous provider's credentials while those files exist.

### Rules that keep uploads correct

- **The key is a pure function of `(namespace, assetId, resourceType, extension)`.** Nothing a client sends changes it, so reserve/verify/read/destroy cannot disagree.
- **Private by default.** Reads always go through `GET /media/:assetId/url` (a fresh signed URL) — never store a signed URL.
- `GET /media/:assetId/raw` 302s to a fresh signed URL for `<img>`/`<video>` tags. Put it behind an app-origin proxy that attaches the session — a media tag cannot send an Authorization header.
- **Storage is charged to the workspace**: company plan for company files, personal plan otherwise. Usage is one SUM over `active` rows, so deleting drops it immediately.
- The sweeper reaps expired reservations (every 15 min) and retries failed destroys. `cleanedAt` is stamped **only** on a confirmed destroy, so an outage never abandons bytes silently.
- Cloudinary-specific: **never send `folder`** (it is prepended to `public_id`) and **never post to `/auto/upload`** (Cloudinary classifies a PDF as an image there, while the registry derives `raw`).

Without provider credentials the API still boots; media endpoints answer `503 STORAGE_NOT_CONFIGURED`.

---

## Database

Prisma is the source of truth. The initial migration is committed and applies to an empty database:

```bash
npm run prisma:migrate        # prisma migrate deploy
```

Change the schema → `npm run prisma:migrate:dev -- --name <change>` → commit the generated migration. Never edit an applied migration.

**Never run `migrate dev` against production.** `AUTO_MIGRATE=true` runs `migrate deploy` at boot (a no-op when a pre-deploy step already applied everything).

Connection pooling: Prisma's default pool is `cpus * 2 + 1`. If your provider caps connections, append `?connection_limit=5` to `DATABASE_URL`.

---

## Adding a feature module

Follow the existing shape:

```
src/modules/<feature>/
  <feature>.module.ts
  <feature>.controller.ts   # Swagger stack on every handler
  <feature>.service.ts      # business rules + authorization
  <feature>.dto.ts          # zod schemas (hand-authored, exported types)
```

1. **DTO** — zod schema + `z.infer` type. Dates are `z.coerce.date()`.
2. **Controller** — `@Controller`, route, `@ApiOperation` / `@ApiParam` / `@ApiQuery` / `@ApiBody` / `@ApiOkResponse` / `@errs`, `ZodValidationPipe` on body/query/params, `@Permissions` or service-level `assertProjectAccess`.
3. **Service** — enforce access first, then write; `writeAuditLog()` after mutations.
4. **Module** — list the controller/provider and import `MailModule` only if the feature sends mail. Storage (`StorageService`) and quotas (`StorageQuotaService`) come from global modules.
5. **Register** the module in `app.module.ts`.

Conventions: one logical change per commit; every endpoint documented in Swagger; errors thrown with `{ code, message }`; never return secrets in a response or log.

---

## Environment

Copy `.env.example`. The important ones:

| Variable | Default | Notes |
| --- | --- | --- |
| `DATABASE_URL` | — | PostgreSQL connection string |
| `JWT_SECRET` | — | **Required.** Long random string (e.g. `openssl rand -base64 48`) |
| `JWT_EXPIRES_IN` / `JWT_REFRESH_EXPIRES_IN` | `15m` / `30d` | Access / refresh lifetimes |
| `REQUIRE_EMAIL_VERIFICATION` | `false` | When true, unverified users cannot log in |
| `CORS_ORIGINS` | `http://localhost:3000` | CSV of allowed origins |
| `WEB_APP_URL` | `http://localhost:3000` | Used in email links |
| `BREVO_API_KEY` | empty | Empty = emails are logged, not sent |
| `STORAGE_PROVIDER` | empty (auto) | `cloudinary` or `s3`; empty picks the configured one |
| `CLOUDINARY_*` | empty | Cloudinary cloud name / key / secret |
| `S3_REGION`, `S3_BUCKET` | — | S3-compatible target |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | empty | Optional with an IAM role |
| `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE` | empty, `false` | R2 / MinIO / B2 |
| `S3_PUBLIC_BASE_URL` | empty | Only for `delivery=upload` assets |
| `STORAGE_UPLOAD_URL_TTL_SECONDS` / `STORAGE_READ_URL_TTL_SECONDS` | `3600` / `3600` | S3 presign lifetimes |
| `STORAGE_FREE_MB` / `STORAGE_PRO_MB` | `500` / `10240` | Plan budgets (0 or -1 = unlimited) |
| `STORAGE_MAX_FILE_MB` | `100` | Per-file cap |
| `AUTO_MIGRATE` | `false` | Run `migrate deploy` at boot |
| `API_PREFIX` | empty | e.g. `api` to serve under `/api` |
| `LOG_LEVEL`, `SLOW_QUERY_MS` | `debug`, `500` | Logging |

---

## Production notes

- **Change `JWT_SECRET`.** The default value is for local development only.
- Terminate TLS at a proxy and keep `trust proxy` at 1 hop (already set) so rate limiting sees real client IPs.
- Run `npm run prisma:migrate` as a pre-deploy step (or set `AUTO_MIGRATE=true`).
- `enableShutdownHooks()` is on, so Prisma disconnects on SIGTERM instead of being killed with open connections.
- Keep the S3 bucket private; reads are presigned. Add the browser PUT CORS rule described in the uploads section.
- The Docker image is multi-stage; the runtime stage regenerates the Prisma client for its platform.
- `docker compose --profile api up -d` runs the API too; for local development run only the database.

---

## Testing

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

The included tests cover password hashing, the RBAC matrix, pagination/sort whitelisting, slug generation and the upload identity rule. Add a spec next to the code it covers (`*.spec.ts`).

---

## License

MIT
