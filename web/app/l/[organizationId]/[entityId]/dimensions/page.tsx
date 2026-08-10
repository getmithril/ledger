"use client";

// The axes these books are steered by — cost centres, projects, departments.
//
// The list is short by design (most entities keep one or two), so the column
// that earns its place is COVERAGE: of everything the P&L moved in the window,
// how much carries this axis. An axis nobody tags is worse than no axis at all,
// because a report built on it looks complete and is not, and this is the only
// screen where that shows up before somebody presents the numbers.
//
// Registering values up front is the point of the whole feature. A ledger that
// accepts free-text tags produces "engineering", "Engineering" and "enginering"
// as three cost centres, splits the figures between them, and gives nobody a
// way to notice. So creating an axis here is deliberately a form with a key in
// it rather than a box you type into on a posting.

import { useState } from "react";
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
import type { ApiErrorBody, DimensionList } from "@/lib/ledger/types";
import { count } from "@/lib/ledger/format";
import { Button, Chip, Empty, Page, TextInput } from "@/components/shell/Page";
import { SECTION_ICONS } from "@/components/shell/sections";
import { Modal } from "@/components/shell/Modal";
import { ApiError } from "@/components/ledger/ApiError";
import { Loaded } from "@/components/ledger/Loaded";
import { RowLink, Table, TableSkeleton, Td, Th, Tr } from "@/components/ledger/Table";
import { FilterBar, PERIODS } from "@/components/ledger/FilterBar";
import { Coverage, FormRow } from "@/components/ledger/Dimensions";

export default function DimensionsPage() {
  const entityId = useEntityId();
  const organization = useOrganization();
  const can = useCan();
  // `undefined` keeps Ledger's own choice of window, which is better than any
  // preset: it measures the latest year with postings rather than the year the
  // clock is in, so a firm writing up 2025 in 2026 is not told nothing is
  // tagged. Only override it when somebody asks a narrower question.
  const [period, setPeriod] = useState<string | undefined>(undefined);
  const [creating, setCreating] = useState(false);

  const result = useLedger<DimensionList>(
    entityId ? api(entityId, `/dimensions${qs({ period })}`) : null,
  );
  const scope = organization && entityId ? { organizationId: organization.id, entityId } : null;
  const mayWrite = can("books.write");

  return (
    <Page
      title="Cost centres & projects"
      icon={SECTION_ICONS.dimensions}
      description={
        result.data
          ? `${count(result.data.data.length, "dimension")} · coverage over ${result.data.coverage_period.label}`
          : "Cost centres, projects, departments — the axes a report can be sliced by."
      }
      width="full"
      actions={
        <>
          <FilterBar
            label="Coverage window"
            value={period}
            onChange={setPeriod}
            options={[{ value: undefined, label: "Auto" }, ...PERIODS]}
          />
          {mayWrite && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Plus weight="bold" className="w-3.5 h-3.5" />
              New dimension
            </Button>
          )}
        </>
      }
    >
      {creating && entityId && (
        <NewAxis
          entityId={entityId}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            result.reload();
          }}
        />
      )}

      <Loaded result={result} skeleton={<TableSkeleton cols={4} rows={3} />}>
        {(data) =>
          data.data.length === 0 ? (
            <Empty
              title="No cost centres yet"
              hint="A dimension is an axis a posting can be tagged with — cost centre, project, department — so a P&L can be split by it. Define the axis and its values here; the lines are tagged as they are booked."
              action={
                mayWrite ? (
                  <Button variant="primary" onClick={() => setCreating(true)}>
                    <Plus weight="bold" className="w-3.5 h-3.5" />
                    New dimension
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <Table
              cols={[undefined, 160, 90, 200, 190]}
              head={
                <>
                  <Th>Name</Th>
                  <Th>Key</Th>
                  <Th num>Values</Th>
                  <Th>Coverage</Th>
                  <Th />
                </>
              }
              footer={
                <span className="subtle text-[12px]">
                  Coverage is the share of income and expense movement over{" "}
                  {data.coverage_period.label} that carries the axis
                  {data.coverage_period.defaulted && " — the latest year with postings"}.
                </span>
              }
            >
              {data.data.map((axis, i) => {
                const to = scope ? href(scope, `/dimensions/${axis.key}`) : undefined;
                return (
                  <Tr key={axis.id} index={i} href={to}>
                    <Td>
                      {to ? <RowLink href={to}>{axis.name}</RowLink> : axis.name}
                      {axis.description && (
                        <span className="block subtle text-[12px] line-clamp-1">
                          {axis.description}
                        </span>
                      )}
                    </Td>
                    <Td mono muted>
                      {axis.key}
                    </Td>
                    <Td num>{axis.value_count ?? axis.values?.length ?? 0}</Td>
                    <Td>
                      <Coverage
                        percent={axis.coverage?.percent_of_movement}
                        taggedLines={axis.coverage?.tagged_lines}
                        totalLines={axis.coverage?.total_pnl_lines}
                      />
                    </Td>
                    <Td>
                      <span className="flex justify-end gap-1.5">
                        {axis.allow_ad_hoc_values && <Chip tone="warn">Ad-hoc</Chip>}
                        {!axis.is_active && <Chip>Archived</Chip>}
                      </span>
                    </Td>
                  </Tr>
                );
              })}
            </Table>
          )
        }
      </Loaded>
    </Page>
  );
}

