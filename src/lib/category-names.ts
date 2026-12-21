interface Named {
  name: string;
  kind: "INCOME" | "EXPENSE";
  aliases: string[];
}

/**
 * Look categories up by lower-cased name, including the names of categories that
 * were merged into them. A category that has the name now wins.
 */
export function categoriesByName<C extends Named>(categories: C[], kind?: Named["kind"]): Map<string, C> {
  const wanted = kind ? categories.filter((c) => c.kind === kind) : categories;
  return new Map([
    ...wanted.flatMap((c) => c.aliases.map((a) => [a.toLowerCase(), c] as const)),
    ...wanted.map((c) => [c.name.toLowerCase(), c] as const),
  ]);
}
