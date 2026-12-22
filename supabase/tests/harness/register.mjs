// `node --import ./supabase/tests/harness/register.mjs`: loads the app's own TypeScript loaders outside Next.
// Only the two Supabase client factories are replaced (harness/supabase-clients.mjs); every loader and query is the real one.
import { register } from 'node:module';

register('../../../tests/ts-paths-hooks.mjs', import.meta.url);
register('./hooks.mjs', import.meta.url);
