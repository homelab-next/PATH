// SPDX-License-Identifier: Apache-2.0
import type { Observables } from "../catalogue/observables";
import type { Registry } from "../catalogue/registry";
import type { ConnectorPool } from "./index";

/** What planning and running need from the outside: the loaded catalogue, the connectors, and the observable kinds. */
export interface PlanDeps { registry: Registry; pool: ConnectorPool; observables: Observables }
