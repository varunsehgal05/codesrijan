export type HackathonCatalogItem = {
  id?: string | null;
  name?: string | null;
  title?: string | null;
};

export function dedupeHackathons<T extends HackathonCatalogItem>(items: T[]): T[] {
  const ids = new Set<string>();
  const labels = new Set<string>();

  return items.filter((item) => {
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (id) {
      if (ids.has(id)) return false;
      ids.add(id);
      return true;
    }

    const itemLabels = [item.name, item.title]
      .filter((label): label is string => typeof label === "string" && label.trim().length > 0)
      .map((label) => label.trim().toLowerCase());

    if (itemLabels.some((label) => labels.has(label))) return false;

    itemLabels.forEach((label) => labels.add(label));
    return true;
  });
}
