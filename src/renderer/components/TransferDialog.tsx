import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Patch } from '../../shared/korg/model';
import { COMBI_PARAMS, PROGRAM_PARAMS, type ParamDef } from '../../shared/korg/paramMap';
import { formatParamValue, readParam } from '../../shared/korg/paramValue';
import {
  defaultTargets,
  reviewTransfer,
  type TransferOffer,
  type TransferRow,
} from '../../shared/sysexdb/transfer';
import {
  linkedTargets,
  type ProgramLink,
  type TransferMode,
  type TransferDecision,
} from '../../shared/sysexdb/programLinks';
import { BANK_HALF_SIZE, bankSlot as slot } from '../types';
import './transfer.css';

interface Props {
  offer: TransferOffer;
  programs: Patch[];
  combis: Patch[];
  onCancel: () => void;
  onConfirm: (decision: TransferDecision) => void;
  busy: boolean;
}

function parseSlot(value: string) {
  if (!/^[AB][0-9]{2}$/.test(value)) return -1;
  return Number(value.slice(1)) + (value[0] === 'B' ? BANK_HALF_SIZE : 0);
}

const hex = (byte: number) => '0x' + byte.toString(16).toUpperCase().padStart(2, '0');
const labels = { replace: 'Replace', add: 'Add', same: 'Identical' };

function parameterValue(raw: Uint8Array, def: ParamDef) {
  return formatParamValue(readParam(raw, def), def) || '(unnamed)';
}

/** Project only the changed bits onto the map. Raw values remain visible even for unknown fields. */
function ByteDetails({ row }: { row: TransferRow }) {
  const defs = row.source.kind === 'program' ? PROGRAM_PARAMS : COMBI_PARAMS;
  const current = row.before?.raw;
  const next = Uint8Array.from(row.source.raw);
  const bytes = current
    ? row.changes
    : row.source.raw.map((after, offset) => ({ offset, before: undefined, after }));
  const name = defs.find((def) => def.type === 'name')!;
  const changedName = bytes.filter(({ offset }) => offset < name.size);
  return (
    <table className="transfer-diff">
      <thead>
        <tr>
          <th>Offset</th>
          <th>Current</th>
          <th>Incoming</th>
          <th>Parameter · decoded values</th>
        </tr>
      </thead>
      <tbody>
        {changedName.length > 0 && (
          <tr>
            <td>0-{name.size - 1}</td>
            <td>{current ? parameterValue(current, name) : '-'}</td>
            <td>{parameterValue(next, name)}</td>
            <td>
              <details>
                <summary>
                  {name.label} · {changedName.length} {changedName.length === 1 ? 'byte' : 'bytes'}
                </summary>
                {changedName.map(({ offset, before, after }) => (
                  <div key={offset}>
                    <code>
                      {offset} · {before === undefined ? '-' : hex(before)} → {hex(after)}
                    </code>
                  </div>
                ))}
              </details>
            </td>
          </tr>
        )}
        {bytes
          .filter(({ offset }) => offset >= name.size)
          .map(({ offset, before, after }) => {
            const bits = before === undefined ? 0xff : before ^ after;
            let covered = 0;
            const fields = defs.filter((def) => {
              if (offset < def.offset || offset >= def.offset + def.size) return false;
              const mask = def.mask ?? 0xff;
              covered |= mask;
              return (mask & bits) !== 0;
            });
            return (
              <tr key={offset}>
                <td>{offset}</td>
                <td>{before === undefined ? '-' : hex(before)}</td>
                <td>{hex(after)}</td>
                <td>
                  {fields.map((def) => (
                    <div key={def.id}>
                      {def.label}
                      {def.confidence === 'todo' ? (
                        <small> · unverified</small>
                      ) : (
                        <>
                          {def.confidence === 'x3-crossref' && <small> · X3 reference</small>}
                          <strong>
                            {current && parameterValue(current, def) + ' → '}
                            {parameterValue(next, def)}
                          </strong>
                        </>
                      )}
                    </div>
                  ))}
                  {!fields.length ? (
                    <small>Unknown parameter</small>
                  ) : (
                    (bits & ~covered) !== 0 && <small>Unknown bits · {hex(bits & ~covered)}</small>
                  )}
                </td>
              </tr>
            );
          })}
      </tbody>
    </table>
  );
}

