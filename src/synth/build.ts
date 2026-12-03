// SPDX-License-Identifier: Apache-2.0
// One call builds a synthetic company in a folder: the lake, a root over it (the catalogue with the mess's quality notes)
// and, beside the root and never inside it, the ground truth of every storyline placed, of each week's source health, and what the mess did.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Registry } from "../catalogue/registry";
import { makeCompany } from "./company";
import { sourceHealthTruths } from "./health";
import { buildCti, type CtiData } from "./cti/intel";
import { CTI_MEMBERS } from "./cti/link";
import { CTI_TABLE_NAMES } from "./cti/tables";
import { writeEffectTable, type EffectBeat, type EffectTable } from "./effects/table";
import { effectsRefusal } from "./effects/limits";
import { buildLake, EffectTagError } from "./lake";
import { makeMess, type DropRule, type MessNote } from "./mess";
import { checkParams, layoutOf, MAX_LAKE_BYTES, type Layout, type SynthParams } from "./params";
import { evidenceRefusal } from "./evidence/limits";
import { insiderRefusal } from "./insider/limits";
import { orgRefusal } from "./org/limits";
import { populationItems, routingItems, variantItems } from "./org/routing";
import { readOrgTruth, type OrgTruth } from "./org/truth";
import { SYNTH_CATALOGUE, SYNTH_CATALOGUE_STACK, SYNTH_CATALOGUE_STACK_ORG, SYNTH_CATALOGUE_STACK_ORG_EVIDENCE, SYNTH_CATALOGUE_STACK_CTI, SYNTH_CATALOGUE_STACK_EFFECTS, SYNTH_CATALOGUE_STACK_ORG_INSIDER, SYNTH_STORYLINES, SYNTH_STORYLINES_STACK_EFFECTS, SYNTH_STORYLINES_STACK, SYNTH_STORYLINES_STACK_ORG, SYNTH_STORYLINES_STACK_ORG_EVIDENCE, SYNTH_STORYLINES_STACK_ORG_EVIDENCE_INSIDER, SYNTH_STORYLINES_STACK_ORG_INSIDER } from "./paths";
import { loadStorylines, placeStorylines, StorylineError, type Storyline } from "./storyline";
import { changeNumbering } from "./stack/itsm";
import { leaveOutQueue } from "./stack/queue-noise";
import { clearPatching, originMap, triageQueue } from "./stack/triage";
import { EFFECTS_LIMITS } from "./effects/limits";
import { projectedBytes, type Row, type TableSpec } from "./tables";
import { readGroundTruth, type PublicTask } from "./truth";

export interface SynthBuild {
  dir: string; lake: string; root: string; truth: string; params: SynthParams; digest: string;
  storylines: { id: string; title: string; malicious: boolean; case_type: string }[];
  left_out: { id: string; why: string }[];
  tables: { name: string; rows: number; bytes: number }[];
  tasks: PublicTask[];
}

export class SynthRefused extends Error {
  constructor(message: string) { super(message); this.name = "SynthRefused"; }
}

/** The note or inventory that declares each drop rule, by layout: a storyline that leaves its rows to the rule must name it in its truth. */
const DECLARED_BY: Record<Layout, Record<DropRule, string>> = {
  generic: { gap: "proxy-gap", coverage: "flows-site-coverage", dns_guest: "dns-guest" },
  stack: { gap: "sensor-gap", coverage: "sensor-site-coverage", dns_guest: "zeek-dns-guest" },
};
/** The catalogue and the storylines a build of each layout reads unless its options name others. */
const FOLDERS: Record<Layout, { catalogue: string; storylines: string }> = {
  generic: { catalogue: SYNTH_CATALOGUE, storylines: SYNTH_STORYLINES },
  stack: { catalogue: SYNTH_CATALOGUE_STACK, storylines: SYNTH_STORYLINES_STACK },
};

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Every regular file under a folder, relative, sorted with `<`; a link or anything else that is not a file or a folder is refused. */
function catalogueFiles(dir: string, at = ""): string[] {
  const out: string[] = [];
  for (const n of readdirSync(join(dir, at)).sort(byString)) {
    const rel = at === "" ? n : join(at, n);
    const st = lstatSync(join(dir, rel));
    if (st.isSymbolicLink()) throw new SynthRefused(`the catalogue holds a link (${rel}); a root is copied from regular files only`);
    if (st.isDirectory()) out.push(...catalogueFiles(dir, rel));
    else if (st.isFile()) out.push(rel);
    else throw new SynthRefused(`the catalogue holds ${rel}, which is not a regular file`);
  }
  return out;
}

