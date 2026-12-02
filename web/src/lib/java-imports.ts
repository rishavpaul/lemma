/** Imports for common JDK classes. Keep in step with `_AUTO_IMPORTS` in app/code/judge.py, which adds the same imports when the code is compiled.
 *  Only names that mean one thing are listed (there is no java.awt.List here), so adding an import never needs a choice. */
const AUTO_IMPORTS: Record<string, string> = {
  "java.util": "List ArrayList LinkedList Map HashMap TreeMap LinkedHashMap Set HashSet TreeSet LinkedHashSet Queue Deque ArrayDeque " +
    "PriorityQueue Stack Vector Arrays Collections Iterator Optional Objects Random Comparator BitSet NavigableMap NavigableSet " +
    "SortedMap SortedSet StringJoiner ListIterator EnumMap",
  "java.util.function": "Function BiFunction Supplier Consumer Predicate BiConsumer UnaryOperator BinaryOperator IntFunction",
  "java.util.stream": "Stream IntStream Collectors LongStream",
  "java.util.concurrent": "ConcurrentHashMap ConcurrentLinkedQueue CopyOnWriteArrayList Semaphore CountDownLatch CyclicBarrier " +
    "BlockingQueue ArrayBlockingQueue LinkedBlockingQueue TimeUnit",
  "java.util.concurrent.atomic": "AtomicInteger AtomicLong AtomicBoolean AtomicReference LongAdder",
  "java.util.concurrent.locks": "Lock ReentrantLock Condition ReadWriteLock ReentrantReadWriteLock",
};

const STRINGS_AND_COMMENTS = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g;

/** The `import ...;` lines the code needs but does not have, in the order the names appear in the table. */
export function missingImports(code: string): string[] {
  const body = code.replace(STRINGS_AND_COMMENTS, " ");
  const have = new Set([...body.matchAll(/^\s*import\s+([\w.]+(?:\.\*)?)\s*;/gm)].map((m) => m[1]));
  const declared = new Set([...body.matchAll(/\b(?:class|interface|enum|record)\s+(\w+)/g)].map((m) => m[1]));
  const add: string[] = [];
  for (const [pkg, names] of Object.entries(AUTO_IMPORTS)) {
    if (have.has(`${pkg}.*`)) continue;
    for (const name of names.split(" ")) {
      if (!declared.has(name) && !have.has(`${pkg}.${name}`) && new RegExp(`(?<![\\w.])${name}\\b`).test(body)) add.push(`import ${pkg}.${name};`);
    }
  }
  return add;
}

type Item = { label?: string; insertText?: string; textEditText?: string; textEdit?: { newText?: string }; insertTextFormat?: number; additionalTextEdits?: unknown[] };

/** CodeMirror drops a completion's additional edits when it applies a snippet. Treat plain class names as plain text so CodeMirror
 *  applies the server's import edits. Display labels also show owners of in-scope types, such as "Account - Bank". */
export function withImportEdits(message: string): string {
  if (!message.includes("additionalTextEdits")) return message;
  let m: { result?: unknown };
  try { m = JSON.parse(message); } catch { return message; }
  const r = m.result as { items?: Item[] } | Item[] | null | undefined;
  const items = Array.isArray(r) ? r : r?.items;
  if (!Array.isArray(items)) return message;
  let changed = false;
  for (const it of items) {
    // The format is usually not on the item at all: jdtls sends it once, in `itemDefaults`, as a snippet. Say "plain" on the item itself.
    const text = it.textEdit?.newText ?? it.textEditText ?? it.insertText ?? it.label ?? "";
    if (it.additionalTextEdits?.length && it.insertTextFormat !== 1 && !text.includes("$")) { it.insertTextFormat = 1; changed = true; }
  }
  return changed ? JSON.stringify(m) : message;
}
