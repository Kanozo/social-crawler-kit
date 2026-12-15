import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { repoRoot } from "../helpers/load-extension.mjs";

test("los schemas son JSON válido y declaran su $id/title", () => {
  for (const f of ["post.v2.schema.json", "export.v1.schema.json"]) {
    const s = JSON.parse(fs.readFileSync(path.join(repoRoot, "schemas", f), "utf8"));
    assert.ok(s.$id && s.title, f);
  }
});

// La validación completa con ajv se añade en SPEC-002 (devDependency ajv + ajv-formats).
