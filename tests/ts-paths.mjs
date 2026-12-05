// Node resolve hook for `npm run test:unit`: lets TypeScript modules under test import each other the way Next/tsc do
// (`@/…` aliases and extensionless relative imports). Registered with `--import ./tests/ts-paths.mjs`.
import { register } from "node:module";

register("./ts-paths-hooks.mjs", import.meta.url);
