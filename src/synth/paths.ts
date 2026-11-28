// SPDX-License-Identifier: Apache-2.0
// Where the package keeps the synthetic company's catalogue and storylines.
import { join } from "node:path";

/** <package>/synth/catalogue: the root a build copies, before the mess's quality notes are added. */
export const SYNTH_CATALOGUE: string = join(import.meta.dir, "..", "..", "synth", "catalogue");
/** <package>/synth/storylines: the storylines a build places, one YAML manifest each. */
export const SYNTH_STORYLINES: string = join(import.meta.dir, "..", "..", "synth", "storylines");
