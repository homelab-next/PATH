// SPDX-License-Identifier: Apache-2.0
// The graph page's one document and the policy it is served under. Browser-safe: it holds no data and imports nothing.

/** The policy of design section 10: nothing but the page's own script and stylesheet loads, and no string becomes script. */
export const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'";

/** A constant document: no catalogue, value or token is ever written into it. */
export const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>pivot</title><link rel="stylesheet" href="/app.css"></head><body><div id="app"></div><script src="/app.js" type="module"></script></body></html>`;
