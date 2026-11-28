// SPDX-License-Identifier: Apache-2.0
// One value as a SQL literal: shared by the trino connector and the fakeathena connector, which must import nothing from a network connector.
import { CONTROL, isUtcTimestamp, UTC_MS } from "./shared";
import { ConnectorError } from "./types";

/** One value as a SQL literal. The window ends become zoned timestamps; strings double their quotes. */
export function renderLiteral(name: string, value: string | number | null): string {
  if (value !== null && typeof value !== "string" && typeof value !== "number") {
    throw new ConnectorError(`the value for {${name}} is a ${Array.isArray(value) ? "array" : typeof value}; only strings, numbers and null can be bound`);
  }
  if (name === "window.from" || name === "window.to") {
    const m = isUtcTimestamp(value) ? UTC_MS.exec(value) : null;
    if (m === null) throw new ConnectorError(`the value for {${name}} is not a UTC timestamp like 2026-11-20T00:00:00.000Z`);
    return `TIMESTAMP '${m[1]} ${m[2]} UTC'`;
  }
  if (value === null) return "NULL";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new ConnectorError(`the value for {${name}} is not a finite number`);
    return String(value);
  }
  if (CONTROL.test(value)) throw new ConnectorError(`the value for {${name}} contains a control character; refused`);
  return `'${value.replaceAll("'", "''")}'`;
}
