"use client";

// The one screen in this app that talks rather than reports.
//
// Everywhere else states what is true about the books. Here somebody is asking
// — `GET /v1/entities/{id}/threads`, one thread per topic, each a conversation
// with whoever keeps these books. The reader of this app is always the CLIENT,
// so every message they send goes out as `author: "client"` and every thread
// they open waits on the firm.
//
// A LIST, and not the conversation itself. Two levels rather than one because a
// thread is a real place: it has an address you can send somebody, it keeps its
// scroll position, and the reply box belongs to one topic rather than floating
// over all of them. The row's job is only to answer "is there anything for me,
// and how urgent" — which is `waiting_on`, and it is what the whole layout is
// arranged around.

import { useState } from "react";
import Link from "next/link";
import { PaperPlaneTilt, Plus } from "@phosphor-icons/react";
import {
  LedgerError,
  useCan,
  useOrganization,
  useEntityId,
  useLedger,
  useLedgerInvalidate,
  useLedgerWrite,
  qs,
} from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import type { ApiErrorBody, Page as PageEnvelope, Thread } from "@/lib/ledger/types";
import { count, day, humanize, overdueBy, today } from "@/lib/ledger/format";
import { Button, Chip, Empty, Page } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { ApiError } from "@/components/ledger/ApiError";
import { Loaded } from "@/components/ledger/Loaded";
import { TableSkeleton } from "@/components/ledger/Table";
import { FilterBar } from "@/components/ledger/FilterBar";
import {
  AttachButtons,
  DropZone,
  FileChips,
  uploadTray,
  useFileTrays,
} from "@/components/ledger/Upload";
import { WaitingChip, relativeTime } from "@/components/ledger/Thread";