/** `Cost centre` → `cost_centre`. What a person types is a label; what a
 *  journal line carries is a key, and deriving one from the other means nobody
 *  has to think about the difference unless they want to. */
function toKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 41);
}

const KEY_RE = /^[a-z][a-z0-9_]{0,40}$/;

/**
 * Defining an axis.
 *
 * The key is shown rather than hidden, because it is the part that is
 * PERMANENT — Ledger refuses to change it afterwards, since every line already
 * tagged and every `?dimension=` filter refers to it — while the name above it
 * can be edited at will. Deriving it from the name and letting somebody correct
 * it is the honest middle: no ceremony for the common case, no surprise for the
 * person who cares.
 *
 * Values are added on the axis's own page rather than here. It is one more
 * click for the person defining five cost centres in one sitting, and it keeps
 * this dialog to the two decisions that cannot be undone.
 */
function NewAxis({
  entityId,
  onClose,
  onCreated,
}: {
  entityId: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const write = useLedgerWrite();
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [keyEdited, setKeyEdited] = useState(false);
  const [description, setDescription] = useState("");
  const [openValues, setOpenValues] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ApiErrorBody | null>(null);

  const effectiveKey = keyEdited ? key : toKey(name);
  const ready = name.trim() !== "" && KEY_RE.test(effectiveKey);

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await write(api(entityId, "/dimensions"), "POST", {
        key: effectiveKey,
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        allow_ad_hoc_values: openValues,
      });
      onCreated();
    } catch (thrown) {
      setFailure(
        thrown instanceof LedgerError ? thrown.body : { code: "unexpected", message: String(thrown) },
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="New dimension"
      onClose={onClose}
      width={480}
      footer={
        <>
          <span className="flex-1" />
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={!ready || busy}>
            {busy ? "Creating…" : "Create"}
          </Button>
        </>
      }
    >
      {failure && <ApiError error={failure} />}

      <FormRow label="Name">
        <TextInput
          value={name}
          onChange={setName}
          autoFocus
          maxLength={200}
          placeholder="Cost centre"
          onEnter={() => void submit()}
        />
      </FormRow>

      <FormRow
        label="Key"
        hint="What a posting carries and what report filters name. It cannot be changed later."
      >
        <TextInput
          value={effectiveKey}
          onChange={(v) => {
            setKeyEdited(true);
            setKey(v);
          }}
          maxLength={41}
          placeholder="cost_center"
        />
        {effectiveKey !== "" && !KEY_RE.test(effectiveKey) && (
          <span className="block subtle text-[12px] mt-1 text-[var(--amber)]">
            Lower-case letters, digits and underscores, starting with a letter.
          </span>
        )}
      </FormRow>

      <FormRow label="Description" hint="Optional — what belongs on this axis.">
        <TextInput
          value={description}
          onChange={setDescription}
          maxLength={2000}
          placeholder="Which team the spend belongs to"
        />
      </FormRow>

      <div role="group" aria-label="Values">
        <span className="eyebrow">Values</span>
        <label className="flex items-start gap-2.5 mt-1.5 cursor-pointer">
          <input
            type="checkbox"
            className="mt-[3px]"
            checked={openValues}
            onChange={(e) => setOpenValues(e.target.checked)}
          />
          <span className="text-[13px]">
            Let postings invent values
            <span className="block subtle text-[12px]">
              Off is the safe answer. With it off, a value that is not on the list is refused when
              the line is booked — which is what stops one typo becoming a second cost centre that
              splits the figures. Turn it on only where the values genuinely are open-ended.
            </span>
          </span>
        </label>
      </div>
    </Modal>
  );
}
