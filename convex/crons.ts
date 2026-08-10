// Scheduled work.
//
// ONE JOB, and it is a safety net rather than a mechanism: `convex/agent.ts`
// delivers a question the moment it is recorded and the `brain` component polls
// a run until it ends, both on their own schedules. This exists for the case
// those schedules do not survive — a deploy mid-flight, an action that failed
// before it could re-arm — where the evidence is still sitting in the database
// (`pendingPrompt` set, or a session past its next poll) and nothing is coming
// to look at it.
//
// A minute is the right cadence for something that should find nothing.

import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.interval("deliver and advance agent sessions", { minutes: 1 }, internal.agent.sweep, {});

export default crons;
