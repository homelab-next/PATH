// SPDX-License-Identifier: Apache-2.0
/**
 * YAML read with its work bounded. Bun.YAML.parse answers an alias (`*a`) or a merge key (`<<: *a`) with the very array or object the
 * anchor made, so a few hundred bytes can describe a tree that is billions of nodes when walked. This reads the text, then walks the
 * result once with a visited set and refuses it at the first object reached twice, at the node limit, or at the depth limit; so what
 * is returned is a plain tree whose walk costs no more than its size, and a later canonical() or schema check cannot be multiplied.
 * The size limit holds for plain input too.
 */
export const YAML_MAX_BYTES = 1_048_576;
export const YAML_MAX_NODES = 100_000;
export const YAML_MAX_DEPTH = 64;

export class YamlLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "YamlLimitError";
  }
}

export type YamlLimits = { maxBytes?: number; maxNodes?: number; maxDepth?: number };

/** Walks a parsed value once; throws YamlLimitError for a shared object, too many nodes or too deep a tree. */
export function checkYamlTree(value: unknown, limits: YamlLimits = {}): void {
  const maxNodes = limits.maxNodes ?? YAML_MAX_NODES;
  const maxDepth = limits.maxDepth ?? YAML_MAX_DEPTH;
  const seen = new Set<object>();
  let nodes = 0;
  const stack: Array<[unknown, number]> = [[value, 0]];
  while (stack.length > 0) {
    const [v, depth] = stack.pop()!;
    if (++nodes > maxNodes) throw new YamlLimitError(`more than ${maxNodes} values; refused`);
    if (typeof v !== "object" || v === null) continue;
    if (depth > maxDepth) throw new YamlLimitError(`nested deeper than ${maxDepth} levels; refused`);
    if (seen.has(v)) throw new YamlLimitError("an alias or merge key reuses a value (anchors and aliases are not read); refused");
    seen.add(v);
    for (const child of Array.isArray(v) ? v : Object.values(v)) stack.push([child, depth + 1]);
  }
}

/** Bun.YAML.parse of `text`, refused with YamlLimitError over the size, node or depth limit or for an alias that reuses a collection. A parse error is thrown as the parser gives it. */
export function parseYamlBounded(text: string, limits: YamlLimits = {}): unknown {
  const maxBytes = limits.maxBytes ?? YAML_MAX_BYTES;
  if (text.length > maxBytes || Buffer.byteLength(text, "utf8") > maxBytes) throw new YamlLimitError(`more than ${maxBytes} bytes of YAML; refused`);
  const parsed: unknown = Bun.YAML.parse(text);
  checkYamlTree(parsed, limits);
  return parsed;
}
