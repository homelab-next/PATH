// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { clear, fileLink, keepFocus, link, makeH, syncList, TAGS } from "../../src/web/dom";
import type { H, Props } from "../../src/web/dom";

let win: Window;
let h: H;
beforeEach(() => {
  win = new Window();
  h = makeH(win.document as unknown as Document);
});
afterEach(async () => { await win.happyDOM.close(); });

test("text with markup in it is shown as text", () => {
  const evil = `<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>`;
  const el = h("div", { title: evil }, evil);
  expect(el.children.length).toBe(0);
  expect(el.textContent).toBe(evil);
  expect(el.getAttribute("title")).toBe(evil);
  expect((win as unknown as { pwned?: number }).pwned).toBeUndefined();
});

test("h refuses a tag or a prop it does not know", () => {
  for (const t of ["script", "iframe", "a", "style", "object", "img"]) expect(() => h(t)).toThrow();
  expect(() => h("div", { onclick: "x" } as unknown as Props)).toThrow();
  expect(() => h("div", { href: "x" } as unknown as Props)).toThrow();
  expect(TAGS).toContain("div");
  expect(TAGS).not.toContain("script");
});

test("h sets the props it knows and nests children, skipping empty ones", () => {
  let clicks = 0;
  const el = h("button", { class: "x", id: "b", name: "Go", current: true, disabled: true, data: { k: "v" }, aria: { expanded: "false" }, on: { click: () => { clicks++; } } },
    "a", 2, null, undefined, false, [h("span", null, "in"), ["deep"]]);
  expect([el.className, el.id, el.getAttribute("aria-label"), el.getAttribute("aria-current"), el.getAttribute("data-k"), el.getAttribute("aria-expanded")]).toEqual(["x", "b", "Go", "true", "v", "false"]);
  expect(el.hasAttribute("disabled")).toBe(true);
  expect(el.textContent).toBe("a2indeep");
  el.dispatchEvent(new win.Event("click") as unknown as Event);
  expect(clicks).toBe(1);
  expect(() => h("div", { on: { "bad": 1 as unknown as () => void } })).toThrow();
});

test("a link is made only for https", () => {
  const a = link(h, "https://example.net/a?b=1", "report");
  expect([a.tagName, a.getAttribute("rel"), a.getAttribute("target"), a.getAttribute("href")]).toEqual(["A", "noopener noreferrer", "_blank", "https://example.net/a?b=1"]);
  for (const bad of ["http://example.net", "javascript:alert(1)", " javascript:alert(1)", "data:text/html,x", "//example.net", "/api/me", "file:///etc/passwd", "https:", "\u0000https://example.net", ""]) {
    const s = link(h, bad, "label");
    expect([s.tagName, s.textContent]).toEqual(["SPAN", "label"]);
  }
});

test("a link is built from the parsed URL: no credentials, no whitespace or control characters, and the href is the parsed one", () => {
  for (const bad of ["https://user@example.net/", "https://user:pw@example.net/", "https://:pw@example.net/", "https://example.net/a b", "https://example.net/\n", "https://example.net/\t", "https://example.net\u0000.invalid", "https://example.net/\u007f", "https://example.net/\u0085"]) {
    expect([bad, link(h, bad, "x").tagName]).toEqual([bad, "SPAN"]);
  }
  expect(link(h, "https://EXAMPLE.net:443/a/../b", "x").getAttribute("href")).toBe(new URL("https://EXAMPLE.net:443/a/../b").href);
  expect(link(h, "https://EXAMPLE.net", "x").getAttribute("href")).toBe("https://example.net/");
});

test("a file link is made only for this server's blobs and bundles", () => {
  expect(fileLink(h, `/api/cases/CASE-1/blobs/${"a".repeat(64)}`, "raw").tagName).toBe("A");
  expect(fileLink(h, "/api/cases/CASE-1/published/1/product.md", "product").tagName).toBe("A");
  for (const bad of ["https://example.net/x", "/api/cases/CASE-1/published/../../x", "/api/me", "//example.net/api/cases/CASE-1/blobs/aa", "javascript:alert(1)"]) expect(fileLink(h, bad, "x").tagName).toBe("SPAN");
});

test("syncList reuses nodes by key, follows the new order and keeps focus", () => {
  const doc = win.document as unknown as Document;
  const parent = h("ul");
  doc.body.append(parent);
  const made: string[] = [];
  const updated: string[] = [];
  const make = (i: { k: string; t: string }): HTMLElement => { made.push(i.k); return h("li", { data: { k: i.k } }, h("button", null, i.t)); };
  const update = (el: HTMLElement, i: { k: string; t: string }): void => { updated.push(i.k); el.querySelector("button")!.textContent = i.t; };
  const key = (i: { k: string }): string => i.k;
  syncList(parent, [{ k: "a", t: "A" }, { k: "b", t: "B" }, { k: "c", t: "C" }], key, make, update);
  const nodes = [...parent.children];
  (nodes[1]!.querySelector("button") as HTMLElement).focus();
  expect(doc.activeElement).toBe(nodes[1]!.querySelector("button"));
  made.length = 0; updated.length = 0;
  syncList(parent, [{ k: "c", t: "C2" }, { k: "b", t: "B2" }, { k: "d", t: "D" }], key, make, update);
  expect(made).toEqual(["d"]);
  expect(updated.sort()).toEqual(["b", "c"]);
  expect([...parent.children].map((e) => e.getAttribute("data-k"))).toEqual(["c", "b", "d"]);
  expect(parent.children[0]).toBe(nodes[2]!);
  expect(parent.children[1]).toBe(nodes[1]!);
  expect(doc.activeElement).toBe(nodes[1]!.querySelector("button"));
  expect(parent.textContent).toBe("C2B2D");
  clear(parent);
  expect(parent.children.length).toBe(0);
});

test("keepFocus leaves focus on a node the repaint kept, moves it to the control that replaced its node, and says when nothing did", () => {
  const doc = win.document as unknown as Document;
  const root = h("div");
  doc.body.append(root);
  const paint = (label: string): void => { clear(root); root.append(h("button", { data: { key: "k" } }, label), h("button", { data: { key: "j" } }, "other")); };
  paint("a");
  (root.querySelector("button") as HTMLElement).focus();
  keepFocus(root, () => paint("a"));
  expect(doc.activeElement).toBe(root.querySelector("button"));
  expect((doc.activeElement as HTMLElement).textContent).toBe("a");
  let lost = 0;
  keepFocus(root, () => clear(root), () => { lost++; });
  expect(lost).toBe(1);
  const outside = h("button", null, "out");
  doc.body.append(outside);
  outside.focus();
  keepFocus(root, () => paint("b"), () => { lost++; });
  expect(doc.activeElement).toBe(outside);
  expect(lost).toBe(1);
});
