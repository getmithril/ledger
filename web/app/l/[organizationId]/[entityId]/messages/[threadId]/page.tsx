"use client";

// One conversation.
//
// The transcript reads top to bottom, oldest first, and the two sides are told
// apart the way every messaging surface tells them apart: what the reader said
// is a bubble on the right, what the other side said is prose on the left with
// a name over it. That asymmetry is doing real work here — the reader is a
// company owner, not an operator of this app, and "which of these did I write"
// has to be answerable without reading a word.
//
// Sending is two calls and they are ordered: documents first, then the message
// that names them. A failure between the two leaves the files uploaded and
// nothing said, which is the safe direction — the evidence is in the books
// either way, and the worst case is a file sent twice.

import { use, useState } from "react";
import Link from "next/link";
import { ArrowLeft, CheckCircle, Paperclip, PaperPlaneTilt } from "@phosphor-icons/react";
import {
  LedgerError,
  useCan,
  useOrganization,
  useEntityId,
  useLedger,
  useLedgerInvalidate,
  useLedgerWrite,
} from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import type { ApiErrorBody, Thread, ThreadMessage } from "@/lib/ledger/types";
import { count, day, humanize, instant, overdueBy, today } from "@/lib/ledger/format";
import { Button, Chip, Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { ApiError } from "@/components/ledger/ApiError";
import { Loaded } from "@/components/ledger/Loaded";
import { TableSkeleton } from "@/components/ledger/Table";
import {
  AttachButtons,
  DropZone,
  FileChips,
  uploadTray,
  useFileTrays,
} from "@/components/ledger/Upload";
import { WaitingChip } from "@/components/ledger/Thread";

export default function ThreadPage({
  params,
}: {
  params: Promise<{ organizationId: string; entityId: string; threadId: string }>;
}) {
  const { threadId } = use(params);
  const entityId = useEntityId();
  const organization = useOrganization();
  const can = useCan();
  const write = useLedgerWrite();
  const invalidate = useLedgerInvalidate();

  const path = entityId ? api(entityId, `/threads/${threadId}`) : null;
  const result = useLedger<Thread>(path);

  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiErrorBody | null>(null);

  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;
  const mayWrite = can("books.write");

  const send = async (body: Record<string, unknown>) => {
    if (!entityId) return;
    setBusy(true);
    setFailure(null);
    try {
      await write(api(entityId, `/threads/${threadId}/messages`), "POST", body);
      result.reload();
      // The sidebar count and the overview both move when a thread changes
      // hands, and neither is on this page.
      invalidate(api(entityId, "/overview"));
    } catch (thrown) {
      setFailure(
        thrown instanceof LedgerError
          ? thrown.body
          : { code: "unexpected", message: thrown instanceof Error ? thrown.message : String(thrown) },
      );
      throw thrown;
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page
      title={result.data?.subject ?? "Conversation"}
      icon={SECTION_ICONS.messages}
      description={
        scope ? (
          <Link href={href(scope, "/messages")} className="link inline-flex items-center gap-1.5">
            <ArrowLeft className="w-3.5 h-3.5" />
            All messages
          </Link>
        ) : undefined
      }
    >
      <Loaded result={result} skeleton={<TableSkeleton cols={1} rows={5} />}>
        {(thread) => (
          <div className="flex flex-col gap-5">
            <ThreadFacts thread={thread} />

            {failure && <ApiError error={failure} />}

            <div className="flex flex-col gap-5">
              {(thread.messages ?? []).map((message, i) => (
                <Message key={message.id} message={message} index={i} />
              ))}
            </div>

            {!mayWrite ? (
              <p className="surface m-0 px-4 py-3 subtle">
                You have read-only access to these books, so you can follow this conversation but not
                reply to it. Whoever gave you access can change that.
              </p>
            ) : (
              <Reply
                entityId={entityId!}
                thread={thread}
                busy={busy}
                onSend={send}
              />
            )}
          </div>
        )}
      </Loaded>
    </Page>
  );
}

/** The thread's own facts, above the transcript: whose move, how urgent, what
 *  in the books it is about. Everything that is true of the TOPIC rather than
 *  of any one message in it. */
function ThreadFacts({ thread }: { thread: Thread }) {
  const late = thread.due_date && thread.status === "open" ? overdueBy(thread.due_date, today()) : 0;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <WaitingChip thread={thread} />
      {thread.priority === "high" && thread.status === "open" && <Chip tone="danger">Urgent</Chip>}
      {thread.due_date && thread.status === "open" && (
        <Chip tone={late > 0 ? "warn" : "default"}>
          {late > 0 ? `${count(late, "day")} late` : `By ${day(thread.due_date)}`}
        </Chip>
      )}
      {thread.category && <Chip>{humanize(thread.category)}</Chip>}
      <span className="subtle text-[12px]">Started {day(thread.created_date)}</span>
      {thread.status === "resolved" && thread.resolved_date && (
        <span className="subtle text-[12px]">· Closed {day(thread.resolved_date)}</span>
      )}
    </div>
  );
}

/** One turn. The reader's own is a bubble on the right; the other side's is
 *  prose on the left under a name — see the note at the top of the file. */
function Message({ message, index }: { message: ThreadMessage; index: number }) {
  const mine = message.author === "client";

  return (
    <div
      className="list-row-enter flex flex-col gap-1.5"
      style={{ ["--row-i" as string]: index, alignItems: mine ? "flex-end" : "flex-start" }}
    >
      <span className="eyebrow">
        {mine ? "You" : message.author_name || "Your bookkeeper"}
        {" · "}
        <span className="normal-case tracking-normal">{instant(message.created_at)}</span>
      </span>

      <div
        className={mine ? "max-w-[78%] px-4 py-2.5 rounded-[18px] rounded-tr-[4px]" : "max-w-[78%]"}
        style={
          mine
            ? {
                background: "var(--surface)",
                border: "1px solid rgba(var(--ink-rgb),0.10)",
                boxShadow: "var(--sh-sm)",
              }
            : undefined
        }
      >
        <p className="m-0 text-[14.5px] leading-relaxed whitespace-pre-wrap break-words">
          {message.body}
        </p>
      </div>

      {message.documents && message.documents.length > 0 && (
        <div
          className="flex flex-wrap gap-1.5 max-w-[78%]"
          style={{ justifyContent: mine ? "flex-end" : "flex-start" }}
        >
          {message.documents.map((id) => (
            <span
              key={id}
              className="inline-flex items-center gap-1.5 h-[24px] px-2.5 rounded-full text-[11.5px]"
              style={{ background: "rgba(var(--ink-rgb),0.05)" }}
            >
              <Paperclip weight="duotone" className="w-3 h-3 shrink-0" />
              <code className="text-[11px]">{id}</code>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The reply box.
 *
 * One control decides more than it looks like: "this finishes it" closes the
 * thread with the same call that sends the message. Two separate acts — reply,
 * then close — is how a list fills up with conversations that ended months ago,
 * because the second one is the one nobody comes back for.
 */
function Reply({
  entityId,
  thread,
  busy,
  onSend,
}: {
  entityId: string;
  thread: Thread;
  busy: boolean;
  onSend: (body: Record<string, unknown>) => Promise<void>;
}) {
  const write = useLedgerWrite();
  const [text, setText] = useState("");
  const [resolve, setResolve] = useState(false);
  const trays = useFileTrays();
  const tray = trays.tray(thread.id);

  const ready = text.trim() !== "" || tray.sendable.length > 0;

  const send = async () => {
    const attached = await uploadTray(
      write,
      entityId,
      tray,
      `Sent in the conversation "${thread.subject}"`,
    );
    const documents = attached.map((a) => a.id);
    await onSend({
      author: "client",
      // A message that is only files still has to say something, and "here you
      // go" is what a person would have typed anyway.
      body: text.trim() || "Attached.",
      ...(documents.length ? { documents } : {}),
      ...(resolve ? { resolve: true } : {}),
    });
    setText("");
    setResolve(false);
    trays.clear();
  };

  return (
    <DropZone
      onDrop={tray.addDrop}
      disabled={busy}
      className="surface px-4 py-3.5 flex flex-col gap-3 transition-colors"
    >
      {thread.status === "resolved" && (
        <p className="subtle m-0 text-[12.5px]">
          This conversation is closed. Replying reopens it.
        </p>
      )}

      <div className="field">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          maxLength={20000}
          disabled={busy}
          placeholder="Write a reply…"
          aria-label="Reply"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <AttachButtons onFiles={tray.addFiles} disabled={busy} />
        <span className="subtle text-[12px]">or drop files and folders here</span>
        <span className="flex-1" />
        {thread.status === "open" && (
          <button
            type="button"
            aria-pressed={resolve}
            disabled={busy}
            onClick={() => setResolve((v) => !v)}
            title={
              resolve
                ? "Sending this closes the conversation"
                : "Sending this leaves the conversation open"
            }
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-full border-none cursor-pointer text-[12px] font-medium transition-colors disabled:opacity-50 disabled:cursor-default"
            style={
              resolve
                ? { background: "rgba(21,181,171,0.14)", color: "var(--cyan-text)" }
                : { background: "rgba(var(--ink-rgb),0.05)", color: "var(--steel)" }
            }
          >
            <CheckCircle weight={resolve ? "fill" : "duotone"} className="w-3.5 h-3.5" />
            This finishes it
          </button>
        )}
        <Button variant="primary" onClick={() => void send()} disabled={busy || !ready}>
          <PaperPlaneTilt weight="fill" className="w-3.5 h-3.5" />
          {busy ? "Sending…" : "Send"}
        </Button>
      </div>

      <FileChips tray={tray} disabled={busy} />
    </DropZone>
  );
}
