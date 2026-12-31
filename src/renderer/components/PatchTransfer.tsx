import { useEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { Patch } from '../../shared/korg/model';
import type { TransferResult } from '../../shared/sysexdb/desktop';
import {
  applyTransfer,
  includeDependencies,
  type TransferOffer,
  type TransferPatch,
} from '../../shared/sysexdb/transfer';
import type { TransferDecision } from '../../shared/sysexdb/programLinks';
import type { HistorySnapshot } from '../types';
import { TransferDialog } from './TransferDialog';

type Status = (message: string) => void;

function transferStatus(result: TransferResult, total: number, hasCombi: boolean) {
  switch (result) {
    case 'busy':
      return 'Editor busy. Finish other reviews or editor operations and turn Live edit off.';
    case 'unavailable':
      return 'Current library unavailable. Open this document from an active editor.';
    case 'cancelled':
      return 'Transfer cancelled. Selection kept.';
    case 'stale':
      return 'Preview expired or library changed. Review the selection again.';
    default:
      if (hasCombi) {
        return `Copied ${result} ${result === 1 ? 'patch' : 'patches'} to the current library. Use Undo in the main editor.`;
      }
      return (
        'Copied ' +
        result +
        ' of ' +
        total +
        ' to the current library. Use Undo in the main editor.'
      );
  }
}

/** Checkboxes select source slots. Capture their latest edited bytes only on Review. */
export function useDocumentTransfer(
  root: RefObject<HTMLDivElement>,
  programs: Patch[],
  combis: Patch[],
  setStatus: Status,
) {
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const [transferPending, setPending] = useState(false);

  function onMark(keys: string[], checked: boolean) {
    setMarked((prior) => {
      const next = new Set(prior);
      for (const key of keys) {
        if (checked) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  }

  async function onTransfer() {
    const node = root.current;
    const api = window.bankDocument;
    if (!node || !api || node.inert || !marked.size) return;
    const payload: TransferPatch[] = [];
    for (const [kind, bank] of [
      ['program', programs],
      ['combination', combis],
    ] as const) {
      bank.forEach(({ raw }, index) => {
        if (marked.has(kind + ':' + index)) payload.push({ kind, index, raw: Array.from(raw) });
      });
    }
    if (!payload.length || payload.length !== marked.size) {
      setStatus('Selection changed. Select the patches again.');
      return;
    }
    node.inert = true;
    setPending(true);
    setStatus('Review the selected patches in the main editor.');
    try {
      const result = await api.review(includeDependencies(payload, programs));
      if (typeof result === 'number') setMarked(new Set());
      setStatus(
        transferStatus(
          result,
          payload.length,
          payload.some((p) => p.kind === 'combination'),
        ),
      );
    } catch {
      setStatus('The transfer could not be completed. Check the current library.');
    } finally {
      node.inert = false;
      setPending(false);
    }
  }

  return {
    marked,
    onMark,
    onTransfer,
    transferPending,
    onClear: () => setMarked(new Set<string>()),
  };
}

interface Destination {
  snapshot: () => HistorySnapshot;
  blocked: () => boolean;
  apply: (programs: Patch[], combis: Patch[]) => void;
  setStatus: Status;
}

interface Review {
  offer: TransferOffer;
  before: HistorySnapshot;
}

/** All target data and decisions stay in the destination renderer. */
export function LibraryTransfer(props: Destination) {
  const current = useRef(props);
  current.current = props;
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const active = useRef<Review | null>(null);
  const deciding = useRef(false);

  function reset() {
    active.current = null;
    deciding.current = false;
    setBusy(false);
    setReview(null);
  }

  useEffect(() => {
    const api = window.api;
    if (!api.onTransfer) return;
    return api.onTransfer(async (message) => {
      const { id } = message;
      if (!('patches' in message)) {
        if (active.current?.offer.id === id) reset();
        return;
      }
      if (active.current || current.current.blocked()) {
        await api.replyToTransfer(id, 'busy');
        return;
      }
      const next = { offer: message, before: current.current.snapshot() };
      active.current = next;
      try {
        if (!(await api.replyToTransfer(id, 'review'))) {
          if (active.current === next) reset();
          return;
        }
        if (active.current === next) setReview(next);
      } catch {
        if (active.current === next) reset();
      }
    });
  }, []);

  if (!review) return null;
  const { offer, before } = review;

  async function decide(choice?: TransferDecision) {
    if (deciding.current || active.current !== review) return;
    deciding.current = true;
    setBusy(true);
    let response: TransferResult = 'cancelled';
    try {
      if (!choice) return;
      response = 'stale';
      if (!(await window.api.replyToTransfer(offer.id, 'commit')) || active.current !== review)
        return;

      // React's edit paths are immutable. Never apply an approved preview to a later state.
      const owner = current.current;
      const live = owner.snapshot();
      if (
        owner.blocked() ||
        live.programs !== before.programs ||
        live.combis !== before.combis ||
        live.global !== before.global ||
        live.pcg !== before.pcg
      )
        return;
      const next = applyTransfer(offer, before.programs, before.combis, choice);
      const changed =
        next.programs.filter((patch, i) => patch !== live.programs[i]).length +
        next.combis.filter((patch, i) => patch !== live.combis[i]).length;
      flushSync(() => {
        owner.apply(next.programs, next.combis);
        owner.setStatus(
          `Copied ${changed} ${changed === 1 ? 'patch' : 'patches'} from ${offer.title} · Undo to restore`,
        );
      });
      response = changed;
    } catch {
      response = 'unavailable';
    } finally {
      if (active.current === review) {
        reset();
        await window.api.replyToTransfer(offer.id, response).catch(() => false);
      }
    }
  }

  return (
    <TransferDialog
      offer={offer}
      programs={before.programs}
      combis={before.combis}
      onCancel={() => void decide()}
      onConfirm={(choice) => void decide(choice)}
      busy={busy}
    />
  );
}
