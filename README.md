# PulseOps

Detect. Collaborate. Resolve.

PulseOps provides account and organization management alongside an incident
workspace for reporting, assigning, investigating, and resolving incidents.

## Run locally

From the project root, install the locked dependencies with `npm ci --legacy-peer-deps`.
Start a MongoDB replica set for account transactions. For a fresh local instance
with Docker, run the following PowerShell commands once.

```powershell
docker run -d --name pulseops-mongo --publish 127.0.0.1:27018:27017 --volume pulseops-mongo-data:/data/db mongo:8 --replSet rs0
docker exec pulseops-mongo mongosh --quiet --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"localhost:27017"}]})'
```

If MongoDB is still starting, run only the second command again after it accepts connections.
Use an existing replica-set MongoDB URI if you already have one.
The Docker example binds the local development database to loopback on port
27018. This leaves any MongoDB service on port 27017 available.

Copy the backend environment template and set a random signing secret.

```powershell
Copy-Item backend/.env.example backend/.env
node --input-type=module -e "import { randomBytes } from 'node:crypto'; console.log(randomBytes(48).toString('hex'))"
```

Paste the generated value into `JWT_ACCESS_SECRET` in `backend/.env`.
For local invitation and password reset emails, run a capture SMTP service.

```powershell
docker run -d --name pulseops-mail --publish 127.0.0.1:1025:1025 --publish 127.0.0.1:8025:8025 axllent/mailpit
```

