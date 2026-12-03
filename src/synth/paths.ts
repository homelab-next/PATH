// SPDX-License-Identifier: Apache-2.0
// Where the package keeps the synthetic company's catalogue and storylines.
import { join } from "node:path";

/** <package>/synth/catalogue: the root a build copies, before the mess's quality notes are added. */
export const SYNTH_CATALOGUE: string = join(import.meta.dir, "..", "..", "synth", "catalogue");
/** <package>/synth/storylines: the storylines a build places, one YAML manifest each. */
export const SYNTH_STORYLINES: string = join(import.meta.dir, "..", "..", "synth", "storylines");
/** <package>/synth/catalogue-stack: the stack layout's root, which a stack build copies in place of the generic one. */
export const SYNTH_CATALOGUE_STACK: string = join(import.meta.dir, "..", "..", "synth", "catalogue-stack");
/** <package>/synth/storylines-stack: the stack layout's storylines, one YAML manifest each. */
export const SYNTH_STORYLINES_STACK: string = join(import.meta.dir, "..", "..", "synth", "storylines-stack");
/** <package>/synth/catalogue-stack-org: the sources, types and pivots an org build copies over the stack catalogue's (the HR, helpdesk, entitlement and unit-asset sources, all modelled). */
export const SYNTH_CATALOGUE_STACK_ORG: string = join(import.meta.dir, "..", "..", "synth", "catalogue-stack-org");
/** <package>/synth/storylines-stack-org: the storylines an org build places beside the stack's, one YAML manifest each. */
export const SYNTH_STORYLINES_STACK_ORG: string = join(import.meta.dir, "..", "..", "synth", "storylines-stack-org");
/** <package>/synth/catalogue-stack-org-insider: the four modelled sources an insider build (org only) copies over the org catalogue's. */
export const SYNTH_CATALOGUE_STACK_ORG_INSIDER: string = join(import.meta.dir, "..", "..", "synth", "catalogue-stack-org-insider");
/** <package>/synth/storylines-stack-org-insider: the storylines an insider build (org only) places after the org folder's, one YAML manifest each. */
export const SYNTH_STORYLINES_STACK_ORG_INSIDER: string = join(import.meta.dir, "..", "..", "synth", "storylines-stack-org-insider");
/** <package>/synth/catalogue-stack-org-evidence: the three modelled sources an evidence build (org only) copies over the org catalogue's. */
export const SYNTH_CATALOGUE_STACK_ORG_EVIDENCE: string = join(import.meta.dir, "..", "..", "synth", "catalogue-stack-org-evidence");
/** <package>/synth/storylines-stack-org-evidence: the storylines an evidence build (org only) places after the org folder's, one YAML manifest each. */
export const SYNTH_STORYLINES_STACK_ORG_EVIDENCE: string = join(import.meta.dir, "..", "..", "synth", "storylines-stack-org-evidence");
/** <package>/synth/storylines-stack-org-evidence-insider: the evidence storylines that need the insider tables (a badge), placed only when the build has insider too. */
export const SYNTH_STORYLINES_STACK_ORG_EVIDENCE_INSIDER: string = join(import.meta.dir, "..", "..", "synth", "storylines-stack-org-evidence-insider");
/** <package>/synth/catalogue-stack-effects: the modelled response-actions source and its pivot an effects build copies over the stack catalogue's. */
export const SYNTH_CATALOGUE_STACK_EFFECTS: string = join(import.meta.dir, "..", "..", "synth", "catalogue-stack-effects");
/** <package>/synth/storylines-stack-effects: the storylines an effects build places beside the stack's, one YAML manifest each. */
export const SYNTH_STORYLINES_STACK_EFFECTS: string = join(import.meta.dir, "..", "..", "synth", "storylines-stack-effects");
/** <package>/synth/catalogue-stack-cti: the two modelled open-source sources, their types and pivots a cti build copies over the stack catalogue's. */
export const SYNTH_CATALOGUE_STACK_CTI: string = join(import.meta.dir, "..", "..", "synth", "catalogue-stack-cti");
