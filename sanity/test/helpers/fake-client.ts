/* eslint-disable @typescript-eslint/no-explicit-any */
import type { SanityClientLike } from "../../src/server.js";

/** In-memory document store implementing the slice of the client the library uses. */
export class FakeClient implements SanityClientLike {
  docs = new Map<string, any>();
  commits: any[][] = [];
  rev = 0;
  constructor(docs: any[] = []) {
    for (const d of docs) this.docs.set(d._id, { _rev: "r0", _updatedAt: "2024-01-01T00:00:00Z", ...d });
  }
  async getDocuments(ids: string[]) {
    return ids.map((i) => (this.docs.has(i) ? structuredClone(this.docs.get(i)) : null));
  }
  async fetch(query: string, params: any = {}) {
    if (query.includes("translation.metadata") && query.includes("references($id)")) {
      for (const d of this.docs.values()) {
        if (d._type === "translation.metadata" && JSON.stringify(d).includes(`"_ref":"${params.id}"`)) return structuredClone(d);
      }
      return null;
    }
    throw new Error("unsupported query in FakeClient: " + query);
  }
  transaction() {
    const ops: any[] = [];
    const self = this;
    const tx: any = {
      createOrReplace(doc: any) { ops.push(["createOrReplace", doc]); return tx; },
      createIfNotExists(doc: any) { ops.push(["createIfNotExists", doc]); return tx; },
      patch(id: string, p: any) { ops.push(["patch", id, p]); return tx; },
      delete(id: string) { ops.push(["delete", id]); return tx; },
      async commit() {
        self.commits.push(ops);
        // validate everything first so a failing patch leaves no partial state
        const next = new Map(self.docs);
        for (const op of ops) {
          if (op[0] === "createOrReplace") next.set(op[1]._id, { ...structuredClone(op[1]), _rev: `r${++self.rev}`, _updatedAt: op[1]._updatedAt ?? new Date().toISOString() });
          else if (op[0] === "createIfNotExists") { if (!next.has(op[1]._id)) next.set(op[1]._id, { ...structuredClone(op[1]), _rev: `r${++self.rev}`, _updatedAt: op[1]._updatedAt ?? new Date().toISOString() }); }
          else if (op[0] === "delete") next.delete(op[1]);
          else if (op[0] === "patch") {
            const cur = next.get(op[1]);
            if (!cur) throw new Error(`patch: ${op[1]} does not exist`);
            if (op[2].ifRevisionID && op[2].ifRevisionID !== cur._rev) throw new Error("revision mismatch");
            next.set(op[1], { ...cur, ...structuredClone(op[2].set ?? {}), _rev: `r${++self.rev}`, _updatedAt: new Date().toISOString() });
          }
        }
        self.docs = next;
        return {};
      },
    };
    return tx;
  }
}