export default function MessagesPage() {
  const entityId = useEntityId();
  const organization = useOrganization();
  const can = useCan();
  const write = useLedgerWrite();
  const invalidate = useLedgerInvalidate();

  const [status, setStatus] = useState<"open" | "resolved">("open");
  const result = useLedger<PageEnvelope<Thread>>(
    entityId ? api(entityId, `/threads${qs({ status, limit: 100 })}`) : null,
  );

  const [composing, setComposing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiErrorBody | null>(null);

  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;
  const mayWrite = can("books.write");

  return (
    <Page
      title="Messages"
      icon={SECTION_ICONS.messages}
      description="Conversations with whoever keeps these books."
      actions={
        mayWrite && !composing ? (
          <Button variant="primary" onClick={() => setComposing(true)}>
            <Plus weight="bold" className="w-3.5 h-3.5" />
            New conversation
          </Button>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-4">
        <FilterBar
          label="Which conversations"
          value={status}
          onChange={(v) => setStatus((v as "open" | "resolved") ?? "open")}
          options={[
            { value: "open", label: "Open" },
            { value: "resolved", label: "Done" },
          ]}
        />

        {failure && <ApiError error={failure} />}

        {composing && entityId && (
          <NewThread
            entityId={entityId}
            busy={busy}
            onCancel={() => setComposing(false)}
            onSend={async (body) => {
              setBusy(true);
              setFailure(null);
              try {
                await write(api(entityId, "/threads"), "POST", body);
                setComposing(false);
                result.reload();
                invalidate(api(entityId, "/overview"));
              } catch (thrown) {
                setFailure(
                  thrown instanceof LedgerError
                    ? thrown.body
                    : { code: "unexpected", message: String(thrown) },
                );
                throw thrown;
              } finally {
                setBusy(false);
              }
            }}
          />
        )}

        <Loaded result={result} skeleton={<TableSkeleton cols={2} rows={4} />}>
          {(data) =>
            data.data.length === 0 ? (
              <Empty
                title={status === "open" ? "Nothing open" : "Nothing finished yet"}
                hint={
                  status === "open"
                    ? "No conversation is waiting on anyone. Start one whenever you have something to send or ask."
                    : "Conversations that have been closed are kept here, with everything that was said in them."
                }
                action={
                  mayWrite && status === "open" && !composing ? (
                    <Button variant="primary" onClick={() => setComposing(true)}>
                      <Plus weight="bold" className="w-3.5 h-3.5" />
                      New conversation
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <div className="flex flex-col gap-2">
                {data.data.map((thread, i) => (
                  <ThreadRow
                    key={thread.id}
                    thread={thread}
                    index={i}
                    to={scope ? href(scope, `/messages/${thread.id}`) : "#"}
                  />
                ))}
              </div>
            )
          }
        </Loaded>
      </div>
    </Page>
  );
}

/**
 * One conversation, as a row.
 *
 * The whole row is the link (`.row-link`, globals.css) rather than the subject
 * alone — there is exactly one thing to do with a thread and making the reader
 * aim at four words of a title is the kind of target that gets missed on a
 * phone.
 */
function ThreadRow({ thread, index, to }: { thread: Thread; index: number; to: string }) {
  const late = thread.due_date && thread.status === "open" ? overdueBy(thread.due_date, today()) : 0;
  const mine = thread.waiting_on === "client" && thread.status === "open";

  return (
    <div
      className="surface list-row-enter relative px-4 py-3.5 flex flex-col gap-2 transition-colors hover:bg-[rgba(var(--ink-rgb),0.02)]"
      style={{ ["--row-i" as string]: index }}
    >
      <div className="flex items-start gap-3">
        {/* An unread-style dot, but it means "your move" rather than "unread" —
            a thread you have already answered is not something to act on. */}
        <span
          aria-hidden
          className="mt-[7px] w-2 h-2 shrink-0 rounded-full"
          style={{ background: mine ? "var(--indigo)" : "transparent" }}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            {/* `.row-link` goes on the ANCHOR, not the row: its ::after is
                what stretches this link to the row's edges. On the container it
                would be an invisible box sitting ON TOP of the link, and the
                row would stop being clickable at all. */}
            <Link
              href={to}
              className="row-link link min-w-0 flex-1 text-[14.5px] font-medium truncate"
              style={{ fontWeight: mine ? 600 : 500 }}
            >
              {thread.subject}
            </Link>
            <span className="subtle shrink-0 text-[12px]">
              {relativeTime(thread.last_message.at)}
            </span>
          </div>

          <p className="subtle m-0 mt-1 text-[13px] line-clamp-2">
            {thread.last_message.author === "client" ? "You: " : ""}
            {thread.last_message.preview}
          </p>

          <div className="flex flex-wrap items-center gap-1.5 mt-2">
            <WaitingChip thread={thread} />
            {thread.priority === "high" && thread.status === "open" && <Chip tone="danger">Urgent</Chip>}
            {thread.due_date && thread.status === "open" && (
              <Chip tone={late > 0 ? "warn" : "default"}>
                {late > 0 ? `${count(late, "day")} late` : `By ${day(thread.due_date)}`}
              </Chip>
            )}
            {thread.category && <Chip>{humanize(thread.category)}</Chip>}
            {thread.message_count > 1 && (
              <span className="subtle text-[12px]">{count(thread.message_count, "message")}</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Starting a conversation.
 *
 * A subject AND a first message, both required, because that is what the API
 * takes and because the two do different jobs: the subject is what this will be
 * called in a list six weeks from now, and the body is the thing you actually
 * wanted to say. A thread with a good body and no subject is unfindable.
 */
function NewThread({
  entityId,
  busy,
  onCancel,
  onSend,
}: {
  entityId: string;
  busy: boolean;
  onCancel: () => void;
  onSend: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const trays = useFileTrays();
  const tray = trays.tray("new");
  const write = useLedgerWrite();

  const ready = subject.trim() !== "" && body.trim() !== "";

  const send = async () => {
    // Files first, so the ids exist by the time the thread names them. A failure
    // here leaves uploaded documents and no thread, which is the safe direction:
    // the evidence is in the books either way.
    const attached = await uploadTray(write, entityId, tray, `Sent with: ${subject.trim()}`);
    const documents = attached.map((a) => a.id);
    await onSend({
      author: "client",
      subject: subject.trim(),
      body: body.trim(),
      ...(documents.length ? { documents } : {}),
    });
    setSubject("");
    setBody("");
    trays.clear();
  };

  return (
    <DropZone
      onDrop={tray.addDrop}
      disabled={busy}
      className="surface px-4 py-3.5 flex flex-col gap-3 transition-colors"
    >
      <div className="field">
        <input
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          maxLength={300}
          disabled={busy}
          autoFocus
          placeholder="What is this about?"
          aria-label="Subject"
          className="text-[14.5px] font-medium"
        />
      </div>
      <div className="field">
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={4}
          maxLength={20000}
          disabled={busy}
          placeholder="Everything you want to say about it — ask for as much as you like in one message."
          aria-label="Message"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <AttachButtons onFiles={tray.addFiles} disabled={busy} />
        <span className="subtle text-[12px]">or drop files and folders here</span>
        <span className="flex-1" />
        <Button onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button variant="primary" onClick={() => void send()} disabled={busy || !ready}>
          <PaperPlaneTilt weight="fill" className="w-3.5 h-3.5" />
          {busy ? "Sending…" : "Send"}
        </Button>
      </div>

      <FileChips tray={tray} disabled={busy} />
    </DropZone>
  );
}
