// SPDX-License-Identifier: Apache-2.0
// The page's entry: loads the health and the catalogue, asks for a token when the service says it needs one, and puts the views together.
import { ApiError, makeApi, reasonText } from "./api";
import type { Api, Fetcher } from "./api";
import { makeH } from "./dom";
import { makeS } from "./svg";
import { Store } from "./store";
import { makeDetail } from "./views/detail";
import { makeGoals } from "./views/goals";
import { makeGraph } from "./views/graph";
import { makeRoutes } from "./views/routes";
import { makeStarts } from "./views/starts";

export interface App { store: Store; api: Api; destroy(): void }

/** Builds the page into `root`. The token, if one is needed, is typed in and kept only in the api's closure. */
export async function mount(doc: Document, root: HTMLElement, fetcher: Fetcher): Promise<App> {
  const h = makeH(doc);
  const s = makeS(doc);
  const store = new Store();
  const real = makeApi(fetcher);
  // any call the service answers with 401 asks for the token again
  const api: Api = { ...real };
  for (const name of ["health", "catalogue", "recognise", "routes", "explore", "render", "run", "planGoals"] as const) {
    const f = real[name] as (...a: unknown[]) => Promise<unknown>;
    (api as unknown as Record<string, unknown>)[name] = async (...a: unknown[]) => {
      try { return await f(...a); } catch (err) {
        if (err instanceof ApiError && err.status === 401) store.update({ needToken: true });
        throw err;
      }
    };
  }

  const gate = h("section", { class: "gate", hidden: true });
  const work = h("div", { class: "work" });
  root.append(h("main", null, h("h1", null, "pivot"), gate, work));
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
      const [health, catalogue] = await Promise.all([real.health(), real.catalogue()]);
      gate.hidden = true;
      if (loaded) return;
      loaded = true;
      store.update({ health, catalogue, needToken: false });
      if (health.problems > 0) work.append(h("p", { class: "error" }, `${health.problems} manifest ${health.problems === 1 ? "problem was" : "problems were"} found when the catalogue loaded.`));
      work.append(makeStarts(h, s, store, api), makeGoals(h, s, store, api), makeRoutes(h, s, store, api), makeGraph(h, s, store, api), makeDetail(h, s, store, api));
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
