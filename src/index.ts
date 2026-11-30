// SPDX-License-Identifier: Apache-2.0
// The library's public surface. Nothing in src imports this file: it only gathers what the folders export.
export { VERSION } from "./version";

export { Registry, PIVOT_TRUSTED_ONLY, TRUSTED_ONLY_KINDS } from "./catalogue/registry";
export type { RootConfig } from "./catalogue/roots";
export type { ColumnNotes, ExtractRule, FieldManifest, InventoryManifest, LoadedManifest, ObservableType, PivotManifest, PlaybookManifest, Problem, QualityKind, QualityNote, SourceManifest, TableManifest, EndpointManifest } from "./catalogue/registry";
export { Observables } from "./catalogue/observables";
export { compileExtract, inheritNotes, MAX_EXTRACT_CELL, MAX_EXTRACT_PATTERN, MAX_EXTRACT_RULES, MAX_EXTRACT_VALUES, MAX_REVEALS, QUALITY_KINDS, QUALITY_UNITS } from "./catalogue/manifests";
export { catalogueOf } from "./catalogue/views";
export type { AdapterIn, AdapterOut, AdapterView, Catalogue, FieldView, InventoryView, PivotView, PlaybookView } from "./catalogue/views";

export * from "./guard/sqlguard";

export { ConnectorPool, makeConnector } from "./connectors";
export type { Bound, Connector, ConnectorContext, IssuedQuery, QueryOutcome, QueryRequest } from "./connectors";
export type { PlanDeps } from "./connectors/deps";
export { Secrets } from "./secrets";

export { planRoutes, enumerate, routeProof, DEFAULT_SEARCH } from "./plan/search";
export type { Goal, Start, PlanInput, PlannedRoute, RoutePlan, GoalRoutes, RouteProof, SearchLimits } from "./plan/search";
export { cheapestSeeker, SEEKERS, DEFAULT_LIMITS } from "./plan/seeker";
export type { Hop, Route, SeekLimits, Seeker } from "./plan/seeker";
export { checkWindow, overlaps } from "./plan/window";
export { checkBound, rowsHash, renderPivot, prepare } from "./plan/render";
export type { RenderInput, Rendered } from "./plan/render";
export { bindPivot, yielded, PivotError } from "./plan/pivots";
export { emptyMeans, readingOf } from "./plan/proof";
export { extractObservables, observe, readTime } from "./plan/observe";
export type { Extracted } from "./plan/observe";
export { explore, reachOf, EXPLORE_DEFAULTS, EXPLORE_CAPS } from "./plan/explore";
export type { ExploreGoal, ExploreHop, ExploreInput, ExploreLimits, ExplorePlan, ExplorePlaybook, ExploreRoute, ExploreSort, ExploreStart, ReachedType } from "./plan/explore";
export { followRoute, followRoutes } from "./plan/follow";
export type { HopRun } from "./plan/follow";

export { runLogged } from "./run/run";
export type { RunDeps, RunInput, RunResult, Spent } from "./run/run";
export { RunLog } from "./run/log";
export { verifyLog } from "./run/verify";
export type { VerifyReport } from "./run/verify";
export { ResultStore } from "./run/results";

export { proposeGoals } from "./goals/goals";
export { chatModel } from "./goals/model";
export type { GoalModel, ModelConfig } from "./goals/model";

export { loadConfig } from "./service/config";
export type { PivotConfig } from "./service/config";
export { startService } from "./service/app";
export type { Service } from "./service/app";

export { buildSynth, SynthRefused } from "./synth/build";
export type { SynthBuild } from "./synth/build";
export { checkParams, DEFAULT_PARAMS, LAYOUTS, layoutOf, TINY_PARAMS } from "./synth/params";
export type { Layout, SynthParams } from "./synth/params";
export { readGroundTruth, LIKELIHOOD_TERMS } from "./synth/truth";
export type { GroundTruth, PublicTask } from "./synth/truth";
export { SYNTH_CATALOGUE, SYNTH_CATALOGUE_STACK, SYNTH_STORYLINES, SYNTH_STORYLINES_STACK } from "./synth/paths";
export { GROUP_HOURS, groupQueue, ITEM_ALERTS_MAX, itemTask, QUEUE_ITEMS_MAX, QUEUE_LEVEL, queueEntity } from "./synth/stack/queue";
export type { QueueAlert, QueueEntity, QueueItem } from "./synth/stack/queue";

export * from "./types";
