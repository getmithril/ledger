"use client";

// Putting a file into the books, from a browser.
//
// Ledger holds evidence at `POST /v1/entities/{id}/documents/upload`, and that
// route takes either raw bytes or `content_base64` inside a JSON body. This app
// can only send the second: every request it makes goes through one JSON hop —
// a Convex action with accounts, a Next route handler in solo — and neither
// carries a binary body. So the file is read here and encoded, which is the
// reason for the size cap below.
//
// WHAT A "FOLDER" IS ONCE IT IS IN THERE. A document row has a `name` and no
// tree, so a dropped folder is flattened and each file keeps its RELATIVE PATH
// as its name — `2024/Q1/statement-03.pdf`. That is the only lossless option:
// invent a folder concept and it exists in this app and nowhere else in the
// API; keep the bare filename and three `statement.pdf`s from three quarters
// become indistinguishable the moment they land.
//
// Nothing here talks to Ledger. It collects files and hands back bytes; the
// screen decides what they are evidence OF.

import {
  useCallback,
  useRef,
  useState,
  type CSSProperties,
  type MouseEventHandler,
  type ReactNode,
} from "react";
import { FolderSimple, Paperclip, X } from "@phosphor-icons/react";

/**
 * Eight megabytes, where Ledger's own limit is twenty-five.
 *
 * The difference is the JSON hop: base64 inflates a file by a third, and the
 * inflated string has to fit through a Convex action's argument limit on the
 * way. Eight is comfortably inside that and well past what a scanned invoice,
 * a receipt or a bank statement ever is. Anything bigger is refused HERE, with
 * the file named, rather than after a minute of encoding and a 400.
 *
 * Decimal megabytes, matching `fileSize` below, so the cap in the message and
 * the size beside the file are in the same unit — "9.4 MB is over 8.4 MB"
 * reads like a rounding bug even when it isn't.
 */
export const MAX_FILE_BYTES = 8_000_000;

/** How many files one drop may add. A mis-aimed drop of a home directory is a
 *  real thing to do, and the honest answer is a stated ceiling rather than a
 *  browser tab that stops responding. */
const MAX_FILES = 200;

/** How deep a dropped folder is walked. */
const MAX_DEPTH = 8;

/** One file waiting to be sent. `path` is what it will be called in the books —
 *  the bare name for a picked file, the relative path for one that arrived
 *  inside a folder. */
export type Picked = {
  id: string;
  file: File;
  path: string;
  /** Over `MAX_FILE_BYTES`. Kept in the tray rather than dropped silently, so
   *  the person can see WHICH file is the problem and remove it themselves. */
  oversize: boolean;
};

let seq = 0;

function pick(file: File, path: string): Picked {
  return {
    id: `f${++seq}`,
    file,
    path: path || file.name,
    oversize: file.size > MAX_FILE_BYTES,
  };
}

// ----------------------------------------------------------------- the trays

/** One destination's pile of files. Handed to whatever draws it. */
export type FileTray = {
  items: Picked[];
  /** What will actually be sent — the oversize ones are shown and skipped. */
  sendable: Picked[];
  notice: string | null;
  addFiles: (list: FileList | null) => void;
  addDrop: (transfer: DataTransfer) => void;
  remove: (id: string) => void;
};

/**
 * Several piles of files at once, one per destination.
 *
 * KEYED, and held by the screen rather than by each card, because a screen with
 * one request per card has one tray per card and ONE Send — the statement
 * attached to question three has to still be attached to question three when
 * the button is pressed. A `useState` inside each card would be unreachable
 * from there, and lifting it afterwards is the change nobody makes.
 *
 * The pile is mirrored in a ref as well as in state so two drops in the same
 * tick both land: each one reads what the previous one committed instead of the
 * render's stale snapshot.
 */
