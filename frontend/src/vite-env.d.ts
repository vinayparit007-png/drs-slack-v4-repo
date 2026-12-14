/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Backend origin in production (e.g. a separate Railway service). Empty in dev — Vite proxies /api. */
  readonly VITE_API_URL?: string;
  /** ai-service origin for the browser-side /chat copilot call. */
  readonly VITE_AI_SERVICE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
