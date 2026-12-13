# As a library

```ts
import { Registry, Observables, ConnectorPool, Secrets, planRoutes, explore, renderPivot, extractObservables } from "pivot";

const registry = Registry.load([{ path: "./sample", trusted: true, credentials: [] }]);
const observables = new Observables(registry.types());
const window = { from: null, to: null };

const plan = planRoutes(registry, observables, {
  starts: [{ type: "address", value: "192.0.2.10" }], goals: [{ kind: "inventory", inventory: "assets" }], window,
});
// types alone: the explorer's ranked routes, no value needed
const ranked = explore(registry, observables, { starts: [{ type: "address" }], goals: [{ kind: "type", type: "account" }], window, sort: "hops" });
const pool = new ConnectorPool({ secrets: new Secrets({}, null), observables });
const query = await renderPivot({ registry, pool, observables }, { pivot: "address_to_asset", value: "192.0.2.10", window });
pool.closeAll();
console.log(plan.goals[0]?.routes.length, ranked.routes[0]?.id, query.ok && query.text);

// typed values out of a free-text field, by the rules its notes carry
const message = registry.source("wifi")!.tables[0]!.columns.find((c) => c.name === "message")!;
const found = extractObservables(["message"], [["ws-17.example.net 3f:9a connected to ap-9. Connection Info: band=5GHz"]], { message: { extract: message.extract ?? [] } }, observables);
// [{ type: "asset", value: "ws-17.example.net", column: "message", rule: "device", row: 0 }, { type: "host", value: "ap-9", ... }]
```

Planning (`planRoutes` and `explore`) and rendering are pure: they contact nothing and write nothing. `followRoutes` takes an executor, so whoever calls decides custody; pivot's own is `runLogged` with `RunLog`. `pivot/web` is the browser-safe part (layout, DOM and SVG builders). Deep paths such as `pivot/guard/sqlguard` resolve too. A project can depend on a tag by git, for example `"pivot": "github:<owner>/PATH#v0.18.1"`.
