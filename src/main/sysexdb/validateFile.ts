/** Offline host-side checks. No transport, filesystem, Electron or MIDI dependencies. */
import { expectedMessageCount, inspectSyx, type Inspection } from '../../shared/sysexdb/inspect';

/** Bound by the host to an item from the public device listing. */
export interface PublicSelection {
  fileId: number;
  deviceId: number;
  model: 'N264' | 'N364';
}

type Refusal = {
  state: 'reject';
  reason: 'not-public' | 'wrong-device' | 'unsupported' | 'analysis' | 'integrity';
};

type CheckedDetails = {
  state: 'ready';
  size: number;
  messageCount: 1 | 2;
  sha256: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validId(id: number): boolean {
  return Number.isInteger(id) && id > 0 && id <= 0x7fffffff;
}

/** Check the selected file against the public detail response, before accepting any bytes. */
export function validateDetails(
  selection: PublicSelection,
  detail: unknown,
): CheckedDetails | Refusal {
  if (
    !isRecord(detail) ||
    !validId(selection.fileId) ||
    detail.id !== selection.fileId ||
    detail.isPrivate !== false
  ) {
    return { state: 'reject', reason: 'not-public' };
  }
  const { device, status, fileFormat, sizeInBytes, analysis } = detail;
  if (
    !isRecord(device) ||
    !validId(selection.deviceId) ||
    device.id !== selection.deviceId ||
    (selection.model !== 'N264' && selection.model !== 'N364') ||
    typeof device.manufacturer !== 'string' ||
    device.manufacturer.trim().toLowerCase() !== 'korg' ||
    typeof device.name !== 'string' ||
    device.name
      .trim()
      .toUpperCase()
      .replace(/^N[- ]/, 'N') !== selection.model
  ) {
    return { state: 'reject', reason: 'wrong-device' };
  }
  if (
    fileFormat !== 'syx' ||
    (status !== 'uploaded' && status !== 'confirmedWorking') ||
    typeof sizeInBytes !== 'number'
  ) {
    return { state: 'reject', reason: 'unsupported' };
  }
  const messageCount = expectedMessageCount(sizeInBytes);
  if (!messageCount) return { state: 'reject', reason: 'unsupported' };

  // These identifiers only describe the first message. Inspect every frame separately.
  if (
    !isRecord(analysis) ||
    analysis.manufacturerId !== '42' ||
    (analysis.modelId !== null && analysis.modelId !== '35') ||
    analysis.messageCount !== messageCount ||
    (analysis.checksum !== 'valid' && analysis.checksum !== 'notChecked') ||
    !Array.isArray(analysis.problems) ||
    analysis.problems.length !== 0 ||
    typeof analysis.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(analysis.sha256)
  ) {
    return { state: 'reject', reason: 'analysis' };
  }
  return { state: 'ready', size: sizeInBytes, messageCount, sha256: analysis.sha256.toLowerCase() };
}

export async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Inspect the exact original bytes that matched the selected public file's digest. */
export async function validateFile(
  selection: PublicSelection,
  detail: unknown,
  bytes: Uint8Array,
): Promise<Inspection | Refusal> {
  const checked = validateDetails(selection, detail);
  if (checked.state === 'reject') return checked;
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== checked.size) {
    return { state: 'reject', reason: 'integrity' };
  }
  // Snapshot a possibly shared view once so hashing and parsing see the same bytes.
  const original = new Uint8Array(bytes);
  const digest = await sha256(original).catch(() => null);
  if (digest !== checked.sha256) {
    return { state: 'reject', reason: 'integrity' };
  }
  const result = inspectSyx(original);
  if (result.state === 'reject') return result;
  const count = result.state === 'eligible' ? result.sections.length : result.companion ? 2 : 1;
  if (count !== checked.messageCount) return { state: 'reject', reason: 'integrity' };
  return result;
}
