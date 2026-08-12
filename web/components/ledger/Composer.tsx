"use client";

// The box at the bottom of every screen.
//
// It is docked in the shell rather than living on a page of its own, because
// the moment somebody wants to ask for something is the moment they are looking
// at the thing they want asked about — a bill that is wrong, a bank line that
// will not match, a report that does not say what they expected. Making them
// navigate to a composer first is making them leave the evidence behind.
//
// WHAT IT SENDS IS TEXT, and mentions are part of that text (see
// `Mentions.tsx`): the badge the reader sees is `@BILL-0007`, and what reaches
// the agent is `@BILL-0007 (bill_9f3ak2…)`. There is no second structured
// channel carrying the references, deliberately — the session's prompt is what
// is stored, what is shown back on the session page, and what an auditor reads
// a year later, and a prompt whose meaning depends on a sidecar the transcript
// does not show is a prompt that cannot be reread.
//
// FILES GO IN THE BOOKS FIRST, NOT IN THE MESSAGE. An attached file is uploaded
// to `POST /v1/entities/{e}/documents/upload` and its id travels in the
// session's `documents` field; the prompt itself carries only the plain filename
// — see `promptWith`, which explains at length why. Nothing in this component
// talks to the agent host, and nothing in this app does: `convex/agent.ts`, on
// the Ledger deployment, reads those bytes back out and hands them over, so the
// file is in the run's workspace under the name this prompt already used.
//
// So the file lands somewhere permanent, which is why the upload happens ON
// SEND rather than when the file is picked. An abandoned draft would otherwise
// leave a stray document in a client's evidence — real books, audited by
// somebody a year from now — and no screen would explain where it came from.
//
// A CONTENTEDITABLE, NOT A TEXTAREA. A textarea holds one string, and a badge
// is not a string — the alternatives are drawing fake chips on an overlay and
// keeping them aligned with the real caret, or keeping the references in a list
// beside the box where they stop being part of the sentence. So the draft is a
// small DOM: text nodes, and `contenteditable="false"` spans the browser treats
// as single characters (one Backspace removes a whole badge, which is exactly
// what somebody expects of it). React does not own the inside of that element —
// it renders no children and never re-renders them — and `serialize` below is
// the one place that turns it back into a string.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import { ArrowUp, AtSign, Paperclip } from "lucide-react";
import {
  LedgerError,
  useCan,
  useEntityId,
  useLedger,
  useLedgerInvalidate,
  useLedgerWrite,
  useOrganization,
} from "@/lib/ledger/client";
import {
  NEW_SESSION,
  SESSIONS,
  SESSIONS_RESOURCE,
  api,
  href,
  sessionOnScreen,
  startingSession,
} from "@/lib/ledger/paths";
import type { AgentSessionDetail, ApiErrorBody } from "@/lib/ledger/types";
import { humanize } from "@/lib/ledger/format";
import { useNav } from "@/components/shell/PageTransition";
import { ApiError } from "./ApiError";
import {
  MentionMenu,
  mentionToken,
  useDebounced,
  useMentionSearch,
  type Mention,
} from "./Mentions";
import { DropZone, FileChips, uploadTray, useFileTrays, type Attached } from "./Upload";

// ------------------------------------------------------------- the draft's DOM

/** Where an unfinished `@…` is: the text node holding it, the span it occupies,
 *  and what has been typed so far. Recomputed from the live selection every
 *  time it is needed — a position remembered across keystrokes is a position
 *  that is wrong by the next one. */
type Spot = { node: Text; start: number; end: number; query: string };

/** A mention is opened by `@` at the start of the draft or after whitespace,
 *  and runs until the next space. Requiring the boundary is what keeps an email
 *  address from opening the menu halfway through being typed. */
const AT = /(?:^|\s)@([^\s@]*)$/;

function findSpot(root: HTMLElement): Spot | null {
  const selection = window.getSelection();
  if (!selection || !selection.isCollapsed || selection.rangeCount === 0) return null;
  const node = selection.anchorNode;
  if (!(node instanceof Text) || !root.contains(node)) return null;
  const before = node.data.slice(0, selection.anchorOffset);
  const found = AT.exec(before);
  if (!found) return null;
  return {
    node,
    start: before.length - found[1].length - 1,
    end: selection.anchorOffset,
    query: found[1],
  };
}

