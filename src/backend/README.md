# Tunele Backend

Express.js API server for Tunele.

## Authentication

The backend uses **OpenID Connect (OIDC)** for user authentication with Google. Key security features:

- **CSRF Protection:** `state` stored server-side (Redis), validated and consumed once on callback
- **PKCE:** Proof Key for Code Exchange (S256)
- **Nonce:** Prevents ID token replay attacks
- **Session-based Auth:** Server-side sessions with HttpOnly cookies
- **Two-tier Storage:** Redis cache + Firestore persistence; Google refresh token encrypted at rest

### Auth Flow

1. Frontend generates state/nonce/PKCE, calls `POST /api/auth/initiate`; backend stores state/nonce in Redis
2. Frontend redirects to Google; user signs in; Google redirects back to frontend callback
3. Frontend sends code + state + nonce + code_verifier to `POST /api/auth/callback`; backend validates, exchanges code, verifies ID token, creates session
4. Session cookie used for authenticated requests; logout deletes session and clears cookie

### Endpoints

- `POST /api/auth/initiate` - Register state/nonce before redirect to Google
- `POST /api/auth/callback` - OIDC authentication callback
- `GET /api/auth/verify` - Verify session
- `GET /api/auth/logout` - Logout

## Local Development

### Quick Start

```bash
# From repository root
yarn install
yarn dev # Starts Redis and Postgres (Docker), backend with hot reload, and frontend
```

`yarn dev` uses `docker compose up -d --wait` to boot Redis and Postgres and wait until both are healthy before starting the API with `tsx watch`. Changes to source files are picked up automatically without any rebuild.

Local Postgres listens on `127.0.0.1:5432` with user, password and database `postgres`. Its data persists in the `tunele-dev-deps_postgres-data` Docker volume. Point both `DATABASE_URL` and `DATABASE_DIRECT_URL` in `.env` at it, as `.env.example` shows. To open a shell:

```bash
docker exec -it tunele-postgres-dev psql -U postgres
```

Docker Desktop must be running on Windows, both for `yarn dev` and for the integration tests.

To stop Redis and Postgres when you're done:

```bash
yarn dev:stop
```

### Database migrations

The Drizzle schema in `src/db/schema/` is the source of truth. drizzle-kit generates the SQL in `src/db/migrations/` from it.

1. Edit the schema.
2. Run `yarn workspace backend db:generate --name <change>` and commit the generated files exactly as written. Never edit a generated migration; change the schema and generate a new one.
3. Run `yarn workspace backend db:migrate` to apply pending migrations to the database in `DATABASE_DIRECT_URL`. A fresh local Postgres is empty until you run it.

CI fails a pull request whose schema and migrations disagree. Each migration must also work with the release before it, because the previous pod keeps serving while CI migrates.

### Tests

`yarn workspace backend test` runs two Jest projects in sequence:

| Project     | Files                                        | Script      | Database                                                                                                                                             |
| ----------- | -------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| unit        | `tests/**/*.test.ts`, except `*.int.test.ts` | `test:unit` | None. Mock `@/db` with `mockRepos()` from `tests/helpers/mockRepos.ts`.                                                                              |
| integration | `tests/**/*.int.test.ts`                     | `test:int`  | One throwaway `postgres:18-alpine` container, started through Testcontainers with the migrations applied. Every table is truncated before each test. |

To run one file, pass its path to the project's script, for example `yarn workspace backend test:int tests/integration/schema.int.test.ts`; `test` always runs everything. Integration files run one at a time because they share the database. Every table is truncated before each test, so seed data in `beforeEach`, not `beforeAll`. Docker must be running for `test` and `test:int`. The test-database guard accepts only a container on the local host, so integration tests don't run inside a devcontainer or a containerized CI job. `yarn workspace backend test:watch` watches the unit project.

### Smoke-testing the production image locally

To test the fully containerised production build (API compiled + running in Docker, no hot reload):

```bash
# From the root directory — pass any docker compose subcommand as an argument
yarn backend:preview up --build   # build and start
yarn backend:preview up -d        # start detached
yarn backend:preview down         # stop and remove containers
# or directly from src/backend/
docker compose -f "./docker/docker-compose.local.yml" --env-file ".env" up --build
```

This mirrors the prod/preview environments and is useful for verifying the Docker image before deploying.

## Deployment

### Architecture

