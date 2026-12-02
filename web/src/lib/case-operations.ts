import type { CaseVerdict } from "./types";

// Work with the original JSON tokens so Java long values retain every digit.
function arrayItems(text: string | undefined): string[] | null {
  if (text === undefined) return null;
  try {
    if (!Array.isArray(JSON.parse(text))) return null;
  } catch {
    return null;
  }

  const body = text.trim().slice(1, -1);
  if (!body.trim()) return [];
  const items: string[] = [];
  let depth = 0;
  let start = 0;
  for (const { 0: token, index } of body.matchAll(/"(?:\\.|[^"\\])*"|[\[\]{},]/g)) {
    if (token === "[" || token === "{") depth++;
    if (token === "]" || token === "}") depth--;
    if (token === "," && depth === 0) {
      items.push(body.slice(start, index).trim());
      start = index + 1;
    }
  }
  items.push(body.slice(start).trim());
  return items;
}

export function caseOperations(c: Pick<CaseVerdict, "input" | "expected" | "actual">) {
  const operations = arrayItems(c.input);
  const expected = arrayItems(c.expected);
  const actual = arrayItems(c.actual);
  if (!operations?.length || expected?.length !== operations.length || actual?.length !== operations.length) return null;

  const rows = [];
  for (const [i, operation] of operations.entries()) {
    const parts = arrayItems(operation);
    if (parts?.length !== 2 || !parts[0].startsWith('"')) return null;
    const args = arrayItems(parts[1]);
    if (!args) return null;
    rows.push({
      call: `${i === 0 ? "new " : ""}${JSON.parse(parts[0])}(${args.join(", ")})`,
      expected: expected[i],
      actual: actual[i],
    });
  }
  return rows;
}
