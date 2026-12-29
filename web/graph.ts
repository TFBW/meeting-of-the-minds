// Decides where each checkpoint goes in the diagram: older ones above, side branches to the right.
export type Node = { id: string; parents: string[] };
export type Spot = { row: number; column: number };

/** `nodes` must come after their parents. The line that leads to `current` runs straight down the left. */
export function arrange(nodes: Node[], current: string): Map<string, Spot> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const mainLine = new Set<string>();
  for (let n = byId.get(current); n; n = byId.get(n.parents[0] ?? '')) mainLine.add(n.id);

  const row = new Map<string, number>();
  const next = new Map<string, string>(); // the child that carries on in the same column
  for (const n of nodes) {
    row.set(n.id, 1 + Math.max(-1, ...n.parents.map((p) => row.get(p) ?? -1)));
    const parent = n.parents[0];
    if (parent && (mainLine.has(n.id) || (!next.has(parent) && !mainLine.has(parent)))) next.set(parent, n.id);
  }

  const spots = new Map<string, Spot>();
  const taken: [from: number, to: number][][] = [];
  for (const n of [...nodes.filter((n) => mainLine.has(n.id)), ...nodes]) {
    if (spots.has(n.id)) continue;
    const line = [n.id];
    for (let id = next.get(n.id); id; id = next.get(id)) line.push(id);
    const from = row.get(line[0]!)!;
    const to = row.get(line.at(-1)!)!;
    let column = 0;
    while (taken[column]?.some(([a, b]) => from <= b && a <= to)) column++;
    (taken[column] ??= []).push([from, to]);
    for (const id of line) spots.set(id, { row: row.get(id)!, column });
  }
  return spots;
}