/** A note as the root's source manifest holds it: the mess's note without its source, the amount and unit only when it has them. */
const asManifest = (n: MessNote): Record<string, string | number | null> =>
  ({ id: n.id, text: n.text, from: n.from, to: n.to, kind: n.kind, ...(n.amount === undefined ? {} : { amount: n.amount, unit: n.unit! }) });
/** A note as mess.json holds it: what it held before notes had kinds, so the file is unchanged. */
const asRecorded = (n: MessNote): Record<string, string | null> => ({ source: n.source, id: n.id, text: n.text, from: n.from, to: n.to });
const flow = (n: MessNote): string => `{ ${Object.entries(asManifest(n)).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(", ")} }`;

/** Appends a source's quality notes as one more key, then parses the file again to check it says what was meant. */
function appendNotes(file: string, rel: string, notes: MessNote[]): void {
  const before = readFileSync(file, "utf8");
  const parsed = Bun.YAML.parse(before) as Record<string, unknown>;
  if (Object.hasOwn(parsed, "quality_notes")) throw new SynthRefused(`${rel} already has quality_notes; the build adds them`);
  const text = `${before.endsWith("\n") ? before : `${before}\n`}quality_notes:\n${notes.map((n) => `  - ${flow(n)}\n`).join("")}`;
  writeFileSync(file, text);
  const again = Bun.YAML.parse(text) as Record<string, unknown>;
  const want = { ...parsed, quality_notes: notes.map(asManifest) };
  if (JSON.stringify(again) !== JSON.stringify(want)) throw new Error(`${rel}: the quality notes did not read back as written`);
}

/**
 * Builds a synthetic company of the parameters' layout (generic unless `layout: "stack"`) in `dir`, from that layout's catalogue and
 * storylines unless `opts` name others: <dir>/lake.sqlite, <dir>/root (the catalogue, each source with the mess's quality notes appended),
 * <dir>/truth/<storyline>.json, <dir>/truth/source-health-<k>.json (one per week, from the mess's record) and <dir>/truth/mess.json;
 * a stack build also <dir>/truth/triage/<item>.json (one per queue item) and <dir>/truth/triage/queue.json. Throws SynthRefused, writing nothing, for parameters checkParams refuses, a size over
 * MAX_LAKE_BYTES, a queue of more than QUEUE_ITEMS_MAX items, or a folder that exists and is not empty. What it made is removed if it fails part-way.
 * `queue: false` is a test seam only: a stack lake built without the queue's background lines, top-up, covering changes and
 * triage truths (as v0.6.2 built it).
 */
