import { useEffect, useRef, useState } from 'react';
import type { Patch } from '../../shared/korg/model';
import type { DocumentSeed } from '../../main/sysexdb/catalog';
import type { BankDocumentApi } from '../../shared/sysexdb/desktop';
import './patchSelection.css';

interface Props {
  bank: DocumentSeed;
  programs: Patch[];
  combinations: Patch[];
  api: BankDocumentApi;
  selectedCount: number;
  onTransfer: () => void;
  onClear: () => void;
  transferPending: boolean;
}

function equal(a: Patch[], b: Patch[]): boolean {
  return (
    a === b ||
    (a.length === b.length &&
      a.every(
        ({ raw }, index) =>
          raw === b[index].raw ||
          (raw.length === b[index].raw.length && raw.every((byte, i) => byte === b[index].raw[i])),
      ))
  );
}

export function DocumentBar({
  bank,
  programs,
  combinations,
  api,
  selectedCount,
  onTransfer,
  onClear,
  transferPending,
}: Props) {
  const [baseline, setBaseline] = useState({ programs, combinations });
  const [status, setStatus] = useState<'saving' | 'saved' | 'cancelled' | 'failed' | null>(null);
  const announced = useRef(false);
  const saveButton = useRef<HTMLButtonElement>(null);
  const saving = useRef(false);
  const dirty = !equal(baseline.programs, programs) || !equal(baseline.combinations, combinations);
  const busy = status === 'saving' || transferPending;

  useEffect(() => {
    if (!announced.current) {
      announced.current = true;
      api.ready();
    }
  }, [api]);

  useEffect(() => {
    document.title = (dirty ? '* ' : '') + bank.title + ' · Korg ' + bank.model + ' · Offline';
    if (!dirty) return;
    const prevent = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [dirty, bank]);

  async function save() {
    if (saving.current || transferPending) return;
    saving.current = true;
    setStatus('saving');
    try {
      const result = await api.save({
        programs: programs.map((patch) => Array.from(patch.raw)),
        combinations: combinations.map((patch) => Array.from(patch.raw)),
      });
      if (result === 'saved') {
        setBaseline({ programs, combinations });
      }
      setStatus(result);
    } catch {
      setStatus('failed');
    } finally {
      saving.current = false;
    }
  }

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (saving.current || transferPending) return;
        // The librarian commits an inline rename on blur. Let React apply it first.
        if (
          event.target instanceof HTMLInputElement &&
          event.target.classList.contains('inline-rename')
        ) {
          event.target.blur();
          requestAnimationFrame(() => saveButton.current?.click());
        } else {
          void save();
        }
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  });

  return (
    <>
      <header className="document-bar">
        <div className="document-source">
          <span>
            SysexDB · Korg {bank.model} · #{bank.fileId}
          </span>
          <strong>{bank.title}</strong>
        </div>
        <span className="document-mode">Offline · MIDI disabled</span>
        <div className="document-state" role="status">
          <strong>{dirty ? 'Unsaved changes' : status === 'saved' ? 'Copy saved' : 'Independent copy'}</strong>
          <span>
            {status === 'failed'
              ? 'Save failed. Choose a .syx file and retry.'
              : status === 'cancelled'
                ? 'Save cancelled'
                : [
                    programs.length && '200 Programs',
                    combinations.length && '200 Combis',
                    'Channel ' + (bank.channel + 1),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
          </span>
        </div>
        <div className="transfer-actions">
          <button
            className="clear-transfer"
            disabled={busy || !selectedCount}
            onClick={onClear}
            title="Clear the selection in all banks and sections"
          >
            Clear
          </button>
          <button
            className="review-transfer"
            disabled={busy || !selectedCount}
            onClick={onTransfer}
            title="Preview selected patches and optionally include the Programs used by each Combi"
          >
            Review transfer <span className="transfer-count">{selectedCount}</span>
          </button>
        </div>
        <button
          ref={saveButton}
          className="primary"
          onClick={save}
          disabled={busy}
          title="Save a .syx copy (Ctrl+S)"
        >
          {status === 'saving' ? 'Saving…' : 'Save copy…'}
        </button>
      </header>
      {!programs.length && (
        <p className="document-warning">
          Combinations only. Referenced Programs are not included. Program numbers refer to the
          original bank.
        </p>
      )}
    </>
  );
}
