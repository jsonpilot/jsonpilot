/* Text → JSON scalar inference shared by the CSV and XML converters. */
import { LosslessNumber, type JsonValue } from '../json';

const NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/;

/** "42" → 42, "true" → true, "12345678901234567890" → exact LosslessNumber; "02134" stays a string. */
export function inferScalar(v: string, opts: { nullWord?: boolean } = {}): JsonValue {
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (opts.nullWord && v === 'null') return null;
  if (NUMBER.test(v)) {
    const n = Number(v);
    return String(n) === v ? n : new LosslessNumber(v);
  }
  return v;
}