export function buildSynth(dir: string, params: Partial<Omit<SynthParams, "layout" | "org" | "variants" | "insider" | "evidence" | "hardened" | "effects" | "cti">> & { layout?: Layout; org?: boolean; variants?: number; insider?: boolean; evidence?: boolean; hardened?: boolean; effects?: boolean; cti?: boolean } = {}, opts: { storylines?: string; catalogue?: string; only?: string[]; queue?: false } = {}): SynthBuild {
  const p = checkParams(params);
  if (typeof p === "string") throw new SynthRefused(p);
  const orgRefused = orgRefusal(p);
  if (orgRefused !== null) throw new SynthRefused(orgRefused);
  const insiderRefused = insiderRefusal(p);
  if (insiderRefused !== null) throw new SynthRefused(insiderRefused);
  const evidenceRefused = evidenceRefusal(p);
  if (evidenceRefused !== null) throw new SynthRefused(evidenceRefused);
  const projected = projectedBytes(p);
  if (projected > MAX_LAKE_BYTES) throw new SynthRefused(`the lake is projected at ${projected} bytes, over the limit of ${MAX_LAKE_BYTES}; take fewer days, hosts, users or less volume`);
  const effectsRefused = effectsRefusal(p, projected);
  if (effectsRefused !== null) throw new SynthRefused(effectsRefused);
  const effects = p.effects === true;
  const existed = existsSync(dir);
  if (existed) {
    if (!lstatSync(dir).isDirectory()) throw new SynthRefused(`${dir} is not a folder`);
    if (readdirSync(dir).length > 0) throw new SynthRefused(`${dir} is not empty; a synthetic company is built only in an empty or new folder`);
  }

  const layout = layoutOf(p);
  const catalogue = opts.catalogue ?? FOLDERS[layout].catalogue;
  // an org build copies the org overlay over the stack catalogue's files (its own file names, so none is replaced)
  const from = new Map<string, string>(catalogueFiles(catalogue).map((rel) => [rel, catalogue]));
  if (p.org === true) for (const rel of catalogueFiles(SYNTH_CATALOGUE_STACK_ORG)) from.set(rel, SYNTH_CATALOGUE_STACK_ORG);
  // an insider build (org only) also copies the four modelled person-level sources
  if (p.insider === true) for (const rel of catalogueFiles(SYNTH_CATALOGUE_STACK_ORG_INSIDER)) from.set(rel, SYNTH_CATALOGUE_STACK_ORG_INSIDER);
  // an evidence build (org only) also copies the three modelled exhibit sources
  if (p.evidence === true) for (const rel of catalogueFiles(SYNTH_CATALOGUE_STACK_ORG_EVIDENCE)) from.set(rel, SYNTH_CATALOGUE_STACK_ORG_EVIDENCE);
  // an effects build (stack only) also copies the modelled response-actions source and its pivot
  if (effects) for (const rel of catalogueFiles(SYNTH_CATALOGUE_STACK_EFFECTS)) from.set(rel, SYNTH_CATALOGUE_STACK_EFFECTS);
  // a cti build (stack only) also copies the two open-source sources, their types and pivots
  if (p.cti === true) for (const rel of catalogueFiles(SYNTH_CATALOGUE_STACK_CTI)) from.set(rel, SYNTH_CATALOGUE_STACK_CTI);
  const copies = [...from.keys()].sort(byString);
  let stories: Storyline[];
  try {
    stories = loadStorylines(opts.storylines ?? FOLDERS[layout].storylines, layout, false, false, false, effects);
    // an org build also places the org folder's storylines (their ids are checked against the stack's: two with one id is refused)
    // an effects build also places the effects folder's storylines (their ids are checked against the others')
    if (effects && opts.storylines === undefined) {
      const more = loadStorylines(SYNTH_STORYLINES_STACK_EFFECTS, layout, false, false, false, true);
      const have = new Set(stories.map((x) => x.id));
      for (const x of more) if (have.has(x.id)) throw new StorylineError(`storyline ${x.id}: two storylines have this id`);
      stories = [...stories, ...more];
    }
    if (p.org === true && opts.storylines === undefined) {
      const more = loadStorylines(SYNTH_STORYLINES_STACK_ORG, layout, true);
      const have = new Set(stories.map((x) => x.id));
      for (const x of more) if (have.has(x.id)) throw new StorylineError(`storyline ${x.id}: two storylines have this id`);
      stories = [...stories, ...more];
      // an insider build also places the insider folder's (their ids are checked likewise)
      if (p.insider === true) {
        const insiders = loadStorylines(SYNTH_STORYLINES_STACK_ORG_INSIDER, layout, true, true);
        const taken = new Set(stories.map((x) => x.id));
        for (const x of insiders) if (taken.has(x.id)) throw new StorylineError(`storyline ${x.id}: two storylines have this id`);
        stories = [...stories, ...insiders];
      }
      // an evidence build also places the evidence folder's (and, with insider too, the one that needs a badge)
      if (p.evidence === true) {
        const evidence = [...loadStorylines(SYNTH_STORYLINES_STACK_ORG_EVIDENCE, layout, true, false, true), ...(p.insider === true ? loadStorylines(SYNTH_STORYLINES_STACK_ORG_EVIDENCE_INSIDER, layout, true, true, true) : [])];
        const taken = new Set(stories.map((x) => x.id));
        for (const x of evidence) if (taken.has(x.id)) throw new StorylineError(`storyline ${x.id}: two storylines have this id`);
        stories = [...stories, ...evidence];
      }
    }
  } catch (e) {
    if (e instanceof StorylineError) throw new SynthRefused(e.message);
    throw e;
  }
  if (opts.only !== undefined) {
    const known = new Set(stories.map((s) => s.id));
    const unknown = opts.only.filter((id) => !known.has(id));
    if (unknown.length > 0) throw new SynthRefused(`no storyline has the id ${unknown.join(", ")} (there are ${[...known].join(", ")})`);
    const only = new Set(opts.only);
    stories = stories.filter((s) => only.has(s.id));
  }
  for (const s of stories) {
    for (const rule of s.mess) {
      const note = DECLARED_BY[layout][rule];
      const said = [s.truth.summary, ...s.truth.findings.map((f) => f.claim)].some((t) => t.includes(note));
      if (!said) throw new SynthRefused(`storyline ${s.id} leaves its rows to the mess's ${rule} rule, so its truth must name ${note}, and it does not`);
    }
  }

  const lake = join(dir, "lake.sqlite"), root = join(dir, "root"), truth = join(dir, "truth");
  mkdirSync(dir, { recursive: true });
  try {
    const company = makeCompany(p);
    if (opts.queue === false) leaveOutQueue(company);
    let placed: ReturnType<typeof placeStorylines>;
    try { placed = placeStorylines(stories, company); } catch (e) {
      if (e instanceof StorylineError) throw new SynthRefused(e.message);
      throw e;
    }
    // a cti build: the open-source reporting is made from the placement, and needs all three linked storylines in it
    let cti: CtiData | null = null;
    if (p.cti === true) {
      const missing = CTI_MEMBERS.filter((id) => !placed.placed.some((x) => x.id === id));
      if (missing.length > 0) throw new SynthRefused(`a cti build links the storylines ${CTI_MEMBERS.join(", ")}, and ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not placed; take more days, or drop the choice of storylines`);
      cti = buildCti(company, placed.placed);
    }
    let mess: ReturnType<typeof makeMess>;
    try { mess = makeMess(company, { keep: placed.keep, hosts: placed.hosts, held: placed.held }); } catch (e) {
      // the placements (storylines times variants) leave the mess no room: a refusal with advice, nothing written
      if (e instanceof Error && e.message.startsWith("the stack mess cannot place")) throw new SynthRefused(`${e.message}; take more days, or fewer variants or storylines`);
      throw e;
    }
    // the stack's queue: where each queue-level archive row came from, kept while the rows are placed (never a column of the lake)
    const queued = layout === "stack" && opts.queue !== false;
    const origins = queued ? originMap(company, placed.placed) : null;
    // no night's patching covers an alert the queue calls false or true (the covering-change rule), then the change numbers run over the period, the storylines' changes and the background's alike
    const clear = origins === null ? [] : [clearPatching(company, placed.placed, origins)];
    const numbers = layout === "stack" ? [changeNumbering(company, [placed.source], [placed.quiet, ...clear])] : [];
    let built: ReturnType<typeof buildLake>;
    try { built = buildLake(lake, company, { sources: [placed.source, ...(cti === null ? [] : [{ name: "open-source", rows: (table: TableSpec, day: number): Row[] => (day === 0 && CTI_TABLE_NAMES.has(table.name) ? cti!.rows[table.name as keyof CtiData["rows"]].map((row) => ({ ...row })) : []) }])], transforms: [placed.quiet, ...clear, ...numbers, ...placed.org, ...mess.transforms], ...(effects ? { tags: placed.tags } : {}) }); } catch (e) {
      if (e instanceof EffectTagError) throw new SynthRefused(e.message);
      throw e;
    }
    const triage = origins === null ? null : triageQueue(lake, company, placed.placed, origins);
    if (typeof triage === "string") throw new SynthRefused(triage);

    for (const rel of copies) {
      mkdirSync(join(root, rel, ".."), { recursive: true });
      writeFileSync(join(root, rel), readFileSync(join(from.get(rel)!, rel)));
    }
    const sourceFile = new Map<string, string>();
    for (const rel of copies) {
      if (!/\.ya?ml$/.test(rel)) continue;
      let m: unknown;
      try { m = Bun.YAML.parse(readFileSync(join(root, rel), "utf8")); } catch { continue; }
      const x = m as Record<string, unknown> | null;
      if (x !== null && typeof x === "object" && x.kind === "source" && typeof x.id === "string") sourceFile.set(x.id, rel);
    }
    const bySource = new Map<string, MessNote[]>();
    for (const n of mess.notes) bySource.set(n.source, [...(bySource.get(n.source) ?? []), n]);
    for (const [source, notes] of [...bySource].sort((x, y) => byString(x[0], y[0]))) {
      const rel = sourceFile.get(source);
      if (rel === undefined) throw new SynthRefused(`the catalogue has no source ${source} to carry the note ${notes[0]!.id}`);
      appendNotes(join(root, rel), rel, notes);
    }
    const registry = Registry.load([{ path: root, trusted: true, credentials: [] }]);
    if (registry.problems.length > 0) {
      throw new SynthRefused(`the root does not load: ${registry.problems.map((x) => `${x.path}: ${x.error}`).join("; ")}`);
    }

    mkdirSync(truth);
    for (const pl of placed.placed) {
      const bytes = new TextEncoder().encode(`${JSON.stringify(pl.truth, null, 2)}\n`);
      if (readGroundTruth(bytes) === null) throw new Error(`the ground truth of ${pl.id} does not read back`);
      writeFileSync(join(truth, `${pl.id}.json`), bytes);
    }
    const health = sourceHealthTruths(company, mess.record);
    for (const t of health) {
      const bytes = new TextEncoder().encode(`${JSON.stringify(t, null, 2)}\n`);
      if (readGroundTruth(bytes) === null) throw new Error(`the source-health truth ${t.storyline} does not read back`);
      writeFileSync(join(truth, `${t.storyline}.json`), bytes);
    }
    for (const t of cti?.truths ?? []) {
      const bytes = new TextEncoder().encode(`${JSON.stringify(t, null, 2)}\n`);
      if (readGroundTruth(bytes) === null) throw new Error(`the rollup truth ${t.storyline} does not read back`);
      writeFileSync(join(truth, `${t.storyline}.json`), bytes);
    }
    writeFileSync(join(truth, "mess.json"), `${JSON.stringify({ notes: mess.notes.map(asRecorded), record: mess.record }, null, 2)}\n`);
    if (triage !== null) {
      // the queue's truths in a subfolder, so a reader of truth/*.json sees what v0.6.2 wrote
      const dir = join(truth, "triage");
      mkdirSync(dir);
      for (const t of triage.truths) {
        const bytes = new TextEncoder().encode(`${JSON.stringify(t, null, 2)}\n`);
        if (readGroundTruth(bytes) === null) throw new Error(`the triage truth ${t.storyline} does not read back`);
        writeFileSync(join(dir, `${t.storyline}.json`), bytes);
      }
      writeFileSync(join(dir, "queue.json"), `${JSON.stringify(triage.index, null, 2)}\n`);
    }

    if (effects) {
      // the effect table, truth-side: which rows belong to which beat, what stops it; beats numbered b1.. in the placements' label order, then the manifest's
      const beats: EffectBeat[] = [];
      const ids = new Map<string, string>();
      const label = [...placed.placed].filter((x) => x.beats !== undefined).sort((a, b) => byString(a.id, b.id));
      for (const pl of label) for (const b of pl.beats!) ids.set(`${pl.id}/${b.name}`, `b${ids.size + 1}`);
      for (const pl of label) {
        for (const b of pl.beats!) {
          const rows = built.tagged.filter((x) => x.tag === `${pl.id}/${b.name}`).sort((x, y) => byString(x.table, y.table) || x.rowid - y.rowid).map((x) => ({ table: x.table, rowid: x.rowid, ts: x.ts }));
          if (rows.length > EFFECTS_LIMITS.rows_per_beat) throw new SynthRefused(`storyline ${pl.id}: beat ${b.name} holds ${rows.length} rows, more than ${EFFECTS_LIMITS.rows_per_beat}`);
          beats.push({ id: ids.get(`${pl.id}/${b.name}`)!, storyline: pl.id, role: b.role, stops: b.stops, revealed_by: b.revealed_by === null ? null : ids.get(`${pl.id}/${b.revealed_by}`)!, rows });
        }
      }
      const table: EffectTable = { format: 1, lake_digest: built.digest, beats };
      let bytes: Uint8Array;
      try { bytes = writeEffectTable(table); } catch (e) { throw new SynthRefused(`the effect table is refused: ${(e as Error).message}`); }
      writeFileSync(join(truth, "effects.json"), bytes);
    }

    if (p.org === true) {
      // the org truths in their own subfolder, empty until storylines and loops fill them; each read back as written
      const orgDir = join(truth, "org");
      mkdirSync(orgDir);
      const files: OrgTruth[] = [
        { format: 1, kind: "routing", items: triage === null ? [] : routingItems(company, triage.index.items, triage.truths, placed.placed) },
        { format: 1, kind: "populations", items: populationItems(company, placed.placed) },
        { format: 1, kind: "variants", items: variantItems(company, placed.placed) },
      ];
      for (const file of files) {
        const bytes = new TextEncoder().encode(`${JSON.stringify(file, null, 2)}\n`);
        if (readOrgTruth(bytes) === null) throw new Error(`the org truth ${file.kind} does not read back`);
        writeFileSync(join(orgDir, `${file.kind}.json`), bytes);
      }
    }

    return {
      dir, lake, root, truth, params: p, digest: built.digest,
      storylines: placed.placed.map((x) => ({ id: x.id, title: x.storyline.title, malicious: x.storyline.malicious, case_type: x.storyline.case_type })),
      left_out: placed.left_out,
      tables: built.tables,
      tasks: [...placed.placed.map((x) => x.truth.task), ...health.map((t) => t.task), ...(cti?.truths ?? []).map((t) => t.task)],
    };
  } catch (e) {
    if (existed) for (const n of readdirSync(dir)) rmSync(join(dir, n), { recursive: true, force: true });
    else rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}
