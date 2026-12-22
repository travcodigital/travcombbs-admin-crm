// Stands in for src/lib/supabase/{server,admin}.ts in the loader tests: a real supabase-js client whose HTTP calls are
// answered by the migrated test database (postgrest.mjs) under the signed-in test user.
let current = null;
export const setTestClient = (client) => { current = client; };
export const createClient = async () => { if (!current) throw new Error('No test client: call setTestClient() first.'); return current; };
export const createAdminClient = () => { throw new Error('Page loaders and Veco must never use the service-role client.'); };
