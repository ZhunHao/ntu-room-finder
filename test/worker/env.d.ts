import type { D1Migration } from "cloudflare:test";
import type { Bindings } from "../../src/worker/env";

declare module "cloudflare:workers" {
  interface ProvidedEnv extends Bindings {
    TEST_MIGRATIONS: D1Migration[];
  }
}

declare global {
  namespace Cloudflare {
    interface Env extends Bindings {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