/**
 * The draft, as the string that gets sent.
 *
 * `innerText` would nearly work and would quietly drop the ids: a badge renders
 * as its label, and the whole point of the badge is the id behind it. So the
 * tree is walked, and the three things it can hold are handled by name — text,
 * a badge, and whatever element the browser decided a newline was.
 */
function serialize(root: HTMLElement): string {
  let out = "";
  const walk = (parent: Node) => {
    for (const node of Array.from(parent.childNodes)) {
      if (node instanceof Text) {
        // A non-breaking space is what holds the caret's place after a badge;
        // it is a space by the time anybody reads it.
        out += node.data.replace(/\u00a0/g, " ");
        continue;
      }
      if (!(node instanceof HTMLElement)) continue;
      const id = node.dataset.mentionId;
      if (id) {
        out += mentionToken({ id, label: node.dataset.mentionLabel ?? id });
        continue;
      }
      if (node.tagName === "BR") {
        out += "\n";
        continue;
      }
      // Shift+Enter leaves a <div> or a <p> behind in most browsers. Each one
      // begins a line, except the first, which is already on one.
      if (out !== "" && !out.endsWith("\n")) out += "\n";
      walk(node);
    }
  };
  walk(root);
  return out.trim();
}

function isEmpty(root: HTMLElement): boolean {
  return serialize(root) === "";
}

/**
 * The draft plus whatever was attached to it, as one prompt.
 *
 * PLAIN FILENAMES, and the ids are deliberately NOT in here. They travel in the
 * session's `documents` field instead, because something other than the agent
 * reads them — `convex/agent.ts` fetches those files and hands them to
 * the agent host, which puts them in the run's workspace under exactly these
 * names. So by the time the agent reads this line, `statement-03.pdf` is a file
 * it can open, and the name is the true and complete way to refer to it.
 *
 * It was not always. Written as `@Ysfh3p.jpg (doc_tu3…)` — the form the mention
 * badges use — an agent went looking for `files/@Ysfh3p.jpg`, found nothing, and
 * asked the reader to upload the image again. The mention form is right for a
 * bill (a `bill_…` exists nowhere but in these books) and wrong for a file,
 * which every agent host also has its own notion of. The fix was to make the
 * file actually be there rather than to describe it more precisely.
 */
function promptWith(typed: string, attached: Attached[]): string {
  if (attached.length === 0) return typed;
  const names = attached.map((a) => a.name).join(", ");
  const line = `Attached: ${names}`;
  return typed ? `${typed}\n\n${line}` : line;
}

/** The badge itself. Built with DOM calls rather than rendered, because React
 *  does not own the inside of the editor — see the header. */
function badgeFor(mention: Mention): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = "mention";
  el.contentEditable = "false";
  el.dataset.mentionId = mention.id;
  el.dataset.mentionKind = mention.kind;
  el.dataset.mentionLabel = mention.label;
  el.textContent = mention.label;
  // What the agent is actually going to be handed, for anybody who wonders
  // which of the two Acmes this one is.
  el.title = `${humanize(mention.kind)} · ${mention.id}`;
  return el;
}

/** Put the caret in the draft, at the end of it, unless it is already
 *  somewhere in there. `focus()` alone lands at the START in most browsers,
 *  which would type the next character in front of the sentence. */
