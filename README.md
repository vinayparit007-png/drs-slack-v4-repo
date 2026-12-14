# Dr's Slack — MVP

Multi-department clinical collaboration platform. This MVP proves the centerpiece
scenario from the brief: **a cross-department drug-allergy conflict is caught
before the prescription is finalized.**

## Architecture

Four layers, each with one job:

- **`/frontend`** — React + Vite + Tailwind, written in TypeScript. Talks only to the backend.
- **`/backend`** — Node/Express + Postgres, written in TypeScript. Trust boundary: auth, patient records,
  orders, audit log. Every write goes through here.
- **`/ai-service`** — Separate Node/Express service, written in TypeScript. Only place that talks to the LLM.
  - `POST /check-order` — **deterministic** drug/allergy + interaction rules (no LLM).
    Deliberately rule-based so conflict checks are testable and never hallucinate.
  - `POST /ask` — LLM Q&A grounded in the patient record, with citations.
  - `POST /summarize-document` — LLM summarization.
- **Postgres** — everything relational (patients, allergies, orders, notes, audit log).

## Quick start

### Requirements
- Node.js 20.6+ (for `node --import`)
- Docker (for Postgres)
- Optional: `OPENAI_API_KEY` (only needed for `/ask`, `/summarize`,
  `/analyze-treatment-conflict`, and `/expand-allergy`; the centerpiece
  conflict-check flow works without it). Get one from
  [platform.openai.com/api-keys](https://platform.openai.com/api-keys) — billed
  per token, no free tier.

### 1. Start Postgres
```bash
docker compose up -d
```

### 2. Install & seed the backend
```bash
cd backend
npm install
npm run db:setup   # creates schema + seeds demo data
npm run dev        # http://localhost:4000
```

### 3. Start the AI service
```bash
cd ai-service
npm install
cp .env.example .env    # optionally add OPENAI_API_KEY
npm run dev             # http://localhost:4100
```

### 4. Start the frontend
```bash
cd frontend
npm install
npm run dev             # http://localhost:5173
```

Open http://localhost:5173.

### TypeScript

All three packages are TypeScript with `strict` mode on.

| Package | Dev | Type-check | Build | Start (prod) |
|---|---|---|---|---|
| `backend` | `npm run dev` (tsx watch) | `npm run typecheck` | `npm run build` → `dist/` | `npm start` → `node dist/src/index.js` |
| `ai-service` | `npm run dev` (tsx watch) | `npm run typecheck` | `npm run build` → `dist/` | `npm start` → `node dist/index.js` |
| `frontend` | `npm run dev` (Vite) | `npm run typecheck` | `npm run build` (type-check + Vite) | `npm start` (serves `dist/`) |

Tests run straight from the `.ts` sources: `npm test` (`node --import tsx --test`).
On Railway, Nixpacks runs `npm run build` before `npm start` automatically.

## Demo the centerpiece flow

Two seeded doctor accounts across two departments who share one patient (Rishikesh):

| Login                          | Password    | Department  |
|--------------------------------|-------------|-------------|
| james.wilson@drslack.demo      | password123 | Nephrology  |
| sarah.smith@drslack.demo       | password123 | Cardiology  |
| emily.davis@drslack.demo       | password123 | Dermatology |
| admin@drslack.demo             | admin123    | (admin)     |

The seed already records Rishikesh's **Penicillin allergy** under Dr. Abhigneya (Nephrology).

1. Log in as **Dr. Prerna** (Cardiology).
2. Open Rishikesh's patient page.
3. Click **New Order** and prescribe **Amoxicillin 500mg**.
4. The AI service flags the conflict **before** the order is saved:
   > "Amoxicillin contains a Penicillin-family beta-lactam. Patient has a
   > documented Penicillin allergy recorded by Dr. Abhigneya (Nephrology)
   > on <date>."
5. You're offered alternatives (Azithromycin, Doxycycline) or can override with
   a documented reason. Both paths are written to the audit log.

## Folder structure

```
drs-slack-mvp/
├── docker-compose.yml         # Postgres only
├── README.md
├── backend/                   # Express + Postgres, port 4000
│   ├── schema.sql
│   ├── seed.ts
│   ├── tsconfig.json          # type-check (src, scripts, tests)
│   ├── tsconfig.build.json    # emits dist/ for `npm start`
│   └── src/
│       ├── index.ts           # app entry
│       ├── types.ts           # shared types + Express Request augmentation
│       ├── db.ts              # pg pool
│       ├── auth.ts            # JWT + bcrypt helpers
│       ├── middleware.ts      # requireAuth, requirePatientAccess
│       ├── ai-client.ts       # calls to ai-service
│       └── routes/
│           ├── auth.ts        # login
│           ├── patients.ts    # list, get, allergies, meds, care team
│           ├── orders.ts      # place order (with conflict check)
│           ├── notes.ts       # discussion timeline
│           ├── ai.ts          # /ask, /summarize proxies
│           └── audit.ts       # admin-only
├── ai-service/                # Express, port 4100
│   └── src/
│       ├── index.ts
│       ├── types.ts           # request/response types
│       ├── drug-rules.ts      # drug → ingredient families, interactions
│       ├── check-order.ts     # deterministic conflict check
│       ├── ask.ts             # LLM Q&A with citations
│       └── summarize.ts       # LLM summarization
└── frontend/                  # React + Vite + Tailwind, port 5173
    ├── vite.config.ts
    ├── tailwind.config.ts
    └── src/
        ├── main.tsx
        ├── App.tsx            # router
        ├── types.ts           # API response shapes
        ├── lib/
        │   ├── api.ts         # fetch wrapper
        │   └── auth.tsx       # AuthContext
        ├── components/
        │   ├── Layout.tsx     # sidebar + topbar shell (used everywhere)
        │   ├── Sidebar.tsx
        │   ├── TopBar.tsx
        │   └── OrderEntryModal.tsx  # the centerpiece
        └── pages/
            ├── Login.tsx
            ├── Dashboard.tsx
            ├── ActiveCases.tsx
            └── PatientDetail.tsx
```

## Design notes

- **Rule-based conflict check.** Drug-allergy detection is a safety-critical
  feature; an LLM would introduce hallucination risk with no upside. The rule
  table (`ai-service/src/drug-rules.ts`) is small on purpose: adding a new drug
  or family is a code change reviewable in a PR, not a prompt tweak.
- **Cross-department read, single-author write.** Every doctor whose department
  is on a patient's care team can read the full record; only the authoring
  doctor can edit their own note/order. Enforced in `middleware.ts`.
- **Audit everything meaningful.** Order placement, AI alert (fired or clean),
  override with reason — all land in `audit_log`. The admin account can list them.
- **Not for production.** Passwords are bcrypt-hashed but there's no SSO, 2FA,
  password reset, TLS termination, or rate limiting. Synthetic data only.