Set `SMTP_HOST=localhost` in `backend/.env`. View captured messages at
[Mailpit](http://localhost:8025). When SMTP is unavailable, registration and login
remain available and email-dependent actions report an error or log delivery failure.

### Password recovery

From **Sign in**, choose **Forgot password?** and enter the account email.
The reset message contains a single-use link that expires after 30 minutes.
Changing the password revokes all existing sessions for that account. In
development, check the local inbox. For delivery to users' real inboxes,
configure your SMTP provider in `backend/.env`:

```env
SMTP_HOST=your-provider-host
SMTP_PORT=587
SMTP_SECURE=false
SMTP_REQUIRE_TLS=true
SMTP_USER=your-provider-username
SMTP_PASS=your-provider-password
MAIL_FROM=PulseOps <your-verified-sender@example.com>
```

Use the settings supplied by your provider. For implicit TLS on port 465, set
`SMTP_SECURE=true`. Restart the API and worker after changing email settings.

### Google sign-in

Create a **Web application** OAuth client in Google Cloud and register
`http://localhost:5174/api/v1/auth/google/callback` as an authorized redirect
URI if your app runs on port 5174. The callback must use the exact
`APP_ORIGIN` followed by `/api/v1/auth/google/callback`. Under an OAuth consent
screen in testing mode, add each Google test account.

```env
GOOGLE_CLIENT_ID=your-application-client-id
GOOGLE_CLIENT_SECRET=your-application-client-secret
```

Put both values in `backend/.env`, then restart the API. Use **Continue with
Google** to create a new account or sign into an account that already has Google
connected. To connect an existing password account, sign in with its current
password and use **Profile → Connect Google** with the same verified Gmail or
Google Workspace address. PulseOps stores the Google account subject and keeps
Google OAuth credentials on the server.

Run the API and frontend in separate terminals.

```powershell
npm run dev -w backend
npm run dev -w frontend -- --port 5174 --strictPort
```

Open [PulseOps](http://localhost:5174). Keep `APP_ORIGIN` and the browser
origin identical. The workspace selector lists organizations the signed-in user
belongs to. Accept invitations with the same email address that received the link.

Open **Incidents** to report an incident, filter and search the list, or open a
detail page. Open incidents are acknowledged on their first transition to
Investigating or Resolved. Reopening clears the resolution timestamp and
preserves the first acknowledgment and activity history. An Owner or Admin can
delete an incident from active views while preserving its history in storage.

### Attachments

To enable uploads, set `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and
`CLOUDINARY_API_SECRET` in `backend/.env`, then restart the API. PulseOps
accepts PDF, PNG, JPEG, TXT, and LOG files up to 5 MB, with up to 20 attachments
per incident. Cloudinary stores the files as authenticated assets. PulseOps
verifies incident access before issuing a download URL that expires after 60
seconds. Reporting incidents, discussion, and activity history work without
Cloudinary configuration.

## Verify

```powershell
npm run check
```

The API suite uses an ephemeral MongoDB replica set and may download a MongoDB
binary on first run. Set `PULSEOPS_TEST_MONGO_URI` to a replica-set URI to use an
existing server. The suite creates and removes its own timestamped test database.

## Security behavior

The development API binds to loopback by default. Production requires an
HTTPS application origin without a path or trailing slash. When a reverse
proxy terminates TLS, set `TRUST_PROXY_HOPS` to the number of trusted proxy
hops and keep the API listener private. API responses include no-store cache
headers, a request ID, and Helmet security headers. The API and sensitive
endpoints apply per-process rate limits.

PulseOps verifies access-token signatures and checks the live refresh-session
family on REST and socket connections. Logout and refresh-token replay revoke
that family's access immediately. Password reset revokes all sessions for the
account. Startup diagnostics report invalid configuration field names without
printing their values.

## Live collaboration

Use two browser profiles or a private window to sign in as two teammates in
the same organization. **Team** shows who is online. Open the same incident in
both sessions to see status changes, comments, and typing indicators without
reloading. A teammate assigned to an incident receives an in-app alert while
connected to that organization. The notification worker also creates an inbox
entry and sends email for eligible incident events.

The browser opens Socket.IO at `/socket.io` on the application origin. Reverse
proxies must forward Socket.IO HTTP polling and WebSocket upgrades to the same
API process. The handshake uses the current access token and checks its
refresh-session family. Workspace and incident subscriptions check
organization membership and incident ownership. Connection and room state are
held by one API process in this phase.

REST writes remain the source of truth. After successful subscription or
reconnection, the UI refetches current incident and discussion data. The detail
form submits the incident revision it opened with. If another editor saves
first, the API returns `409 STALE_INCIDENT` and the form keeps the draft visible.

## Notification worker

Run Redis with persistence enabled and the `noeviction` policy. For local
development with Docker Desktop's Linux engine active:

```powershell
docker run -d --name pulseops-redis --publish 127.0.0.1:6379:6379 --volume pulseops-redis-data:/data redis:8 --appendonly yes --maxmemory-policy noeviction
```

Set `REDIS_URL=redis://127.0.0.1:6379` in `backend/.env` and restart the API.
Run `npm run worker -w backend` in another terminal. The API records alerts
in MongoDB even when the worker is stopped. The worker queues due events after
Redis reconnects. SMTP uses the existing mail settings. Without SMTP, inbox
entries are delivered and email is marked disabled.

The worker handles new incidents, critical alerts, assignment, resolution,
and escalation. High and Critical incidents escalate once per eligible period
to Owners, Admins, and the current assignee after `ESCALATION_MINUTES` (default
60). Resolved, deleted, or downgraded incidents are ineligible. On first run
the worker schedules existing eligible incidents based on creation time.
The notification center supports unread filtering, single-item read and mark
all. Each organization membership has an independent inbox.

MongoDB commits incident writes and their outbox records together. BullMQ uses
stable job IDs and exponential retry backoff. The worker deduplicates each
event and recipient, preserves successful channel state across retries, and
records jobs that exhaust retries. SMTP can repeat a delivery if a process
stops after the mail provider accepts the message and before MongoDB records
that success. Set `PULSEOPS_TEST_REDIS_URL` to run the real Redis integration
test in addition to the default database and processor tests.

Notification endpoints are scoped to the signed-in recipient under
`/api/v1/organizations/:organizationId/notifications`. Use GET for the list,
GET `/unread-count`, PATCH `/:notificationId/read`, and PATCH `/read-all`.

## AI incident assistant

In the backend's local `.env`, set `AI_PROVIDER=gemini`, `AI_API_KEY` to
your [Google AI Studio API key](https://aistudio.google.com/apikey), and
`AI_MODEL` to a [Gemini model](https://ai.google.dev/gemini-api/docs/models)
enabled for your project (use the model ID without the `models/` prefix).
Restart the API. The optional `AI_TIMEOUT_MS` defaults to 30000.
PulseOps uses Gemini 4 Hydrogen's Low thinking level to reduce response latency.

Owners, Admins, and Developers can open an incident and use **AI incident
assistant** to analyze logs, summarize discussions, draft a resolution report,
or suggest prevention. A generation request sends bounded excerpts to Gemini
after redacting common credential and email patterns. Review incident content
for information you cannot share with the provider. Replies are suggestions
displayed as plain text and are kept in the current view. The API allows up to
12 requests per user per hour on the local instance.

`POST /api/v1/organizations/:organizationId/incidents/:incidentId/assistant`
accepts an `action` of `analyze_logs`, `summarize_discussion`,
`resolution_report`, or `prevention`. It returns the requested action and
suggestion text. Without provider configuration, other incident functions remain available.

### Source diagnostics

Open an incident, save its full stack trace under **Error logs**, and open
**Source diagnostics** to see any file, line, and column references. Choose the
matching UTF-8 JavaScript or TypeScript source file (up to 18,000 characters).
**Check source** parses the draft for syntax errors and matches its filename
against stack frames. Browser and build-system source maps are not resolved.

**Generate fix with Gemini** sends the selected draft and bounded, redacted
incident excerpts after you click the button. Review the Before and After
snippets, apply the edit to the draft if appropriate, run **Check source**,
and download the revised copy. You can also edit and download without Gemini.
PulseOps only offers an automatic draft edit when the original snippet matches
in exactly one place and the proposed file parses. A successful syntax check
does not prove a runtime fix. Test the download in your project, then resolve
the incident. Source files are not executed or stored by PulseOps.

## Analytics

Open **Analytics** and select a 7-, 30-, 90-, or 365-day view. Metrics include
incidents created within the selected window, including the current UTC day.
Soft-deleted incidents are excluded. Status and assignee metrics use current
values. MTTA uses creation to first acknowledgment for incidents with a
valid acknowledgment. MTTR uses creation to resolution for currently resolved
incidents with valid timestamps. Each mean includes its sample size. Weeks
start on Monday and both trend views group by UTC.

`GET /api/v1/organizations/:organizationId/analytics?days=30` is available to
organization members.

## Incoming webhooks

In **Webhooks**, an Owner or Admin can create an endpoint, copy its URL and
one-time secret, rotate the secret, disable the endpoint, and inspect accepted
deliveries. The endpoint accepts JSON with the incident title, description,
severity, and numeric priority (1–4). Tags and error logs are optional.
Set `Authorization: Bearer <secret>` and a distinct `Idempotency-Key`
for each external event. Example from PowerShell 7:

```powershell
$url = Read-Host 'Webhook URL'
$secret = Read-Host 'Webhook secret' -MaskInput
$eventKey = 'monitor-event-001'
$payload = @{
  title = 'Checkout health check failed'
  description = 'Monitoring recorded three failed checks.'
  severity = 'High'
  priority = 2
} | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri $url -ContentType 'application/json' `
  -Headers @{ Authorization = "Bearer $secret"; 'Idempotency-Key' = $eventKey } -Body $payload
```

The endpoint returns 201 for the first accepted delivery, 200 and the
original incident ID for an identical retry, and 409 when the same key is
reused with different content. Invalid or disabled credentials return 401.
Only the secret digest is stored. Incident creation, notification events, and
the accepted delivery are committed in one transaction. A local `localhost`
URL is reachable on this machine. External services need a deployed URL.

## API

The base path is `/api/v1`. Success responses use `{ "data": ... }`. Empty
success responses use HTTP 204. Errors include `code`, `message`, and
`requestId` inside an `error` object.

| Method | Path | Authorization |
| --- | --- | --- |
| GET | /health | Public |
| POST | /auth/register, /auth/login | App origin |
| POST | /auth/refresh, /auth/logout | App origin and refresh cookie |
| POST | /auth/forgot-password, /auth/reset-password | Public, rate-limited |
| GET, PATCH | /me | Bearer access token |
| GET, POST | /organizations | Bearer access token |
| GET | /organizations/:organizationId | Organization membership |
| PATCH | /organizations/:organizationId | Owner or Admin |
| GET | /organizations/:organizationId/members | Organization membership |
| POST | /organizations/:organizationId/invitations | Owner or Admin |
| PATCH, DELETE | /organizations/:organizationId/members/:membershipId | Owner or Admin, subject to target role |
| POST | /organizations/:organizationId/ownership-transfer | Owner, with an Admin recipient |
| POST | /invitations/accept | Bearer access token and invitation token |

Admins manage Developer and Viewer memberships. Owners also manage Admin
memberships. The Owner membership is created with the organization and is
protected from direct role editing and removal. The Owner can transfer ownership
to an Admin and becomes an Admin in the same transaction.

### Incidents

These routes are relative to `/api/v1/organizations/:organizationId/incidents`.
All routes require a bearer access token and organization membership.

| Method | Path | Authorization and behavior |
| --- | --- | --- |
| GET | / | Any member. Filters are `search`, `status`, `severity`, and `assigneeId` (a member's user ID or `unassigned`). Use `sort=newest\|oldest\|priority`, `page`, and `limit`. |
| POST | / | Owner, Admin, or Developer. Requires title, description, severity, and numeric priority (1–4). Accepts assignee ID, tags, and error logs. New incidents start Open. |
| GET | /:incidentId | Any member. Returns details and attachment metadata. |
| PATCH | /:incidentId | Owner, Admin, or Developer. Updates supplied fields. Status is Open, Investigating, or Resolved. |
| DELETE | /:incidentId | Owner or Admin. Soft-deletes the incident. |
| GET | /:incidentId/comments | Any member. Paginated with `page` and `limit`. |
| POST | /:incidentId/comments | Owner, Admin, or Developer. Send JSON with a `body` string. |
| GET | /:incidentId/activity | Any member. Paginated with `page` and `limit`. |
| POST | /:incidentId/attachments | Owner, Admin, or Developer. Send a multipart file field named `attachment`. |
| GET | /:incidentId/attachments/:attachmentId | Any member. Returns a short-lived signed download URL. |

Only Owners, Admins, and Developers in the incident's organization can be
assigned. Incident edits, comments, and attachment additions record the actor
and time. Activity entries indicate when descriptions or logs were edited
without copying their contents into the audit record.

## Deployment

See the [deployment and local startup guide](deploy/README.md).