```mermaid
flowchart TB
  subgraph gh["GitHub Actions"]
    direction LR
    lint["Lint"] & test["Test"] --> build["Build (Docker → GHCR)"] --> migrate["Migrate (drizzle-kit → Neon)"] --> deploy["Deploy (kubectl + kustomize)"]
  end

  subgraph k3s["k3s Cluster (VPS)"]
    traefik["Traefik Ingress (TLS via Let's Encrypt)"]
    api["tunele-api (Deployment)"]
    redis["Redis (Deployment)"]
    grafana["Grafana Agent (Deployment)"]

    traefik --> api
    api <--> redis
    grafana -.->|"scrapes /api/metrics"| api
  end

  deploy -->|"kubectl apply -k"| k3s
```

### Environments

| Environment    | Trigger           | Image Tag                  | k8s Namespace    | Overlay                    |
| -------------- | ----------------- | -------------------------- | ---------------- | -------------------------- |
| **Production** | `master` only     | `latest`, `{sha}`          | `tunele-prod`    | `k8s/overlays/prod`        |
| **Preview**    | Manual dispatch   | `preview`, `preview-{sha}` | `tunele-preview` | `k8s/overlays/preview`     |
| **Local**      | Local development | `tunele-api-local`         | —                | `docker-compose.local.yml` |

### CI/CD Pipeline

The deployment pipeline (`backend-cicd.yml`) runs on:

- **Automatic**: Push to `master` with changes in `src/backend/**`
- **Manual**: Workflow dispatch (select environment: preview or production; production is accepted only from `master`)

#### Pipeline Stages

1. **Target** - Resolves `prod` or `preview` once (parallel with lint and test). A `master` ref always resolves to `prod`, whatever the dispatch input says. Production from any other branch fails here.
2. **Lint** - ESLint check (parallel with test)
3. **Test** - Jest test suite (parallel with lint)
4. **Build** - Docker image build with layer caching, push to GHCR
5. **Migrate** - `drizzle-kit migrate` against the target's Neon branch over its direct URL. A failure skips deploy.
6. **Deploy** - `kustomize edit set image` + `kubectl apply -k` to k3s cluster, with automatic rollback on failure

A rollback restores the previous image but not the previous schema, so every migration must work with the release before it.

#### Key Features

- **Gated deployments**: Build only runs after lint and test pass; deploy only runs after migrate passes
- **Concurrency control**: One run at a time per target environment, so two migrations never run against the same database
- **Docker layer caching**: Uses GitHub Actions cache for faster builds
- **Rollout monitoring**: Waits for `kubectl rollout status` to confirm healthy pods
- **Automatic rollback**: Runs `kubectl rollout undo` if rollout times out

### Manual Deployment

To deploy a branch to an environment manually:

1. Go to **Actions** → **Backend CI/CD** → **Run workflow**
2. Select the **branch** to deploy
3. Select the **environment** (preview, or production from `master` only)
4. Click **Run workflow**

### Kubernetes Operations

See [`kubernetes.md`](kubernetes.md) for the full operational guide including scaling, rollbacks, troubleshooting, and manifest structure.

#### GitHub Secrets Required

Configure these in your repository settings:

| Secret                        | Description                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------- |
| `KUBECONFIG`                  | Full kubeconfig YAML with contexts for prod & preview                           |
| `DATABASE_DIRECT_URL_PROD`    | Direct (non-pooled) URL of the prod Neon branch, with `?sslmode=verify-full`    |
| `DATABASE_DIRECT_URL_PREVIEW` | Direct (non-pooled) URL of the preview Neon branch, with `?sslmode=verify-full` |

### Docker Configuration (Local Only)

#### Compose Files

| File                       | Purpose                         | Services                                        |
| -------------------------- | ------------------------------- | ----------------------------------------------- |
| `docker-compose.dev.yml`   | Dev dependencies (hot reload)   | Redis (port 6379) and Postgres (port 5432)      |
| `docker-compose.local.yml` | Local smoke-test (mirrors prod) | API, Redis (port 6379) and Postgres (port 5432) |

Production and preview environments are deployed via k8s manifests in `k8s/overlays/`.

### Troubleshooting

#### Check pod status

```bash
kubectl get pods -n tunele-prod --context=tunele-prod
kubectl get pods -n tunele-preview --context=tunele-preview
```

#### View pod logs

```bash
kubectl logs -l app=tunele-api -n tunele-prod --context=tunele-prod
```

#### Describe a failing pod

```bash
kubectl describe pod -l app=tunele-api -n tunele-prod --context=tunele-prod
```

#### Force a redeployment

```bash
kubectl rollout restart deployment/tunele-api -n tunele-prod --context=tunele-prod
```

#### View deployment logs

Check the GitHub Actions run logs for detailed deployment output.
