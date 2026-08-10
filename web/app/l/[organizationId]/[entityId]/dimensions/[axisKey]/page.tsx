"use client";

// One axis, and the values a posting may carry on it.
//
// This is the master-data screen the whole feature rests on: until "eng" exists
// here, a line tagged `cost_center: eng` is REFUSED. That is the trade Ledger
// makes on purpose — registering a value costs one row, and it buys a report
// where every figure is under a name somebody chose rather than under whatever
// was typed that day.
//
// So adding values is made cheap. The form sits above the table, stays open
// after each add, and puts the caret back on the code — a chart of eight cost
// centres is eight lines of typing rather than eight dialogs.

import { use, useState } from "react";
import Link from "next/link";
import { Plus } from "@phosphor-icons/react";
import {
  LedgerError,
  useCan,
  useOrganization,
  useEntityId,
  useLedger,
  useLedgerWrite,
  qs,
} from "@/lib/ledger/client";
import { api, href } from "@/lib/ledger/paths";
import type { ApiErrorBody, DimensionValue, DimensionValueList } from "@/lib/ledger/types";
import { count } from "@/lib/ledger/format";
import { Button, Chip, Empty, Page, TextInput } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Modal } from "@/components/shell/Modal";
import { ApiError } from "@/components/ledger/ApiError";
import { Loaded } from "@/components/ledger/Loaded";
import { Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { FilterBar } from "@/components/ledger/FilterBar";
import { BackLink, Fact, Facts } from "@/components/ledger/DocumentDetail";
import { FormRow } from "@/components/ledger/Dimensions";

export default function DimensionAxisPage({ params }: { params: Promise<{ axisKey: string }> }) {
  const { axisKey } = use(params);
  const entityId = useEntityId();
  const organization = useOrganization();
  const can = useCan();

  const [valueScope, setValueScope] = useState<"active" | "all">("active");
  const [adding, setAdding] = useState(false);
  const [editingAxis, setEditingAxis] = useState(false);
  const [editingValue, setEditingValue] = useState<DimensionValue | null>(null);

  const path = entityId
    ? api(
        entityId,
        `/dimensions/${encodeURIComponent(axisKey)}/values${qs({
          include_inactive: valueScope === "all" ? "true" : undefined,
        })}`,
      )
    : null;
  const result = useLedger<DimensionValueList>(path);
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;
  const mayWrite = can("books.write");
  const axis = result.data?.axis;

  return (
    <Page
      title={axis?.name ?? axisKey}
      icon={SECTION_ICONS.dimensions}
      description={
        result.data
          ? `${count(result.data.data.length, "value")} · ${axis?.key ?? axisKey}`
          : undefined
      }
      actions={
        <>
          <FilterBar
            label="Which values"
            value={valueScope}
            onChange={(v) => setValueScope((v as "active" | "all") ?? "active")}
            options={[
              { value: "active", label: "Active" },
              { value: "all", label: "All" },
            ]}
          />
          {mayWrite && axis && <Button onClick={() => setEditingAxis(true)}>Edit dimension</Button>}
        </>
      }
    >
      {scope && <BackLink href={href(scope, "/dimensions")}>All dimensions</BackLink>}

      <Loaded result={result} skeleton={<TableSkeleton cols={4} />}>
        {(data) => (
          <div className="flex flex-col gap-6">
            <Facts>
              <Fact label="Key">
                <code className="text-[12px]">{data.axis.key}</code>
              </Fact>
              <Fact label="Status">{data.axis.is_active ? "Active" : "Archived"}</Fact>
              <Fact label="Unlisted values">
                {data.axis.allow_ad_hoc_values
                  ? "Accepted — a posting may invent one"
                  : "Refused — a posting must use a value below"}
              </Fact>
              {scope && (
                <Fact label="Report">
                  <Link
                    href={href(scope, `/reports/dimension-pnl?axis=${encodeURIComponent(data.axis.key)}`)}
                    className="link underline underline-offset-2"
                  >
                    P&amp;L by {data.axis.name.toLowerCase()}
                  </Link>
                </Fact>
              )}
              {data.axis.description && <Fact label="About">{data.axis.description}</Fact>}
            </Facts>

            <section>
              <div className="flex items-center gap-2 mb-2">
                <h2 className="eyebrow m-0">Values</h2>
                <span className="flex-1" />
                {mayWrite && !adding && (
                  <Button onClick={() => setAdding(true)}>
                    <Plus weight="bold" className="w-3.5 h-3.5" />
                    Add value
                  </Button>
                )}
              </div>

              {adding && entityId && (
                <div className="mb-3">
                  <NewValue
                    entityId={entityId}
                    axisKey={data.axis.key}
                    onClose={() => setAdding(false)}
                    onCreated={() => result.reload()}
                  />
                </div>
              )}

              {data.data.length === 0 ? (
                <Empty
                  title="No values yet"
                  hint={
                    data.axis.allow_ad_hoc_values
                      ? "This axis accepts unlisted values, so postings can be tagged without registering anything here. Adding the ones you know still gives them names and owners in reports."
                      : "Until a value exists here, a posting tagged with it is refused. Add the cost centres, projects or departments you book against."
                  }
                  action={
                    mayWrite && !adding ? (
                      <Button variant="primary" onClick={() => setAdding(true)}>
                        <Plus weight="bold" className="w-3.5 h-3.5" />
                        Add value
                      </Button>
                    ) : undefined
                  }
                />
              ) : (
                <Table
                  cols={[120, undefined, 170, 110, mayWrite ? 130 : 110]}
                  head={
                    <>
                      <Th>Code</Th>
                      <Th>Name</Th>
                      <Th>Owner</Th>
                      <Th>Rolls up to</Th>
                      <Th />
                    </>
                  }
                >
                  {data.data.map((value, i) => (
                    <Tr key={value.id} index={i}>
                      <Td mono>
                        <span style={{ opacity: value.is_active ? 1 : 0.55 }}>{value.code}</span>
                      </Td>
                      <Td>
                        <span style={{ opacity: value.is_active ? 1 : 0.55 }}>{value.name}</span>
                        {value.description && (
                          <span className="block subtle text-[12px] line-clamp-1">
                            {value.description}
                          </span>
                        )}
                      </Td>
                      {/* Who answers for it. The column exists because an
                          unallocated balance is only actionable if there is
                          somebody to ask about it. */}
                      <Td muted>{value.owner ?? "—"}</Td>
                      <Td mono muted>
                        {value.parent_code ?? "—"}
                      </Td>
                      <Td>
                        <span className="flex flex-wrap items-center justify-end gap-1.5">
                          {!value.is_active && <Chip>Archived</Chip>}
                          {mayWrite && (
                            <Button onClick={() => setEditingValue(value)} label={`Edit ${value.code}`}>
                              Edit
                            </Button>
                          )}
                        </span>
                      </Td>
                    </Tr>
                  ))}
                </Table>
              )}
            </section>
          </div>
        )}
      </Loaded>

      {editingAxis && entityId && axis && (
        <EditAxis
          entityId={entityId}
          axis={axis}
          onClose={() => setEditingAxis(false)}
          onSaved={() => {
            setEditingAxis(false);
            result.reload();
          }}
        />
      )}

      {editingValue && entityId && axis && (
        <EditValue
          entityId={entityId}
          axisKey={axis.key}
          value={editingValue}
          siblings={(result.data?.data ?? []).filter((v) => v.code !== editingValue.code)}
          onClose={() => setEditingValue(null)}
          onSaved={() => {
            setEditingValue(null);
            result.reload();
          }}
        />
      )}
    </Page>
  );
}

/** The write, its two failure states, and nothing else. Every dialog below runs
 *  the same three lines, and writing them once is what keeps a failed PATCH
 *  rendering Ledger's own hint rather than one dialog's idea of an error. */
function useSave(): [
  ApiErrorBody | null,
  boolean,
  (run: () => Promise<unknown>, done: () => void) => Promise<void>,
] {
  const [failure, setFailure] = useState<ApiErrorBody | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (run: () => Promise<unknown>, done: () => void) => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await run();
      done();
    } catch (thrown) {
      setFailure(
        thrown instanceof LedgerError ? thrown.body : { code: "unexpected", message: String(thrown) },
      );
    } finally {
      setBusy(false);
    }
  };
  return [failure, busy, save];
}

