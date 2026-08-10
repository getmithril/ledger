// Components installed on this deployment.
//
// ONE, and it is optional in the sense that matters: nothing in `/v1` calls it,
// and a Ledger deployed without it behaves exactly as the API documents —
// `POST /v1/entities/{e}/sessions` records a question and starts nothing. What
// installing it adds is somebody to *drive* those recorded questions, which
// until now was a browser tab (see `convex/agent.ts` for the whole story).
//
// It brings its own tables and its own scheduler, both namespaced to itself, so
// nothing here has to make room for it.

import { defineApp } from "convex/server";
import brain from "@brain/convex/convex.config";

const app = defineApp();
app.use(brain);

export default app;
