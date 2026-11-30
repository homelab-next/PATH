// SPDX-License-Identifier: Apache-2.0
// The page's entry: loads the health, the catalogue and the explorer graph, asks for a token when the service says it needs one, and puts the views together.
import { ApiError, makeApi, reasonText } from "./api";
import type { Api, Fetcher } from "./api";
import { makeH } from "./dom";
import { makeS } from "./svg";
import { Store } from "./store";
import { makeCanvas } from "./views/canvas";
import { makeFinalPlan } from "./views/finalplan";
import { makeNode } from "./views/node";
import { makePaths } from "./views/paths";
import { makeSetup } from "./views/setup";

export interface App { store: Store; api: Api; destroy(): void }

/** Builds the page into `root`. The token, if one is needed, is typed in and kept only in the api's closure. */
export async function mount(doc: Document, root: HTMLElement, fetcher: Fetcher): Promise<App> {
  const h = makeH(doc);
  const s = makeS(doc);
  const store = new Store();
  const real = makeApi(fetcher);
  // a call the page makes that the service answers with 401 asks for the token again; the page plans only, so it makes no other
  const api: Api = { ...real };
  for (const name of ["health", "catalogue", "graph", "exploreV2", "planGoals"] as const) {
    const f = real[name] as (...a: unknown[]) => Promise<unknown>;
    (api as unknown as Record<string, unknown>)[name] = async (...a: unknown[]) => {
      try { return await f(...a); } catch (err) {
        if (err instanceof ApiError && err.status === 401) store.update({ needToken: true });
        throw err;
      }
    };
  }

  const gate = h("section", { class: "gate", hidden: true });
  const work = h("div", { class: "explorer" });
  root.append(h("main", { class: "explorer-page" }, h("h1", null, "pivot"), gate, work));
  let loaded = false;

  const askToken = (message: string): void => {
    gate.hidden = false;
    while (gate.firstChild !== null) gate.removeChild(gate.firstChild);
    const input = h("input", { type: "password", name: "Token", placeholder: "token" }) as HTMLInputElement;
    const submit = (): void => {
      real.setToken(input.value);
      input.value = "";
      void load();
    };
    input.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") submit(); });
    gate.append(h("p", null, message), h("label", null, "Token "), input, " ", h("button", { type: "button", data: { action: "token" }, on: { click: submit } }, "Use token"));
  };

  async function load(): Promise<void> {
    try {
      const [health, catalogue, xgraph] = await Promise.all([real.health(), real.catalogue(), real.graph()]);
      gate.hidden = true;
      if (loaded) return;
      loaded = true;
      store.update({ health, catalogue, xgraph, xgraphError: null, needToken: false });
      if (health.problems > 0) work.append(h("p", { class: "error" }, `${health.problems} manifest ${health.problems === 1 ? "problem was" : "problems were"} found when the catalogue loaded.`));
      work.append(
        h("aside", { class: "setup", name: "Set up" }, makeSetup(h, s, store, api), makePaths(h, s, store, api), makeFinalPlan(h, s, store, api)),
        makeCanvas(h, s, store, api),
        h("aside", { class: "node", name: "Selected node" }, makeNode(h, s, store, api)));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) askToken("This service needs a token.");
      else {
        gate.hidden = false;
        while (gate.firstChild !== null) gate.removeChild(gate.firstChild);
        gate.append(h("p", { class: "error" }, `The service could not be reached or refused the page: ${reasonText(err)}`));
      }
    }
  }
  store.subscribe(() => { if (store.state.needToken && loaded) askToken("The service asked for a token."); });
  await load();
  return { store, api, destroy: () => store.close() };
}

if (typeof document !== "undefined") {
  const root = document.getElementById("app");
  if (root !== null) void mount(document, root, (url, init) => fetch(url, init));
}