export function useFileTrays() {
  const [byKey, setByKey] = useState<Record<string, Picked[]>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const held = useRef<Record<string, Picked[]>>({});

  const commit = useCallback((next: Record<string, Picked[]>) => {
    held.current = next;
    setByKey(next);
  }, []);

  const push = useCallback(
    (key: string, picked: Picked[]) => {
      if (picked.length === 0) return;
      const current = held.current[key] ?? [];
      const room = Math.max(0, MAX_FILES - current.length);
      setNotice(picked.length > room ? `Only the first ${MAX_FILES} files were added.` : null);
      commit({ ...held.current, [key]: [...current, ...picked.slice(0, room)] });
    },
    [commit],
  );

  const tray = useCallback(
    (key: string): FileTray => {
      const items = byKey[key] ?? [];
      return {
        items,
        sendable: items.filter((item) => !item.oversize),
        notice,
        // From an `<input type="file">`, picked as files or as a folder. A
        // folder input fills `webkitRelativePath`; a plain one leaves it empty.
        addFiles: (list) => {
          if (!list) return;
          push(key, Array.from(list).map((file) => pick(file, fileRelativePath(file))));
        },
        // From a drop — which is the only one of the two that can carry folders.
        addDrop: (transfer) => {
          void readDrop(transfer).then((picked) => push(key, picked));
        },
        remove: (id) => {
          commit({ ...held.current, [key]: (held.current[key] ?? []).filter((i) => i.id !== id) });
        },
      };
    },
    [byKey, notice, push, commit],
  );

  const clear = useCallback(() => {
    setNotice(null);
    commit({});
  }, [commit]);

  return { tray, clear };
}

/** `webkitRelativePath` is the only place a folder input records the tree, and
 *  it is empty for a file picked on its own. */
function fileRelativePath(file: File): string {
  const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
  return relative && relative !== file.name ? relative : file.name;
}

// ------------------------------------------------------------------- the drop
//
// `dataTransfer.files` flattens a dropped folder to nothing — it holds the
// folder as a zero-byte entry and none of its contents. The tree is reachable
// only through `webkitGetAsEntry()`, which every current browser implements
// under that prefixed name. The list itself is NEUTERED the moment the event
// handler returns, so the entries are taken synchronously and only then walked.

async function readDrop(transfer: DataTransfer): Promise<Picked[]> {
  const entries = Array.from(transfer.items)
    .map((item) => (item.kind === "file" ? item.webkitGetAsEntry?.() ?? null : null))
    .filter((entry): entry is FileSystemEntry => entry !== null);

  if (entries.length === 0) {
    return Array.from(transfer.files).map((file) => pick(file, file.name));
  }

  const out: Picked[] = [];
  for (const entry of entries) {
    if (out.length >= MAX_FILES) break;
    await walk(entry, "", 0, out);
  }
  return out;
}

async function walk(
  entry: FileSystemEntry,
  prefix: string,
  depth: number,
  out: Picked[],
): Promise<void> {
  if (out.length >= MAX_FILES) return;

  if (entry.isFile) {
    const file = await new Promise<File | null>((resolve) =>
      (entry as FileSystemFileEntry).file(resolve, () => resolve(null)),
    );
    // A file that will not open — a broken alias, a permission the browser
    // does not have — is skipped rather than failing the whole drop.
    if (file) out.push(pick(file, `${prefix}${entry.name}`));
    return;
  }

  if (depth >= MAX_DEPTH) return;
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  // `readEntries` answers at most a hundred at a time and signals the end with
  // an empty batch — one call reads a hundred-file folder as a hundred-file
  // folder and a two-hundred-file one as half of itself.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve) =>
      reader.readEntries(resolve, () => resolve([])),
    );
    if (batch.length === 0) return;
    for (const child of batch) {
      if (out.length >= MAX_FILES) return;
      await walk(child, `${prefix}${entry.name}/`, depth + 1, out);
    }
  }
}

// ----------------------------------------------------------------- the bytes

