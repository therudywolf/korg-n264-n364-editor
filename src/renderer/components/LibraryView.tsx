import { useEffect, useMemo, useState } from 'react';
import type { Patch } from '../../shared/korg/model';
import {
  bankHalfForIndex,
  bankHalfRange,
  bankSlot,
  mirrorIndex,
  type BankDiffSummary,
  type BankHalf,
  type BankKindUI,
  type Reorder,
  type Selection,
} from '../types';

interface Props {
  /** Imported documents keep the original slot layout and bank set. */
  documentModel?: string;
  /** Transfer selection is independent of the patch currently being edited. */
  marked?: ReadonlySet<string>;
  onMark?: (keys: string[], checked: boolean) => void;
  programs: Patch[];
  combinations: Patch[];
  /** The single editable GLOBAL entity from an ALL_DATA dump, or null. */
  globalPatch: Patch | null;
  selection: Selection;
  onSelect: (s: Selection) => void;
  onDuplicate: (s: Selection) => void;
  onRemove: (s: Selection) => void;
  onMove: (s: Selection, direction: -1 | 1) => void;
  onRename: (s: Selection, name: string) => void;
  onCopyToOtherBank: (s: Selection) => void;
  onRevert: (s: Selection) => void;
  /** Drag-and-drop reorder within the current bank list. */
  onReorder: (r: Reorder) => void;
  /** Per-bank diff vs. the received/loaded baseline, used to mark rows. */
  programDiff?: BankDiffSummary;
  combiDiff?: BankDiffSummary;
}