function focusEnd(root: HTMLElement) {
  const selection = window.getSelection();
  const inside = selection?.anchorNode && root.contains(selection.anchorNode);
  root.focus();
  if (inside) return;
  const range = document.createRange();
  range.selectNodeContents(root);
  range.collapse(false);
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/** Swap the `@query` the reader typed for the badge they picked, and leave the
 *  caret after it with a space to carry on into. */
function replaceSpot(root: HTMLElement, spot: Spot, mention: Mention) {
  const range = document.createRange();
  range.setStart(spot.node, spot.start);
  range.setEnd(spot.node, spot.end);
  range.deleteContents();

  const badge = badgeFor(mention);
  range.insertNode(badge);
  // A trailing ordinary space at the end of a contenteditable is collapsed away
  // and the caret lands back against the badge; a non-breaking one holds.
  const space = document.createTextNode("\u00a0");
  badge.parentNode?.insertBefore(space, badge.nextSibling);

  const after = document.createRange();
  after.setStart(space, 1);
  after.collapse(true);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(after);
  root.focus();
}

// ------------------------------------------------------------------ the box

/** One of the quiet round buttons in the composer's bottom row. Two of them
 *  now, so the shape lives in one place. */
function IconButton({
  onClick,
  label,
  title,
  disabled,
  children,
}: {
  onClick: () => void;
  label: string;
  title: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={title}
      className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-none bg-transparent text-[var(--steel)] transition-colors hover:bg-[rgba(var(--ink-rgb),0.06)] hover:text-[var(--ink)] disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}

// -------------------------------------------------------------- starting one

/**
 * ASKING FOR SOMETHING NEW, from anywhere.
 *
 * The box is docked on every screen, so a new session has never needed a page
 * to be typed on — but "New" is a control, and a control whose whole effect is
 * a caret moving into a box at the bottom of the window is a control that looks
 * broken. You press it, the screen does not change, and the one thing that did
 * change is 700px away from the pointer. So it goes somewhere now: `sessions/new`,
 * which says what a session is, offers a few openings, and hands the caret to
 * the same docked box.
 *
 * The box everywhere ELSE is untouched, and that is the point of docking it —
 * asking about the bill you are looking at still costs no navigation. This is
 * the route for when you have not got anything on screen to ask about yet.
 *
 * `start` also carries the OPENING, for the suggestions on that screen: what
 * they do is fill the draft, which only the composer can do to itself.
 */
type NewSession = {
  /** Go to the screen that starts one, and put the reader in the box. With a
   *  prompt, the box arrives already holding it. */
  start: (prompt?: string) => void;
  /** The composer, handing over the two things this needs of it. Null on the
   *  way out, so a stale editor is never written into. */
  hold: (box: ComposerBox | null) => void;
};

/** What the docked box lets the rest of the app do to it, and no more. */
type ComposerBox = {
  focus: () => void;
  /** Replace the draft with this text, caret at the end. */
  fill: (text: string) => void;
};

const NewSessionCtx = createContext<NewSession>({ start: () => {}, hold: () => {} });

export const useNewSession = () => useContext(NewSessionCtx);

export function NewSessionProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const organization = useOrganization();
  const entityId = useEntityId();
  const { leaveTo } = useNav();

  /** A ref rather than state: the composer registers once and nothing re-renders
   *  because of it. */
  const composer = useRef<ComposerBox | null>(null);
  const hold = useCallback((b: ComposerBox | null) => {
    composer.current = b;
  }, []);

  const start = useCallback(
    (prompt?: string) => {
      // No box — no entity yet, or a reader who may only read — and then there
      // is nothing to start. Checked BEFORE the navigation, so the chord never
      // moves somebody off the page they are reading to no end.
      const box = composer.current;
      if (!box) return;
      if (organization && entityId && !startingSession(pathname)) {
        leaveTo(href({ organizationId: organization.id, entityId }, NEW_SESSION));
      }
      // Immediately, and not after the navigation: the box is docked in the
      // shell rather than on the page, so it is not going anywhere — and a
      // caret that waited for a route change would arrive after the reader had
      // started typing. Without a prompt a half-written draft is deliberately
      // left alone; it is theirs.
      if (prompt) box.fill(prompt);
      else box.focus();
    },
    [pathname, organization, entityId, leaveTo],
  );

  // ⇧⌘O, on the document, for the same reason ⌘K is: it has to answer from
  // inside the composer's own contenteditable, where "o" is text and "⇧⌘o" is
  // not.
  //
  // NOT ⌘N, which every browser keeps for a new window and never hands to the
  // page — a shortcut the app prints on a row and then cannot honour is worse
  // than no shortcut. ⇧⌘O is free, is what every other box like this one uses
  // for the same act, and is a chord the page is actually allowed to have.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "o" && e.key !== "O") return;
      if (!e.metaKey && !e.ctrlKey) return;
      if (!e.shiftKey || e.altKey) return;
      e.preventDefault();
      start();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [start]);

  const value = useMemo(() => ({ start, hold }), [start, hold]);

  return <NewSessionCtx.Provider value={value}>{children}</NewSessionCtx.Provider>;
}

