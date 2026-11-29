// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { checkParams, dayStart, DEFAULT_PARAMS, dtOf, iso, MAX_LAKE_BYTES, PARAM_LIMITS, TINY_PARAMS } from "../../src/synth/params";

test("the defaults, the tiny parameters and the limits are the values of the slice", () => {
  expect(DEFAULT_PARAMS).toEqual({ seed: 15, start: "2026-10-01", days: 30, users: 200, hosts: 300, sites: 3, volume: 1, scale: 50000 });
  expect(TINY_PARAMS).toEqual({ seed: 15, start: "2026-10-01", days: 4, users: 12, hosts: 16, sites: 2, volume: 0.05, scale: 50000 });
  expect(PARAM_LIMITS).toEqual({ days: [3, 90], users: [8, 2000], hosts: [8, 3000], sites: [2, 8], volume: [0.01, 4], scale: [1, 1000000] });
  expect(MAX_LAKE_BYTES).toBe(2_000_000_000);
});

test("checkParams fills the defaults and refuses, each with its sentence", () => {
  expect(checkParams({})).toEqual(DEFAULT_PARAMS);
  expect(checkParams({ days: 4, seed: 0 })).toEqual({ ...DEFAULT_PARAMS, days: 4, seed: 0 });
  expect(checkParams(TINY_PARAMS)).toEqual(TINY_PARAMS);
  expect(checkParams({ days: 3, users: 2000, hosts: 3000, sites: 8, volume: 4, scale: 1 })).not.toBeTypeOf("string");
  expect(checkParams({ days: 2 })).toBe("days must be a whole number from 3 to 90, not 2");
  expect(checkParams({ days: 91 })).toBe("days must be a whole number from 3 to 90, not 91");
  expect(checkParams({ users: 7 })).toBe("users must be a whole number from 8 to 2000, not 7");
  expect(checkParams({ sites: 9 })).toBe("sites must be a whole number from 2 to 8, not 9");
  expect(checkParams({ volume: 0 })).toBe("volume must be a number from 0.01 to 4, not 0");
  expect(checkParams({ scale: 0 })).toBe("scale must be a whole number from 1 to 1000000, not 0");
  expect(checkParams({ seed: -1 })).toBe("seed must be a whole number of zero or more, not -1");
  expect(checkParams({ seed: 1.5 })).toBe("seed must be a whole number of zero or more, not 1.5");
  expect(checkParams({ start: "2026-02-30" })).toBe('start must be a real day written YYYY-MM-DD, not "2026-02-30"');
  expect(checkParams({ start: "2026-2-3" })).toBe('start must be a real day written YYYY-MM-DD, not "2026-2-3"');
  expect(checkParams({ colour: 1 } as never)).toBe("colour is not a parameter (seed, start, days, users, hosts, sites, volume, scale)");
  expect(checkParams({ days: 3.5 })).toBe("days must be a whole number from 3 to 90, not 3.5");
  expect(checkParams({ volume: "1" } as never)).toBe('volume must be a number from 0.01 to 4, not "1"');
});

test("dayStart, dtOf and iso read days and times in UTC", () => {
  expect(dayStart(TINY_PARAMS, 0)).toBe(Date.UTC(2026, 9, 1));
  expect(dayStart(TINY_PARAMS, 3)).toBe(Date.UTC(2026, 9, 4));
  expect(dtOf(dayStart(TINY_PARAMS, 1) + 86_399_999)).toBe("2026-10-02");
  expect(iso(dayStart(TINY_PARAMS, 2) + 3_723_004)).toBe("2026-10-03T01:02:03.004Z");
});

test("layout: stack is kept, generic is dropped so nothing written changes, anything else refused with its sentence", async () => {
  const { LAYOUTS, layoutOf } = await import("../../src/synth/params");
  expect([...LAYOUTS]).toEqual(["generic", "stack"]);
  expect(checkParams({ layout: "stack" } as never)).toEqual({ ...DEFAULT_PARAMS, layout: "stack" });
  const generic = checkParams({ ...TINY_PARAMS, layout: "generic" } as never);
  expect(generic).toEqual(TINY_PARAMS);
  expect(Object.keys(generic as object)).toEqual(Object.keys(TINY_PARAMS));
  expect(checkParams({ layout: "x" } as never)).toBe('layout must be one of generic, stack, not "x"');
  expect(checkParams({ layout: 3 } as never)).toBe("layout must be one of generic, stack, not 3");
  expect(checkParams({ layout: null } as never)).toBe("layout must be one of generic, stack, not null");
  expect(layoutOf(TINY_PARAMS)).toBe("generic");
  expect(layoutOf({ ...TINY_PARAMS, layout: "stack" } as never)).toBe("stack");
  // the v0.5.0 sentence for an unknown key is unchanged
  expect(checkParams({ colour: 1 } as never)).toBe("colour is not a parameter (seed, start, days, users, hosts, sites, volume, scale)");
});