const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/;

/**
 * Adding a value — a panel rather than a dialog.
 *
 * Because it is almost never done once. A dialog that closes on save turns
 * setting up a chart of cost centres into eight rounds of open-type-confirm;
 * this stays put, clears itself, and the table under it grows a row each time.
 */
function NewValue({
  entityId,
  axisKey,
  onClose,
  onCreated,
}: {
  entityId: string;
  axisKey: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const write = useLedgerWrite();
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [owner, setOwner] = useState("");
  const [failure, busy, save] = useSave();
  const [nonce, setNonce] = useState(0);

  const ready = CODE_RE.test(code.trim());

  const submit = () =>
    save(
      () =>
        write(api(entityId, `/dimensions/${encodeURIComponent(axisKey)}/values`), "POST", {
          code: code.trim(),
          ...(name.trim() ? { name: name.trim() } : {}),
          ...(owner.trim() ? { owner: owner.trim() } : {}),
        }),
      () => {
        setCode("");
        setName("");
        setOwner("");
        // Remounts the three inputs so the caret lands back on the code — the
        // next thing anybody adding a list of cost centres wants to type.
        setNonce((n) => n + 1);
        onCreated();
      },
    );

  return (
    <div className="surface px-4 py-3.5 flex flex-col gap-3">
      {failure && <ApiError error={failure} />}

      <div className="grid gap-3 grid-cols-1 sm:grid-cols-[140px_minmax(0,1fr)_180px]">
        <FormRow label="Code">
          <TextInput
            key={`code-${nonce}`}
            value={code}
            onChange={setCode}
            autoFocus
            maxLength={60}
            placeholder="eng"
            onEnter={() => void submit()}
          />
        </FormRow>
        <FormRow label="Name">
          <TextInput
            key={`name-${nonce}`}
            value={name}
            onChange={setName}
            maxLength={200}
            placeholder="Engineering"
            onEnter={() => void submit()}
          />
        </FormRow>
        <FormRow label="Owner">
          <TextInput
            key={`owner-${nonce}`}
            value={owner}
            onChange={setOwner}
            maxLength={200}
            placeholder="Who answers for it"
            onEnter={() => void submit()}
          />
        </FormRow>
      </div>

      <div className="flex items-center gap-2">
        <span className="subtle text-[12px]">
          The code goes on postings and into report filters, so it has to survive a URL — letters,
          digits, dot, dash and underscore. The name is free text.
        </span>
        <span className="flex-1" />
        <Button onClick={onClose} disabled={busy}>
          Done
        </Button>
        <Button variant="primary" onClick={() => void submit()} disabled={!ready || busy}>
          {busy ? "Adding…" : "Add"}
        </Button>
      </div>
    </div>
  );
}

/** Renaming an axis, or taking it out of use. The key is absent because Ledger
 *  refuses to change it — every line already tagged refers to it. */
function EditAxis({
  entityId,
  axis,
  onClose,
  onSaved,
}: {
  entityId: string;
  axis: { key: string; name: string; description?: string; allow_ad_hoc_values: boolean; is_active: boolean };
  onClose: () => void;
  onSaved: () => void;
}) {
  const write = useLedgerWrite();
  const [name, setName] = useState(axis.name);
  const [description, setDescription] = useState(axis.description ?? "");
  const [openValues, setOpenValues] = useState(axis.allow_ad_hoc_values);
  const [active, setActive] = useState(axis.is_active);
  const [failure, busy, save] = useSave();

  const submit = () =>
    save(
      () =>
        write(api(entityId, `/dimensions/${encodeURIComponent(axis.key)}`), "PATCH", {
          name: name.trim(),
          // Empty clears it: Ledger reads "" as absent on an optional string,
          // which is how a description is removed rather than blanked.
          description: description.trim(),
          allow_ad_hoc_values: openValues,
          is_active: active,
        }),
      onSaved,
    );

  return (
    <Modal
      title={`Edit ${axis.name}`}
      onClose={onClose}
      width={480}
      footer={
        <>
          <span className="flex-1" />
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy || !name.trim()}>
            {busy ? "Saving…" : "Save"}
          </Button>
        </>
      }
    >
      {failure && <ApiError error={failure} />}

      <FormRow label="Name">
        <TextInput value={name} onChange={setName} autoFocus maxLength={200} onEnter={() => void submit()} />
      </FormRow>

      <FormRow label="Key" hint="Immutable — postings and report filters refer to it.">
        <span className="block font-mono text-[12px] text-[var(--steel)]">{axis.key}</span>
      </FormRow>

      <FormRow label="Description">
        <TextInput value={description} onChange={setDescription} maxLength={2000} />
      </FormRow>

      <div role="group" aria-label="Options" className="flex flex-col gap-2.5">
        <label className="flex items-start gap-2.5 cursor-pointer">
          <input
            type="checkbox"
            className="mt-[3px]"
            checked={openValues}
            onChange={(e) => setOpenValues(e.target.checked)}
          />
          <span className="text-[13px]">
            Let postings invent values
            <span className="block subtle text-[12px]">
              With this off, a value that is not registered is refused when the line is booked.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2.5 cursor-pointer">
          <input
            type="checkbox"
            className="mt-[3px]"
            checked={!active}
            onChange={(e) => setActive(!e.target.checked)}
          />
          <span className="text-[13px]">
            Archive this dimension
            <span className="block subtle text-[12px]">
              New postings can no longer be tagged with it. Everything already tagged keeps its
              tags, and the reports still read them — nothing is rewritten.
            </span>
          </span>
        </label>
      </div>
    </Modal>
  );
}