export function Composer() {
  const entityId = useEntityId();
  const organization = useOrganization();
  const can = useCan();
  const write = useLedgerWrite();
  const invalidate = useLedgerInvalidate();
  const { leaveTo } = useNav();

  const editor = useRef<HTMLDivElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const [empty, setEmpty] = useState(true);
  /** What the box is doing, as the sentence it says while doing it — null when
   *  it is doing nothing. A string rather than a flag because the two stages of
   *  a send take visibly different amounts of time: encoding and uploading a
   *  scan is the slow one, and a box that says "opening" through it is lying
   *  about which part somebody is waiting on. */
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<ApiErrorBody | null>(null);
  /** What has been typed after an `@`, or null when no menu is open. The empty
   *  string is a real value — `@` on its own opens the menu with nothing in it. */
  const [query, setQuery] = useState<string | null>(null);
  const [index, setIndex] = useState(0);

  /** One destination — this box — so one key. The hook is keyed because the
   *  message screens have a tray per card; here the key is a constant. */
  const trays = useFileTrays();
  const tray = trays.tray("composer");

  const settled = useDebounced(query, 140);
  const { groups, loading } = useMentionSearch(entityId, settled);
  const flat = groups.flatMap((g) => g.items);
  const open = query !== null;

  useEffect(() => setIndex(0), [settled]);
  useEffect(() => {
    setIndex((i) => Math.min(i, Math.max(0, flat.length - 1)));
  }, [flat.length]);

  /** What "New session", ⇧⌘O and the openings on `sessions/new` do, once there
   *  is a box to do it to. The caret goes to the END of whatever is there,
   *  which is where a draft is carried on from.
   *
   *  `fill` REPLACES, because it is only ever reached by clicking a sentence
   *  that is offered as the thing to send — the same bargain every suggestion
   *  chip makes. `textContent` is enough for it: a suggestion is words, and the
   *  badges that make this a contenteditable are only ever built by picking a
   *  mention. */
  const { hold } = useNewSession();
  useEffect(() => {
    hold({
      focus: () => {
        if (editor.current) focusEnd(editor.current);
      },
      fill: (text: string) => {
        const root = editor.current;
        if (!root) return;
        root.textContent = text;
        setEmpty(false);
        setQuery(null);
        // Dropped first, because `focusEnd` leaves a caret that is already
        // inside the box where it is — and a caret in an EMPTY box that was
        // just focused counts as inside, which would put it in front of the
        // sentence we have only this moment written.
        window.getSelection()?.removeAllRanges();
        focusEnd(root);
      },
    });
    return () => hold(null);
  }, [hold]);

  /** Escape closes the menu over an `@word` that is still sitting in the draft,
   *  and every keystroke after it would find that word again and reopen. So the
   *  dismissal holds until the caret LEAVES the word — which is the moment the
   *  reader could plausibly want the menu back. */
  const dismissed = useRef(false);

  /** Re-read the draft after anything that could have moved the caret or the
   *  text. Cheap: the draft is a sentence, not a document. */
  const sync = useCallback(() => {
    const root = editor.current;
    if (!root) return;
    setEmpty(isEmpty(root));
    const spot = findSpot(root);
    if (!spot) {
      dismissed.current = false;
      setQuery(null);
      return;
    }
    setQuery(dismissed.current ? null : spot.query);
  }, []);

  const pick = useCallback(
    (mention: Mention) => {
      const root = editor.current;
      if (!root) return;
      // Found again rather than remembered: the menu was open across several
      // keystrokes and the node it was opened on may have been split since.
      const spot = findSpot(root);
      if (spot) replaceSpot(root, spot, mention);
      dismissed.current = false;
      setQuery(null);
      setIndex(0);
      setEmpty(isEmpty(root));
    },
    [],
  );

  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;

  /**
   * WHICH CONVERSATION THIS IS.
   *
   * On a session's own page the box continues that session, and everywhere else
   * it opens a new one. That is the same rule every messaging surface has and
   * the reason this box is docked in the shell at all: what you type is about
   * what you are looking at. Asking a follow-up somewhere else would be asking
   * it about nothing in particular.
   *
   * The session is read from the SAME path its page reads, so this is a cache
   * hit and not a second round trip — and it is what tells the box whether the
   * agent is still working, which is the one state a follow-up cannot be sent
   * into.
   */
  const openSessionId = sessionOnScreen(usePathname());
  const { data: openSession } = useLedger<AgentSessionDetail>(
    entityId && openSessionId ? api(entityId, `/sessions/${openSessionId}`) : null,
  );
  const working = openSession?.status === "running";
  /** A session that expired cannot be carried on — Ledger refuses the turn and
   *  so does the agent host, because the run behind it is gone. */
  const ended = openSession?.status === "expired";
  const following = Boolean(openSessionId) && !ended;

  const submit = useCallback(async () => {
    const root = editor.current;
    if (!root || !entityId || !scope || busy) return;
    const typed = serialize(root);
    const sending = tray.sendable;
    // Files with no words is a real thing to send — "here, deal with these" —
    // and the attachment line below becomes the whole prompt. Nothing at all is
    // not.
    if (!typed && sending.length === 0) return;

    // Emptied NOW, and held aside, so that the box is ready for the next
    // thought while this one is being recorded. The tray is NOT cleared yet: it
    // is about to be uploaded from, and a failure has to leave the files where
    // the reader can see them and press Enter again.
    const held = root.innerHTML;
    root.innerHTML = "";
    setEmpty(true);
    setQuery(null);
    const opening = following ? "Asking…" : "Opening a session…";
    setBusy(
      sending.length === 0
        ? opening
        : sending.length === 1
          ? `Attaching ${sending[0].path}…`
          : `Attaching ${sending.length} files…`,
    );
    setFailure(null);
    try {
      // Files first: the prompt has to carry their ids, and their ids do not
      // exist until the bytes are in the books. A failure here throws before a
      // session is recorded, which is the right direction — a session naming
      // documents that never landed would be a question about nothing.
      const attached = sending.length
        ? await uploadTray(write, entityId, tray, "Attached to an agent session")
        : [];
      const prompt = promptWith(typed, attached);
      if (sending.length) setBusy(opening);

      // ONE ROUND TRIP BEFORE ANYTHING ELSE, and it is an ordinary Ledger write:
      // the question is recorded, and a question that exists can be shown.
      // Reaching the agent is the slow part — a run answers in seconds or in
      // half an hour — and waiting for it here is what used to keep a new
      // session out of the sidebar, and the reader on this page, for as long as
      // the agent felt like thinking.
      // The ids, structurally, beside the prompt that names the files. Whether
      // this is the first turn or the ninth, they are what
      // `convex/agent.ts` reads to hand the agent host the bytes.
      const documents = attached.length ? { documents: attached.map((a) => a.id) } : {};

      const sessionId = following
        ? // The next turn of the conversation on screen. Nothing navigates: the
          // page it lands on is the one being read.
          (
            (await write(
              api(entityId, `${SESSIONS_RESOURCE}/${openSessionId}/messages`),
              "POST",
              { prompt, ...documents },
            )) as { id: string }
          ).id
        : (
            (await write(api(entityId, SESSIONS_RESOURCE), "POST", {
              prompt,
              ...documents,
            })) as { id: string }
          ).id;

      // Recorded, so the files belong to that session now rather than to this
      // box. Cleared here and not in `finally`: a send that failed keeps them.
      trays.clear();

      // The sidebar's list, before any navigation, so the row is already there
      // when the screen it belongs to arrives.
      // The session's own page is dropped too: it is showing the turn before
      // this one, and on a follow-up it is the screen being read right now.
      invalidate(api(entityId, SESSIONS));
      invalidate(api(entityId, `/sessions/${sessionId}`));

      // And that is the whole of it. Recording the question is also what starts
      // it: the deployment schedules delivery the moment the write lands
      // (`convex/dispatch.ts` → `convex/agent.ts`), so this box does not have to
      // set anything going, wait on anything, or still be open when the answer
      // arrives. It used to do all three.

      if (!following) leaveTo(href(scope, `/sessions/${sessionId}`));
    } catch (thrown) {
      root.innerHTML = held;
      setEmpty(isEmpty(root));
      setFailure(
        thrown instanceof LedgerError
          ? thrown.body
          : {
              code: "unexpected",
              message: thrown instanceof Error ? thrown.message : String(thrown),
            },
      );
    } finally {
      setBusy(null);
    }
  }, [
    busy,
    entityId,
    following,
    invalidate,
    leaveTo,
    openSessionId,
    scope,
    tray,
    trays,
    write,
  ]);

  /** Whether there is anything to send, and anywhere to send it. Files count on
   *  their own — the reader can see them sitting in the box, and a send button
   *  that stays grey with a full tray explains nothing about why. A session
   *  that is still working takes nothing: the answer it is writing is what the
   *  next question will be about, and both ends refuse a turn asked over the
   *  top of one in flight. */
  const ready = busy === null && !working && (!empty || tray.sendable.length > 0);

  // Nothing to compose against yet, or nothing this person may do with it. A
  // permanently disabled box is furniture that explains itself to nobody, so a
  // reader who may only read gets no box and no "New session" row either —
  // what they can do here is read the sessions in the sidebar.
  if (!entityId || !organization || !can("books.write")) return null;

  const startMention = () => {
    const root = editor.current;
    if (!root) return;
    focusEnd(root);
    // Placed at the caret, with the space the pattern needs in front of it when
    // the draft does not already end in one.
    const selection = window.getSelection();
    const node = selection?.anchorNode;
    const before =
      node instanceof Text && selection ? node.data.slice(0, selection.anchorOffset) : "";
    document.execCommand("insertText", false, before === "" || /\s$/.test(before) ? "@" : " @");
    sync();
  };

  return (
    <div className="shrink-0 px-4 pb-4 pt-1 sm:px-8 sm:pb-5">
      <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-2">
        {failure && <ApiError error={failure} />}

        {open && (
          <MentionMenu
            groups={groups}
            // Either the debounce has not fired yet or nothing has answered —
            // both are "we don't know what matches", and the menu says the same
            // thing for both.
            loading={settled !== query || loading}
            flat={flat}
            index={index}
            onHover={setIndex}
            onPick={pick}
          />
        )}

        {/* The whole box takes a drop, rather than a strip inside it: somebody
            dragging a statement at a text field aims at the text field. */}
        <DropZone
          onDrop={tray.addDrop}
          // Less padding below than above, on purpose: the top edge sits over a
          // line of text, which carries its own leading, while the bottom edge
          // sits under a filled circle that runs to its own edge. Equal padding
          // measures equal and LOOKS bottom-heavy.
          className="composer px-4 pt-3 pb-2 flex flex-col gap-1.5 transition-colors"
          // Clicking the padding around the text should put the caret in it,
          // the way clicking the padding of an input does.
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && editor.current) {
              e.preventDefault();
              focusEnd(editor.current);
            }
          }}
        >
          {/* Above the text, where an attachment goes in every other box like
              this one — and where it is still visible with a long draft, which
              it would not be under a scrolled editor. */}
          <FileChips tray={tray} disabled={busy !== null} />

          <div className="relative">
            {empty && (
              <span
                aria-hidden
                // Same size and leading as the editor beneath it, or the two
                // sit on different baselines and the box twitches on the first
                // keystroke.
                className="pointer-events-none absolute inset-x-0 top-0 truncate text-[13.5px] leading-[1.5] text-[var(--steel)]"
              >
                {busy ??
                  (working
                    ? // The one state the box cannot be typed into usefully, so
                      // it says which state that is rather than sitting grey.
                      "Working — it takes the next question once it has answered"
                    : tray.items.length > 0
                      ? // The files are already on screen; what is missing is
                        // the instruction, and Enter would send them with none.
                        "Say what to do with these — or send them as they are"
                      : following
                        ? // A follow-up lands in the same conversation, with
                          // everything the last turn read still in front of it.
                          "Ask this session something else — type @ to point at a record…"
                        : "Ask for something — type @ to point at an account, a bill, a customer…")}
              </span>
            )}
            <div
              ref={editor}
              // Deliberately NOT `contentEditable={!busy}`: the box is already
              // empty by the time a send is in flight, and locking it means the
              // next thought waits on a network call. Only the send is gated.
              contentEditable
              suppressContentEditableWarning
              role="textbox"
              aria-multiline
              aria-label="Ask the agent to do something"
              spellCheck
              onInput={sync}
              onKeyUp={sync}
              onMouseUp={sync}
              onBlur={() => setQuery(null)}
              onPaste={(e) => {
                // A pasted FILE is an attachment, not text — this is how a
                // screenshot of the thing somebody is asking about gets in, and
                // it is the fastest route there is for it.
                if (e.clipboardData.files.length > 0) {
                  e.preventDefault();
                  tray.addFiles(e.clipboardData.files);
                  return;
                }
                // Otherwise plain text only. A copied table or a styled
                // paragraph would arrive as markup this editor has no way to
                // serialize, and `insertText` keeps the browser's own undo stack
                // intact where a manual range insert would not.
                e.preventDefault();
                document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
                sync();
              }}
              onKeyDown={(e) => {
                if (open) {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    dismissed.current = true;
                    setQuery(null);
                    return;
                  }
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setIndex((i) => Math.min(i + 1, flat.length - 1));
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setIndex((i) => Math.max(i - 1, 0));
                    return;
                  }
                  // With nothing found, these keys fall through — Enter still
                  // sends, and Tab still leaves the box.
                  const chosen = flat[index] ?? flat[0];
                  if (chosen && ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab")) {
                    e.preventDefault();
                    pick(chosen);
                    return;
                  }
                }
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void submit();
                }
              }}
              className="max-h-[35vh] min-h-[22px] w-full overflow-y-auto whitespace-pre-wrap break-words text-[13.5px] leading-[1.5] outline-none"
            />
          </div>

          {/* Pulled a notch left so the first icon's GLYPH lines up with the
              text above it rather than its invisible hover circle. */}
          <div className="-ml-1 flex items-center gap-0.5">
            <IconButton
              onClick={startMention}
              label="Reference something in these books"
              title="Reference an account, a document or a person"
            >
              <AtSign className="h-4 w-4" />
            </IconButton>
            {/* One picker, for files. A folder needs `webkitdirectory` and an
                input of its own — see Upload.tsx — and a second button for it
                is weight this row cannot carry; a dropped folder still walks. */}
            <input
              ref={files}
              type="file"
              multiple
              className="hidden"
              onChange={() => {
                const input = files.current;
                if (!input) return;
                tray.addFiles(input.files);
                // Cleared so picking the SAME file twice in a row still fires.
                input.value = "";
              }}
            />
            <IconButton
              onClick={() => files.current?.click()}
              label="Attach a file"
              title="Attach a file — or drop it here, or paste a screenshot"
              disabled={busy !== null}
            >
              <Paperclip className="h-4 w-4" />
            </IconButton>
            {/* Only while something is in flight. Idle, the row says nothing:
                Enter sends, which is what Enter does in every box like this
                one, and a permanent line of instructions beneath a box the
                reader has already understood is furniture. */}
            {busy && <span className="ml-1 text-[11.5px] text-[var(--steel)]">{busy}</span>}
            <span className="flex-1" />
            <button
              type="button"
              onClick={() => void submit()}
              disabled={!ready}
              aria-label="Send"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-none"
              style={{
                background: ready ? "var(--ink)" : "var(--line)",
                color: ready ? "var(--paper)" : "var(--steel)",
                cursor: ready ? "pointer" : "default",
                // Pops from slightly small to full as it becomes usable.
                transform: ready ? "scale(1)" : "scale(0.88)",
                transition:
                  "background 120ms ease, color 120ms ease, transform 160ms cubic-bezier(0.22,0.61,0.36,1)",
              }}
            >
              <ArrowUp className="h-4 w-4" strokeWidth={2.5} />
            </button>
          </div>
        </DropZone>
      </div>
    </div>
  );
}
