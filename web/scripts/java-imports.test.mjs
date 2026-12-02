import assert from "node:assert/strict";
import test from "node:test";
import { withImportEdits } from "../src/lib/java-imports.ts";

test("Java completions only apply import edits provided by the language server", () => {
  const account = { kind: 7, label: "Account - Bank", textEditText: "Account" };
  const supplier = {
    kind: 8,
    label: "Supplier - java.util.function",
    textEditText: "Supplier",
    additionalTextEdits: [{
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
      newText: "import java.util.function.Supplier;\n\n",
    }],
  };
  const localOnly = JSON.stringify({ result: { items: [account] } });
  assert.equal(withImportEdits(localOnly), localOnly);

  const result = { itemDefaults: { insertTextFormat: 2 }, items: [account, supplier] };
  assert.deepEqual(JSON.parse(withImportEdits(JSON.stringify({ result }))).result, {
    ...result,
    items: [account, { ...supplier, insertTextFormat: 1 }],
  });
});
