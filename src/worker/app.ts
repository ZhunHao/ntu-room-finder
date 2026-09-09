import { Hono } from "hono";

import type { Bindings } from "./env";
import { ApiError } from "./errors";
import statusRoute from "./routes/status";
import availableRoute from "./routes/venues-available";

const app = new Hono<{ Bindings: Bindings }>();

app.get("/api/health", (context) => context.json({ status: "ok" }));
app.route("/api/status", statusRoute);
app.route("/api/venues/available", availableRoute);

app.onError((error, context) => {
  if (error instanceof ApiError) {
    return context.json(
      { error: { code: error.code, message: error.message } },
      error.status,
    );
  }

  console.error(
    JSON.stringify({
      message: "Unhandled worker error",
      path: context.req.path,
      errorType: error instanceof Error ? error.name : "UnknownError",
    }),
  );
  return context.json(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    },
    500,
  );
});

export default app;