/** Editing one value. `code` is fixed for the same reason a key is: lines
 *  already carrying it would silently change meaning. */
function EditValue({
  entityId,
  axisKey,
  value,
  siblings,
  onClose,
  onSaved,
}: {
  entityId: string;
  axisKey: string;
  value: DimensionValue;
  siblings: DimensionValue[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const write = useLedgerWrite();
  const [name, setName] = useState(value.name);
  const [owner, setOwner] = useState(value.owner ?? "");
  const [description, setDescription] = useState(value.description ?? "");
  const [parent, setParent] = useState(value.parent_code ?? "");
  const [active, setActive] = useState(value.is_active);
  const [failure, busy, save] = useSave();

  const submit = () =>
    save(
      () =>
        write(
          api(
            entityId,
            `/dimensions/${encodeURIComponent(axisKey)}/values/${encodeURIComponent(value.code)}`,
          ),
          "PATCH",
          {
            name: name.trim(),
            owner: owner.trim(),
            description: description.trim(),
            parent_code: parent,
            is_active: active,
          },
        ),
      onSaved,
    );

  return (
    <Modal
      title={`Edit ${value.code}`}
      onClose={onClose}
      width={480}
      footer={
        <>
          <span className="flex-1" />
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy || !name.trim()}>
            {busy ? "Saving…" : "Save"}
          </Button>
        </>
      }
    >
      {failure && <ApiError error={failure} />}

      <FormRow label="Code" hint="Immutable — postings already tagged refer to it.">
        <span className="block font-mono text-[12px] text-[var(--steel)]">{value.code}</span>
      </FormRow>

      <FormRow label="Name">
        <TextInput value={name} onChange={setName} autoFocus maxLength={200} onEnter={() => void submit()} />
      </FormRow>

      <FormRow label="Owner" hint="Who to ask about a balance sitting here.">
        <TextInput value={owner} onChange={setOwner} maxLength={200} onEnter={() => void submit()} />
      </FormRow>

      <FormRow label="Rolls up to" hint="Optional — group this value under another on the same axis.">
        <select value={parent} onChange={(e) => setParent(e.target.value)} className="w-full">
          <option value="">Nothing</option>
          {siblings.map((s) => (
            <option key={s.code} value={s.code}>
              {s.name === s.code ? s.code : `${s.name} (${s.code})`}
            </option>
          ))}
        </select>
      </FormRow>

      <FormRow label="Description">
        <TextInput value={description} onChange={setDescription} maxLength={2000} />
      </FormRow>

      <label className="flex items-start gap-2.5 cursor-pointer">
        <input
          type="checkbox"
          className="mt-[3px]"
          checked={!active}
          onChange={(e) => setActive(!e.target.checked)}
        />
        <span className="text-[13px]">
          Archive this value
          <span className="block subtle text-[12px]">
            It stops being offered on new postings. History keeps it, and so do the reports.
          </span>
        </span>
      </label>
    </Modal>
  );
}
