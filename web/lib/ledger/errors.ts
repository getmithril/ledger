// Getting a readable sentence out of a failed Convex call.
//
// THE RULE THAT MAKES THIS NECESSARY: a plain `Error` thrown inside a Convex
// function is REDACTED before it reaches the browser. The client is handed
// "Server Error" and a request id, and the real message goes to the deployment
// logs — which is right, because a stack trace from someone else's server is
// not something a web page should be able to read.
//
// `ConvexError` is the exception, and the whole point of it: its `data` is
// delivered to the client verbatim. So every failure this app WANTS a person to
// read is thrown as a `ConvexError` carrying a written sentence
// (`convex/ledger.ts`), and this function unwraps it.
//
// Anything that arrives redacted is a bug we haven't found rather than
// something the reader can act on, so it gets the caller's fallback copy — but
// the fallback should never be the only thing a screen can say, which is the
// mistake that made a wrong URL look identical to a wrong key.

import { ConvexError } from "convex/values";

export function errorMessage(thrown: unknown, fallback: string): string {
  if (thrown instanceof ConvexError) {
    // `data` is whatever the function passed. This app always passes a string;
    // the object case is here so a future structured payload degrades to
    // something readable instead of "[object Object]".
    const data = thrown.data as unknown;
    if (typeof data === "string" && data.trim()) return data;
    if (data && typeof data === "object" && "message" in data) {
      const message = (data as { message?: unknown }).message;
      if (typeof message === "string" && message.trim()) return message;
    }
  }
  const raw = thrown instanceof Error ? thrown.message : String(thrown);
  // A redacted error, or one long enough to be a stack trace, tells the reader
  // nothing. Anything else is likely to have come from our own code.
  if (!raw.trim() || /server error/i.test(raw) || raw.length > 200) return fallback;
  return raw;
}
