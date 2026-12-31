/**
 * Korg "KORG5" .EXL container: an 18-byte header (magic + file-type + padding +
 * 2-byte LE payload length) followed by raw SysEx. `parseContainer` already reads
 * these (it scans for the first F0); this is the writer.
 */
const MAGIC = [0x4b, 0x4f, 0x52, 0x47, 0x35]; // "KORG5"
/** The current writer has only two length bytes, at offsets 15 and 16. */
export const MAX_EXL_PAYLOAD = 0xffff;

/** Wrap one or more concatenated SysEx messages in a KORG5 .EXL header. */
export function buildExl(sysex: Uint8Array, fileType = 0): Uint8Array {
  if (sysex.length > MAX_EXL_PAYLOAD) {
    throw new RangeError('Payload exceeds the 16-bit EXL length field');
  }
  const HEADER = 18;
  const out = new Uint8Array(HEADER + sysex.length);
  out.set(MAGIC, 0);
  out[5] = fileType & 0xff;
  // bytes 6..14 reserved/padding (0). Payload length, little-endian, at 15..16.
  out[15] = sysex.length & 0xff;
  out[16] = (sysex.length >> 8) & 0xff;
  out.set(sysex, HEADER);
  return out;
}
