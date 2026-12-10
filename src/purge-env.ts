// Bindings for the separate cvnka purge Worker only.
export interface PurgeEnv {
    SEVENTV_JWT: SecretsStoreSecret;
    DB: D1Database;
    CB_RATELIMIT: RateLimit;
    PRIVATE_GUIDE_PASSWORD?: string;
    PRIVATE_GUIDE_SESSION_KEY?: string;
    PRIVATE_GUIDE_CONTENT?: KVNamespace;
    PURGE_EVENT_KEY?: string;
    PURGE_API_ENABLED?: string;
    PURGE_OVERLAYS?: DurableObjectNamespace;
}