export function LibraryView(props: Props): JSX.Element {
  const [tab, setTab] = useState<BankKindUI>(
    props.documentModel && !props.programs.length ? 'combinations' : 'programs',
  );
  const [bank, setBank] = useState<BankHalf>('A');
  const [query, setQuery] = useState('');
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [draftName, setDraftName] = useState('');
  // Absolute list index of the row currently being dragged, and the row it is over.
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  const list = tab === 'programs' ? props.programs : props.combinations;
  const range = bankHalfRange(bank);
  const diff = tab === 'programs' ? props.programDiff : props.combiDiff;

  // Build the visible rows for the current tab + bank half, then filter by query.
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = list
      .map((patch, index) => ({ patch, index }))
      .filter(({ index }) => index >= range.start && index < range.end);
    if (!q) return rows;
    if (props.documentModel && /^[ab][0-9]{2}$/.test(q)) {
      return rows.filter(({ index }) => bankSlot(index) === q.toUpperCase());
    }
    return rows.filter(({ patch, index }) => `${index + 1} ${patch.name}`.toLowerCase().includes(q));
  }, [list, query, range.start, range.end, props.documentModel]);

  const marked = props.documentModel ? props.marked : undefined;
  const patchKind = tab === 'programs' ? 'program' : 'combination';
  const keyFor = (index: number) => `${patchKind}:${index}`;
  const visibleKeys = marked ? filtered.map(({ index }) => keyFor(index)) : [];
  const markedCount = visibleKeys.filter((key) => marked?.has(key)).length;
  const allMarked = visibleKeys.length > 0 && markedCount === visibleKeys.length;

  const selected = props.selection?.list === tab ? props.selection : null;
  // Keep the active bank sub-tab in sync with the selected slot.
  useEffect(() => {
    if (selected) setBank(bankHalfForIndex(selected.index));
  }, [selected]);

  // Cancel any inline rename and pending drag when switching context.
  useEffect(() => {
    setEditingIndex(null);
    setDragIndex(null);
    setDragOverIndex(null);
  }, [tab, bank]);

  const endDrag = (): void => {
    setDragIndex(null);
    setDragOverIndex(null);
  };

  const dropOn = (target: number): void => {
    if (dragIndex !== null && dragIndex !== target) {
      props.onReorder({ list: tab, from: dragIndex, to: target });
    }
    endDrag();
  };

  const beginRename = (index: number, current: string): void => {
    setEditingIndex(index);
    setDraftName(current);
  };

  const commitRename = (index: number): void => {
    props.onRename({ list: tab, index }, draftName);
    setEditingIndex(null);
  };

  const bankCount = (half: BankHalf): number => {
    const r = bankHalfRange(half);
    return Math.max(0, Math.min(list.length, r.end) - r.start);
  };

  const otherBankLabel = bank === 'A' ? 'B' : 'A';
  const switchHalf = (half: BankHalf) => {
    setBank(half);
    if (props.documentModel && bank !== half) {
      props.onSelect({ list: tab, index: bankHalfRange(half).start });
    }
  };
  const canCopy =
    selected !== null && mirrorIndex(selected.index) < list.length;

  return (
    <aside className="library">
      <div className="library-head">
        <div>
          <h1>{props.documentModel ?? 'N364'}</h1>
          <span>{props.documentModel ? 'Bank editor' : 'Editor & Librarian'}</span>
        </div>
      </div>
      <input
        className="search"
        placeholder={props.documentModel ? 'Search by name or slot (A07)' : 'Search patches'}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="tabs">
        <button
          className={tab === 'programs' ? 'active' : ''}
          disabled={!!props.documentModel && !props.programs.length}
          onClick={() => {
            setTab('programs');
            if (props.documentModel && tab !== 'programs')
              props.onSelect({ list: 'programs', index: range.start });
          }}
        >
          Programs <span>{props.programs.length}</span>
        </button>
        <button
          className={tab === 'combinations' ? 'active' : ''}
          disabled={!!props.documentModel && !props.combinations.length}
          onClick={() => {
            setTab('combinations');
            if (props.documentModel && tab !== 'combinations')
              props.onSelect({ list: 'combinations', index: range.start });
          }}
        >
          Combis <span>{props.combinations.length}</span>
        </button>
      </div>
      <div className="tabs subtabs">
        <button className={bank === 'A' ? 'active' : ''} onClick={() => switchHalf('A')}>
          Bank A <span>{bankCount('A')}</span>
        </button>
        <button className={bank === 'B' ? 'active' : ''} onClick={() => switchHalf('B')}>
          Bank B <span>{bankCount('B')}</span>
        </button>
      </div>
      {!props.documentModel && (
        <div className="tabs subtabs">
          <button
            className={props.selection?.list === 'global' ? 'active' : ''}
            disabled={!props.globalPatch}
            title={
              props.globalPatch
                ? 'Edit the GLOBAL settings from the received All-Data dump'
                : 'Receive an All-Data (0x50) dump to edit GLOBAL settings'
            }
            onClick={() => props.onSelect({ list: 'global', index: 0 })}
          >
            Global
            {props.globalPatch?.dirty && <span className="dot" title="Edited" />}
          </button>
        </div>
      )}
      <div className="library-actions">
        {!props.documentModel && (
          <>
            <button disabled={!selected} onClick={() => props.onMove(selected!, -1)}>
              Up
            </button>
            <button disabled={!selected} onClick={() => props.onMove(selected!, 1)}>
              Down
            </button>
            <button disabled={!selected} onClick={() => props.onDuplicate(selected!)}>
              Duplicate
            </button>
            <button disabled={!selected} onClick={() => props.onRemove(selected!)}>
              Delete
            </button>
          </>
        )}
        <button
          disabled={!canCopy}
          title={`Copy this patch into the mirror slot of bank ${otherBankLabel}`}
          onClick={() => props.onCopyToOtherBank(selected!)}
        >
          Copy to {otherBankLabel}
        </button>
        <button
          disabled={!selected || !selectedIsDirty(list, selected)}
          title="Restore this patch to its received/loaded state"
          onClick={() => props.onRevert(selected!)}
        >
          Revert
        </button>
      </div>
      {marked && (
        <label className="patch-selection">
          <input
            type="checkbox"
            className="mark-visible"
            aria-label="Select all visible patches"
            checked={allMarked}
            ref={(input) => {
              if (input) input.indeterminate = markedCount > 0 && !allMarked;
            }}
            disabled={!props.onMark || !visibleKeys.length}
            onChange={(e) => props.onMark?.(visibleKeys, e.currentTarget.checked)}
          />
          All visible
          <span className="mark-visible-count">
            {markedCount} of {visibleKeys.length} selected
          </span>
        </label>
      )}
      <ol className={marked ? 'patchlist selectable-patches' : 'patchlist'}>
        {filtered.length === 0 && <li className="empty">No patches in bank {bank}.</li>}
        {filtered.map(({ patch, index }) => {
          const isSelected =
            props.selection && props.selection.list === tab && props.selection.index === index;
          const slot = bankSlot(index);
          const patchKey = keyFor(index);
          const isChanged = diff?.changed.has(index) ?? false;
          const isRenamed = diff?.renamed.has(index) ?? false;
          const dragClass = [
            isSelected ? 'sel' : '',
            marked?.has(patchKey) ? 'marked' : '',
            dragIndex === index ? 'dragging' : '',
            dragOverIndex === index && dragIndex !== index ? 'dragover' : '',
            isChanged ? 'changed' : '',
            isRenamed ? 'renamed' : '',
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <li
              key={`${tab}-${index}`}
              className={dragClass}
              title={
                isChanged || isRenamed
                  ? `Differs from baseline${isRenamed ? ' · renamed' : ''}${isChanged ? ' · edited' : ''}`
                  : undefined
              }
              draggable={!props.documentModel && editingIndex !== index}
              onDragStart={(e) => {
                setDragIndex(index);
                e.dataTransfer.effectAllowed = 'move';
                // Some browsers require data to be set for a drag to begin.
                e.dataTransfer.setData('text/plain', String(index));
              }}
              onDragOver={(e) => {
                if (dragIndex === null) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dragOverIndex !== index) setDragOverIndex(index);
              }}
              onDrop={(e) => {
                e.preventDefault();
                dropOn(index);
              }}
              onDragEnd={endDrag}
              onClick={() => props.onSelect({ list: tab, index })}
            >
              {marked && (
                <label className="patch-check" onClick={(event) => event.stopPropagation()}>
                  <input
                    className="patch-mark"
                    type="checkbox"
                    data-patch-key={patchKey}
                    aria-label={`Select ${tab === 'programs' ? 'Program' : 'Combi'} ${slot} ${patch.name}`}
                    checked={marked.has(patchKey)}
                    disabled={!props.onMark}
                    onChange={(e) => props.onMark?.([patchKey], e.currentTarget.checked)}
                  />
                </label>
              )}
              <span className="num">{slot}</span>
              {editingIndex === index ? (
                <input
                  className="namefield inline-rename"
                  autoFocus
                  value={draftName}
                  maxLength={10}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setDraftName(e.target.value)}
                  onBlur={() => commitRename(index)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitRename(index);
                    else if (e.key === 'Escape') setEditingIndex(null);
                  }}
                />
              ) : (
                <span
                  className="pname"
                  title="Double-click to rename"
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    beginRename(index, patch.name);
                  }}
                >
                  {patch.name || '(unnamed)'}
                </span>
              )}
              {patch.dirty && <span className="dot" title="Edited" />}
            </li>
          );
        })}
      </ol>
    </aside>
  );
}

function selectedIsDirty(list: Patch[], selection: Selection): boolean {
  if (!selection) return false;
  return Boolean(list[selection.index]?.dirty);
}