const linkLabels: Record<ProgramLink['status'], string> = {
  same: 'Match',
  add: 'Add',
  replace: 'Replace',
  different: 'Different data',
  empty: 'Empty target',
  missing: 'No source Program',
  unsupported: 'Unknown number',
  conflict: 'Choose a target',
};

function TimbreLinks({
  links,
  linked,
  focus,
}: {
  links: ProgramLink[];
  linked: boolean;
  focus: (index: number) => void;
}) {
  return (
    <ul className="timbre-links" aria-label="Program references">
      {links.map(({ source, target, status, timbres, name, currentName }) => {
        const warning = !['add', 'same', 'replace'].includes(status);
        const change = linked && target !== source;
        const route = (
          <>
            <span className="link-timbres">
              {timbres.length === 8 ? 'T1-8' : 'T' + timbres.join(', ')}
            </span>
            <b>{slot(source) || '#' + source}</b>
            {change && (
              <>
                <span aria-hidden="true">→</span>
                <b>{slot(target) || '-'}</b>
              </>
            )}
            <span>{name || (name === undefined ? currentName || '-' : '(unnamed)')}</span>
            {!linked && status === 'different' && <span>→ {currentName || '(unnamed)'}</span>}
            <span className="link-status">
              {status === 'same' && linked ? 'Reuse' : linkLabels[status]}
            </span>
          </>
        );
        return (
          <li key={source} data-alert={warning || status === 'replace'}>
            {linked ? (
              <button
                type="button"
                className="link-route"
                title={'Review target for Program ' + slot(source)}
                onClick={() => focus(source)}
              >
                {route}
              </button>
            ) : (
              <span className="link-route">{route}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ProgramImpact({ affected, adding }: { affected: number[]; adding: boolean }) {
  const count = affected.length;
  return (
    <details className="program-impact">
      <summary>
        {count} {count === 1 ? 'other Combi uses' : 'other Combis use'} this slot.{' '}
        {adding
          ? 'Adding this Program fills a missing link.'
          : 'Replacing this Program may change the sound.'}
      </summary>
      <div>{affected.map(slot).join(' · ')}</div>
    </details>
  );
}

function TransferReview({ offer, programs, combis, onCancel, onConfirm, busy }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<TransferMode>('keep');
  const linked = mode === 'linked';
  const [manual, setManual] = useState<ReadonlyMap<number, string>>(new Map());
  const values = useMemo(() => {
    const choices = new Map(Array.from(manual, ([i, value]) => [i, parseSlot(value)] as const));
    const suggested = linked
      ? linkedTargets(offer, programs, combis, choices)
      : defaultTargets(offer.patches, programs, combis);
    return suggested.map((target, i) => manual.get(i) ?? slot(target));
  }, [linked, offer, programs, combis, manual]);
  const [expanded, setExpanded] = useState<number | null>(null);
  const targets = useMemo(() => values.map(parseSlot), [values]);
  const plan = useMemo(
    () => reviewTransfer(offer, programs, combis, { mode, targets }),
    [offer, programs, combis, mode, targets],
  );
  // Consent applies only to the exact preview the user saw, including the destination data.
  const [approved, setApproved] = useState<typeof plan | null>(null);
  const counts = { add: 0, replace: 0, same: 0, dirty: 0, conflicts: 0 };
  for (const row of plan.rows) {
    if (row.error) counts.conflicts++;
    else {
      counts[row.status]++;
      if (row.status === 'replace' && row.before?.dirty) counts.dirty++;
    }
  }
  const impacted = new Set([...plan.links.affected.values()].flat()).size;
  const allowed = !busy && plan.valid && plan.changed > 0 && (!counts.replace || approved === plan);
  const action = counts.replace
    ? 'Replace ' + counts.replace + (counts.add ? ' + add ' + counts.add : '')
    : counts.add
      ? 'Add ' + counts.add
      : 'No changes';

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function switchMode(next: TransferMode) {
    if (mode === next || busy) return;
    setApproved(null);
    setExpanded(null);
    setMode(next);
    setManual(new Map());
    dialog.current?.querySelector('.transfer-list')?.scrollTo(0, 0);
  }

  function focusProgram(index: number) {
    dialog.current?.querySelector<HTMLInputElement>(`[data-program="${index}"]`)?.focus();
  }

  function change(index: number, value: string) {
    setApproved(null);
    setManual((prev) => new Map(prev).set(index, value.toUpperCase()));
  }

  return (
    <dialog
      className="transfer-dialog"
      aria-labelledby="transfer-title"
      aria-busy={busy}
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <header>
        <div>
          <h2 id="transfer-title">Transfer patches</h2>
          <span className="transfer-origin">
            {offer.title} · Korg {offer.model}
          </span>
        </div>
        <div className="transfer-counts" aria-live="polite">
          <span>
            <b>{counts.replace}</b> {counts.replace === 1 ? 'replacement' : 'replacements'}
          </span>
          <span>
            <b>{counts.add}</b> {counts.add === 1 ? 'addition' : 'additions'}
          </span>
          <span>
            <b>{counts.same}</b> identical
          </span>
        </div>
      </header>
      <section className="transfer-options" aria-label="Transfer settings">
        {plan.links.total > 0 && (
          <div className="transfer-strategy">
            <div className="transfer-modes" role="group" aria-label="Combi references">
              <button
                type="button"
                aria-pressed={!linked}
                disabled={busy}
                onClick={() => switchMode('keep')}
              >
                Keep numbers
              </button>
              <button
                type="button"
                aria-pressed={linked}
                disabled={busy || plan.links.missing > 0}
                aria-describedby="link-summary"
                onClick={() => switchMode('linked')}
              >
                Include linked Programs
              </button>
            </div>
            <div id="link-summary" className="link-summary" role="status">
              <strong>
                {plan.links.total} linked {plan.links.total === 1 ? 'Program' : 'Programs'}
              </strong>
              {plan.links.missing > 0 ? (
                <span className="link-warning">
                  {' '}
                  · {plan.links.missing} unavailable. Open a paired bank with valid Program numbers
                  to copy links.
                </span>
              ) : linked ? (
                <span>
                  {' '}
                  · {plan.links.reused} reused · {plan.links.rewrites}{' '}
                  {plan.links.rewrites === 1 ? 'timbre remapped' : 'timbres remapped'}
                </span>
              ) : plan.links.mismatches ? (
                <span className="link-warning">
                  {' '}
                  · {plan.links.mismatches} missing or different at the original slots
                </span>
              ) : (
                <span> · All match at the original slots</span>
              )}
            </div>
          </div>
        )}
        <div className="transfer-help">
          <span>
            {linked
              ? 'Exact matches first, then free slots. Choose any replacements yourself.'
              : 'Enter A00-B99 in the same section. Use ↑ / ↓ to step through slots.'}
          </span>
          <button
            disabled={busy || manual.size === 0}
            onClick={() => {
              setApproved(null);
              setManual(new Map());
            }}
          >
            Reset targets
          </button>
        </div>
      </section>
      <div className="transfer-list">
        <div className="transfer-grid transfer-columns" aria-hidden="true">
          <span>Source</span>
          <span>Target</span>
          <span>Current name</span>
          <span>Incoming name</span>
          <span>Action</span>
          <span>Details</span>
        </div>
        {plan.rows.map((row, i) => {
          const { source, before, status, error } = row;
          const section = source.kind === 'program' ? 'Program' : 'Combi';
          const from = section + ' ' + slot(source.index);
          const open = expanded === i;
          const links =
            source.kind === 'combination' ? plan.links.byCombi.get(source.index) : undefined;
          const affected =
            source.kind === 'program' && !error ? plan.links.affected.get(row.target) : undefined;
          const noSlot = linked && !values[i] && !manual.has(i);
          const length = status === 'add' ? source.raw.length : row.changes.length;
          return (
            <div className="transfer-row" key={from} data-status={error ? 'error' : status}>
              <div className="transfer-grid">
                <span>
                  {from}
                  {i >= offer.patches.length && <small className="linked-badge">Linked</small>}
                </span>
                <input
                  type="text"
                  className="transfer-target"
                  data-program={source.kind === 'program' ? source.index : undefined}
                  value={values[i]}
                  aria-label={'Target for ' + from}
                  aria-invalid={!!error}
                  aria-describedby={error ? 'transfer-error-' + i : undefined}
                  placeholder={noSlot ? '-' : 'A00'}
                  spellCheck={false}
                  autoComplete="off"
                  disabled={busy}
                  onFocus={(event) => event.currentTarget.select()}
                  onChange={(event) => change(i, event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                    event.preventDefault();
                    const target = targets[i] + (event.key === 'ArrowUp' ? -1 : 1);
                    if (slot(target)) change(i, slot(target));
                  }}
                />
                <span>
                  {before ? before.name || '(unnamed)' : error ? '-' : 'Empty'}
                  {before?.dirty && <small className="transfer-dirty">Local edits</small>}
                </span>
                <strong>{row.name || '(unnamed)'}</strong>
                <span className="transfer-status">{error ? 'Conflict' : labels[status]}</span>
                {!error && status !== 'same' ? (
                  <button
                    className="transfer-details"
                    aria-label={(open ? 'Hide' : 'Show') + ' values for ' + from}
                    aria-expanded={open}
                    onClick={() => setExpanded(open ? null : i)}
                  >
                    {open ? 'Hide' : length + (length === 1 ? ' byte' : ' bytes')}
                  </button>
                ) : (
                  <span>{error ? '-' : 'No changes'}</span>
                )}
              </div>
              {error && (
                <div id={'transfer-error-' + i} className="transfer-error">
                  {noSlot
                    ? `No free ${section} slot. Choose an occupied slot to replace, or cancel.`
                    : targets[i] < 0
                      ? 'Enter a slot from A00 to B99.'
                      : error}
                </div>
              )}
              {links && <TimbreLinks links={links} linked={linked} focus={focusProgram} />}
              {affected && <ProgramImpact affected={affected} adding={status === 'add'} />}
              {open && !error && status !== 'same' && <ByteDetails row={row} />}
            </div>
          );
        })}
      </div>
      <div className="transfer-note">
        <strong>Local library only · No MIDI</strong>
        <span>
          {plan.links.total === 0
            ? 'Undo restores the whole transfer.'
            : linked
              ? 'All 8 timbres · X3 reference map · Undo restores the whole transfer.'
              : 'Original Program numbers are kept. Unselected Programs stay behind.'}
        </span>
      </div>
      <footer>
        <div className="transfer-approval">
          {counts.conflicts > 0 ? (
            <button
              className="transfer-review-errors"
              onClick={() => {
                dialog.current?.querySelector<HTMLInputElement>('[aria-invalid=true]')?.focus();
              }}
            >
              Review {counts.conflicts} {counts.conflicts === 1 ? 'conflict' : 'conflicts'}
            </button>
          ) : counts.replace > 0 ? (
            <label>
              <input
                type="checkbox"
                className="transfer-consent"
                checked={approved === plan}
                disabled={busy}
                onChange={(event) => setApproved(event.currentTarget.checked ? plan : null)}
              />
              I agree to replace {counts.replace} existing{' '}
              {counts.replace === 1 ? 'patch' : 'patches'}
              {counts.dirty > 0 && (
                <strong className="transfer-dirty">
                  including {counts.dirty} with local edits
                </strong>
              )}
              {impacted > 0 && (
                <strong className="transfer-dirty">
                  {' '}
                  · {impacted} other {impacted === 1 ? 'Combi uses' : 'Combis use'} affected slots
                </strong>
              )}
            </label>
          ) : (
            <span>
              {impacted ? (
                <strong className="transfer-dirty">
                  {impacted} {impacted === 1 ? 'Combi already uses' : 'Combis already use'} these
                  slots.
                </strong>
              ) : plan.changed ? (
                'Existing patches will be kept.'
              ) : (
                'All patches are identical.'
              )}
            </span>
          )}
        </div>
        <button className="transfer-cancel" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button
          className="transfer-confirm primary"
          disabled={!allowed}
          onClick={() => {
            if (allowed)
              onConfirm({ mode, targets: [...targets], replaceApproved: approved === plan });
          }}
        >
          {busy ? 'Applying…' : counts.conflicts ? 'Resolve conflicts' : action}
        </button>
      </footer>
    </dialog>
  );
}

export function TransferDialog(props: Props) {
  return createPortal(<TransferReview {...props} />, document.body, props.offer.id);
}
