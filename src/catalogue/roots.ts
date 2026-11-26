// SPDX-License-Identifier: Apache-2.0
/** A folder of manifests, and what it may do. An untrusted root may not define types, network sources or credentials, nor playbooks or inventories. */
export interface RootConfig { path: string; trusted: boolean; credentials: string[] }