/**
 * A file as base64, without its data-URL prefix.
 *
 * Through `FileReader` rather than `btoa` over an `ArrayBuffer`: the second
 * needs the whole file spread into a `String.fromCharCode` call, which blows
 * the argument limit somewhere around a megabyte and does it as a stack
 * overflow rather than as an error anybody can read.
 */
export function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Couldn't read ${file.name}.`));
    reader.onload = () => {
      const result = String(reader.result);
      const comma = result.indexOf(",");
      resolve(comma === -1 ? result : result.slice(comma + 1));
    };
    reader.readAsDataURL(file);
  });
}

/** A file that is now in the books: the id it was given, beside the name it
 *  went in under. PAIRED rather than two lists, because a caller that wants to
 *  write "@statement.pdf (doc_9f3…)" cannot zip an id list against the tray —
 *  one file failing shifts every name after it onto the wrong document. */
export type Attached = { id: string; name: string };

/**
 * Send a tray to Ledger, and give back what landed.
 *
 * One request per file, because the route takes one document — so a file that
 * fails costs that file rather than the batch. Oversize ones were never in
 * `sendable`; they stay on screen, named, and are not sent.
 *
 * Lives here rather than in the screens because all three senders do exactly
 * this, and the `name`/`mime_type`/base64 triple is the part that has to match
 * what `POST /documents/upload` expects.
 */
export async function uploadTray(
  write: (path: string, method: string, body?: unknown) => Promise<unknown>,
  entityId: string,
  tray: FileTray,
  notes: string,
): Promise<Attached[]> {
  const attached: Attached[] = [];
  for (const item of tray.sendable) {
    const created = (await write(`/v1/entities/${entityId}/documents/upload`, "POST", {
      name: item.path,
      mime_type: item.file.type || "application/octet-stream",
      content_base64: await toBase64(item.file),
      notes,
    })) as { id?: string } | null;
    if (created?.id) attached.push({ id: created.id, name: item.path });
  }
  return attached;
}

/** Bytes, as a person reads them. Binary units would be more accurate and less
 *  useful — nobody checks a receipt's size in KiB. */
export function fileSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

// ------------------------------------------------------------------ controls

/**
 * Attach, in the two shapes a browser offers.
 *
 * TWO buttons and not one, because the file picker cannot do both: an
 * `<input>` with `webkitdirectory` picks folders and refuses files, and one
 * without it does the opposite. Somebody with a quarter's paperwork in a folder
 * and a browser that only offers "choose files" has to open the folder and
 * select its contents, which is the moment the subfolders are lost.
 *
 * The attribute is set through the DOM rather than written in JSX: it is not a
 * React prop, it is spelled differently in the two engines that support it, and
 * a mis-cased attribute in JSX is dropped silently — leaving a folder button
 * that opens a file picker.
 */
export function AttachButtons({
  onFiles,
  disabled,
}: {
  onFiles: (files: FileList | null) => void;
  disabled?: boolean;
}) {
  const filesRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);

  const take = (input: HTMLInputElement | null) => {
    if (!input) return;
    onFiles(input.files);
    // Cleared so picking the SAME file twice in a row still fires `change`.
    input.value = "";
  };

  return (
    <>
      <input
        ref={filesRef}
        type="file"
        multiple
        className="hidden"
        onChange={() => take(filesRef.current)}
      />
      <input
        ref={(el) => {
          folderRef.current = el;
          if (!el) return;
          el.setAttribute("webkitdirectory", "");
          el.setAttribute("directory", "");
        }}
        type="file"
        multiple
        className="hidden"
        onChange={() => take(folderRef.current)}
      />
      <SmallButton
        onClick={() => filesRef.current?.click()}
        disabled={disabled}
        icon={<Paperclip weight="duotone" className="w-3.5 h-3.5" />}
      >
        Files
      </SmallButton>
      <SmallButton
        onClick={() => folderRef.current?.click()}
        disabled={disabled}
        icon={<FolderSimple weight="duotone" className="w-3.5 h-3.5" />}
      >
        Folder
      </SmallButton>
    </>
  );
}

