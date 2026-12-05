// Owner Summary for the Slaughter report: one row per owner, counts and totals only.

export const SPECIES_GROUPS = [["goats", "Goats"], ["sheep", "Sheep"]];

export function speciesGroup(raw) {
  const s = String(raw || "").toLowerCase().trim();
  if (s.startsWith("goat") || s.startsWith("bok")) return "goats";
  if (s.startsWith("sheep") || s.startsWith("skaap")) return "sheep";
  if (s.startsWith("cattle") || s.startsWith("bees") || s.startsWith("cow")) return "cattle";
  return "other";
}

export const isMissingSale = (r) => r.purpose === "sold" && (!Number(r.price_per_kg) || !Number(r.total_value));
export const ownerName = (r) => r.animals?.owners?.full_name || "Farm (shared/communal)";

const emptyRow = (name) => ({
  name, weight: 0, revenue: 0, sold: 0, missing: 0,
  by: Object.fromEntries(["goats", "sheep", "cattle", "other"].map((k) => [k, { total: 0, sold: 0, own: 0 }])),
});

function add(row, r) {
  const g = row.by[speciesGroup(r.animals?.species)];
  g.total++;
  if (r.purpose === "sold") { g.sold++; row.sold++; } else g.own++;
  row.weight += Number(r.weight_kg) || 0;
  if (r.purpose === "sold") {
    row.revenue += Number(r.total_value) || 0;
    if (isMissingSale(r)) row.missing++;
  }
}

// records: slaughter_records with animals(species, owners(full_name))
export function ownerSummary(records) {
  const map = {};
  const total = emptyRow("Grand total");
  for (const r of records) {
    const name = ownerName(r);
    add((map[name] = map[name] || emptyRow(name)), r);
    add(total, r);
  }
  const rows = Object.values(map).sort((a, b) => a.name.localeCompare(b.name));
  // extra groups appear only when such animals were slaughtered
  const groups = [...SPECIES_GROUPS];
  if (total.by.cattle.total) groups.push(["cattle", "Cattle"]);
  if (total.by.other.total) groups.push(["other", "Other"]);
  return { rows, total, groups };
}

export const fmtKg = (n) => `${(Math.round(n * 10) / 10).toLocaleString("en-US")} kg`;
export const fmtN$ = (n) => `N$ ${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Revenue cell: "Incomplete Data" when any sold animal lacks a price or total value
export function revenueText(row) {
  if (!row.sold) return { main: "—", note: "no sales" };
  if (row.missing) return { main: "Incomplete Data", note: `${row.missing} of ${row.sold} sale${row.sold === 1 ? "" : "s"} unpriced · ${fmtN$(row.revenue)} recorded`, incomplete: true };
  return { main: fmtN$(row.revenue) };
}

export function inRange(r, from, to) {
  return (!from || r.date >= from) && (!to || r.date <= to);
}

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export function presetRange(key, now = new Date()) {
  const y = now.getFullYear(), m = now.getMonth();
  switch (key) {
    case "month": return { from: iso(new Date(y, m, 1)), to: iso(new Date(y, m + 1, 0)) };
    case "last": return { from: iso(new Date(y, m - 1, 1)), to: iso(new Date(y, m, 0)) };
    case "year": return { from: `${y}-01-01`, to: `${y}-12-31` };
    default: return { from: "", to: "" };
  }
}

export function periodLabel(from, to) {
  const f = (s) => s.split("-").reverse().join("/");
  if (!from && !to) return "All records";
  if (from && to) return `${f(from)} – ${f(to)}`;
  return from ? `From ${f(from)}` : `Up to ${f(to)}`;
}
