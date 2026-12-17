# Run and deploy PulseOps

## Local Windows development

Use Node.js 24. From `D:\Downloads\pulseops`, run `npm ci --legacy-peer-deps`
when setting up a fresh checkout or after the lockfile changes. Keep any existing
`backend/.env`. For a new configuration, copy `backend/.env.example` to
`backend/.env`, set a random `JWT_ACCESS_SECRET`, and set
`APP_ORIGIN=http://localhost:5174`.

Start the configured MongoDB replica set before the API. On the current Windows
setup, PulseOps uses the native replica set on port 27018. For a new machine, see
the Docker-based database setup in the main README. Start Redis on port 6379 if
you want the notification worker, and set `REDIS_URL=redis://127.0.0.1:6379`.
The local SMTP inbox at port 8025 is optional for sign-in and incident handling.

Use separate PowerShell terminals, each opened in the project root.

```powershell
npm run dev -w backend
npm run dev -w frontend -- --port 5174 --strictPort
npm run worker -w backend
```

Run each command once, and leave its terminal open. If the app already responds
at http://localhost:5174, use the running copy. Open
http://127.0.0.1:4000/api/v1/health to check the API independently of Vite.

| Error | Check |
| --- | --- |
| EADDRINUSE or Port 5174 is already in use | The service may already be running. Use the existing site or stop the duplicate in its own terminal. |
| ECONNREFUSED on 4000 or Vite proxy error | Start the API and check its startup output. |
| MongoDB connection or replica-set error | Make sure the PulseOps replica set is listening and that MONGODB_URI points to it. |
| Origin not allowed | Open exactly http://localhost:5174 and match APP_ORIGIN in backend/.env. Restart the API after changing it. |
| Redis unavailable | Start Redis before the worker. Sign-in and incidents can work without the worker. |
| Email unavailable | Start the local SMTP catcher or configure a real SMTP provider. |
| Cannot find a package | From the root containing package-lock.json, run npm ci --legacy-peer-deps. |

To run the regression tests and build, use `npm run check`.

## Deployment on one Linux server

Use a Linux server with Docker Engine, Docker Compose, and a public domain.
Point the domain at the server and allow inbound TCP 80 and 443. Use a managed
MongoDB replica set (for example, Atlas), grant a database user access to the
PulseOps database, and allow the server's IP in the database network rules.
Choose a fresh database or migrate local data explicitly before cutover. The
deployment does not import your local Windows database on its own.

1. Copy or clone the project onto the server. Keep local `.env` files and
   `node_modules` out of the transfer.
2. From the project root, create the server's configuration:

   ```bash
   cp deploy/production.env.example deploy/production.env
   chmod 600 deploy/production.env
   openssl rand -hex 48
   ```

   Fill in `PULSEOPS_DOMAIN` with the domain only, `MONGODB_URI` with the
   database connection string, and `JWT_ACCESS_SECRET` with the generated
   value. Add provider credentials on the server if you use email, Gemini,
   Google sign-in, or Cloudinary. Use a verified SMTP sender for real email.
3. For Google sign-in, add
   `https://YOUR_DOMAIN/api/v1/auth/google/callback` to the production OAuth
   client's authorized redirect URIs.
4. Validate, build, and start:

   ```bash
   docker compose --env-file deploy/production.env -f compose.production.yaml config --quiet
   docker compose --env-file deploy/production.env -f compose.production.yaml up -d --build
   docker compose --env-file deploy/production.env -f compose.production.yaml ps
   curl --fail https://YOUR_DOMAIN/api/v1/health
   ```

Caddy serves the frontend, obtains HTTPS certificates and forwards the API
and Socket.IO on the same origin. The API and Redis stay on the private
Compose network. Redis persists its queue in a named volume and the worker
runs separately. This setup uses one API instance for collaboration.

To troubleshoot the services, run:

```bash
docker compose --env-file deploy/production.env -f compose.production.yaml logs --tail=80 web api worker redis
```

Before opening the deployment to users, sign in, create a test incident, and
verify a WebSocket connection. If enabled, also test email delivery, Google
sign-in, and the incident assistant with non-sensitive test data. Keep database
backups through the managed provider and retain the Redis and Caddy volumes.