function SmallButton({
  children,
  icon,
  onClick,
  disabled,
}: {
  children: ReactNode;
  icon: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="btn-ghost inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-[12px] font-medium cursor-pointer transition-all disabled:opacity-50 disabled:cursor-default"
    >
      {icon}
      {children}
    </button>
  );
}

/**
 * Anything you can drop a file on.
 *
 * The counter is what makes nested drop targets work: `dragleave` fires when
 * the pointer crosses into a CHILD element, so a boolean would flicker off the
 * moment the cursor moved over the text inside the zone.
 */
export function DropZone({
  onDrop,
  onMouseDown,
  disabled,
  className,
  style,
  children,
}: {
  onDrop: (transfer: DataTransfer) => void;
  /** Passed through for a zone that is also the thing being clicked — the
   *  composer is one box that both takes drops and puts the caret in itself
   *  when its padding is clicked, and it cannot be two nested divs without the
   *  drop highlight landing on the wrong one. */
  onMouseDown?: MouseEventHandler<HTMLDivElement>;
  disabled?: boolean;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);

  if (disabled) {
    return (
      <div className={className} style={style} onMouseDown={onMouseDown}>
        {children}
      </div>
    );
  }

  return (
    <div
      className={className}
      onMouseDown={onMouseDown}
      style={
        over
          ? {
              ...style,
              borderColor: "var(--indigo)",
              background: "color-mix(in oklab, var(--indigo) 5%, var(--surface))",
            }
          : style
      }
      onDragEnter={(e) => {
        e.preventDefault();
        depth.current += 1;
        setOver(true);
      }}
      onDragOver={(e) => {
        // Without this the browser navigates to the dropped file, which loses
        // the page and everything typed into it.
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        depth.current = 0;
        setOver(false);
        onDrop(e.dataTransfer);
      }}
    >
      {children}
    </div>
  );
}

/** One attached file. Oversize ones say so where the size goes, because that is
 *  the number the reader is about to look for anyway. */
export function FileChip({ item, onRemove }: { item: Picked; onRemove?: () => void }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 h-[26px] pl-2.5 pr-1 rounded-full text-[12px] max-w-full"
      style={{
        background: item.oversize
          ? "color-mix(in oklab, var(--red) 10%, transparent)"
          : "rgba(var(--ink-rgb),0.05)",
        color: item.oversize ? "var(--red)" : "var(--ink)",
      }}
      title={item.path}
    >
      <span className="truncate max-w-[240px]">{item.path}</span>
      <span className="tnum shrink-0 text-[11px]" style={{ opacity: 0.7 }}>
        {item.oversize ? `too big · ${fileSize(item.file.size)}` : fileSize(item.file.size)}
      </span>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${item.path}`}
          className="inline-grid place-items-center w-[18px] h-[18px] shrink-0 rounded-full border-none bg-transparent cursor-pointer text-[var(--steel)] hover:text-[var(--ink)] transition-colors"
        >
          <X weight="bold" className="w-3 h-3" />
        </button>
      )}
    </span>
  );
}

/** The tray's chips plus whatever it needs to say about them. */
export function FileChips({ tray, disabled }: { tray: FileTray; disabled?: boolean }) {
  if (tray.items.length === 0) return null;
  const oversize = tray.items.filter((item) => item.oversize).length;
  return (
    <div className="flex flex-col gap-1.5 w-full">
      <div className="flex flex-wrap gap-1.5">
        {tray.items.map((item) => (
          <FileChip
            key={item.id}
            item={item}
            onRemove={disabled ? undefined : () => tray.remove(item.id)}
          />
        ))}
      </div>
      {(oversize > 0 || tray.notice) && (
        <p className="subtle m-0 text-[12px]" style={{ color: "var(--red)" }}>
          {oversize > 0 &&
            `${oversize} ${oversize === 1 ? "file is" : "files are"} over ${fileSize(MAX_FILE_BYTES)} and won't be sent. `}
          {tray.notice}
        </p>
      )}
    </div>
  );
}
