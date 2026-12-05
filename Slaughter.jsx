import React, { useState, useEffect, useMemo } from "react";
import { Plus, X, Scale, Trash2, Printer, AlertTriangle, Pencil } from "lucide-react";
import { supabase } from "./supabaseClient";
import { dbRead, dbWrite, cacheGet, cacheSet } from "./offline";
import { runSlaughterInsert, newId } from "./slaughterOps";
import { ownerSummary, revenueText, fmtKg, fmtN$, inRange, presetRange, periodLabel, isMissingSale, ownerName } from "./slaughterSummary";

export default function Slaughter({ establishmentId, isAdmin }) {
  const [records, setRecords] = useState([]);
  const [animals, setAnimals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [showEdit, setShowEdit] = useState(null);
  const [view, setView] = useState("list");
  const [range, setRange] = useState({ from: "", to: "", preset: "all" });
  const [farmName, setFarmName] = useState("");

  useEffect(() => { load(); }, [establishmentId]);

  async function load() {
    setLoading(true);
    const [{ data: r }, { data: a }] = await Promise.all([
      dbRead(`slaughter:${establishmentId}`, () =>
        supabase.from("slaughter_records").select("*, animals(eartag_number, species, owner_id, owners(full_name))")
          .eq("establishment_id", establishmentId).order("date", { ascending: false })
      ),
      dbRead(`animals_active:${establishmentId}`, () =>
        supabase.from("animals").select("id, eartag_number, species, owner_id, owners(full_name)")
          .eq("establishment_id", establishmentId).eq("status", "active")
      ),
    ]);
    setRecords(r || []);
    setAnimals(a || []);
    setLoading(false);
    const est = await Promise.resolve(dbRead(`est_name:${establishmentId}`, () => supabase.from("establishments").select("name").eq("id", establishmentId).maybeSingle())).catch(() => null);
    setFarmName(((est && est.data && est.data.name) || "").trim());
  }

  // Used when there is no signal: show the result on this phone straight away
  function applyOfflineSlaughter(p) {
    const animKey = `animals:${establishmentId}`;
    const actKey = `animals_active:${establishmentId}`;
    const all = cacheGet(animKey);
    const act = cacheGet(actKey);
    if (all) cacheSet(animKey, all.map((a) => (a.id === p.animal_id ? { ...a, status: "slaughtered" } : a)));
    if (act) cacheSet(actKey, act.filter((a) => a.id !== p.animal_id));
    const animal = (all || []).find((a) => a.id === p.animal_id) || (act || []).find((a) => a.id === p.animal_id);
    const totalValue = p.purpose === "sold" && p.weight_kg && p.price_per_kg ? Number(p.weight_kg) * Number(p.price_per_kg) : null;
    const rec = {
      id: p._rec_id, establishment_id: establishmentId, animal_id: p.animal_id, date: p.date,
      weight_kg: p.weight_kg || null, purpose: p.purpose,
      price_per_kg: p.purpose === "sold" ? p.price_per_kg || null : null, total_value: totalValue,
      buyer_name: p.buyer_name || null, buyer_contact: p.purpose === "sold" ? p.buyer_contact || null : null,
      linked_transaction_id: null,
      animals: animal ? { eartag_number: animal.eartag_number, species: animal.species, owner_id: animal.owner_id, owners: animal.owners } : null,
    };
    const slKey = `slaughter:${establishmentId}`;
    cacheSet(slKey, [rec, ...(cacheGet(slKey) || [])]);
  }

  async function addSlaughter(form) {
    // one complete action (animal status + income entry + record); safe to replay if the signal drops
    const payload = { ...form, _rec_id: newId(), _txn_id: newId() };
    const res = await dbWrite(
      () => runSlaughterInsert(establishmentId, payload),
      { key: "slaughter:insert", payload }
    );
    if (res.queued) applyOfflineSlaughter(payload);
    setShowAdd(false);
    load();
  }

  async function updateSlaughter(record, form) {
    const totalValue = form.purpose === "sold" && form.weight_kg && form.price_per_kg
      ? Number(form.weight_kg) * Number(form.price_per_kg) : null;

    // If the animal was changed, put the old one back to active and mark the new one slaughtered
    if (form.animal_id !== record.animal_id) {
      await supabase.from("animals").update({ status: "active" }).eq("id", record.animal_id);
      await supabase.from("animals").update({ status: "slaughtered" }).eq("id", form.animal_id);
    }

    // Keep the linked Finance entry in sync with whatever changed
    let linkedTxnId = record.linked_transaction_id || null;
    if (form.purpose === "sold" && totalValue) {
      if (linkedTxnId) {
        await supabase.from("transactions").update({
          owner_id: form.owner_id, animal_id: form.animal_id, amount: totalValue, date: form.date,
          description: `Slaughter sale — ${form.buyer_name || "buyer not recorded"}`,
        }).eq("id", linkedTxnId);
      } else {
        const { data: txn } = await supabase.from("transactions").insert({
          establishment_id: establishmentId, owner_id: form.owner_id, animal_id: form.animal_id,
          type: "income", category: "Livestock sale", amount: totalValue, date: form.date,
          description: `Slaughter sale — ${form.buyer_name || "buyer not recorded"}`,
        }).select().single();
        linkedTxnId = txn?.id || null;
      }
    } else if (linkedTxnId) {
      // no longer a valid sale — remove the stale income entry
      await supabase.from("transactions").delete().eq("id", linkedTxnId);
      linkedTxnId = null;
    }

    await supabase.from("slaughter_records").update({
      animal_id: form.animal_id,
      date: form.date,
      weight_kg: form.weight_kg || null,
      purpose: form.purpose,
      price_per_kg: form.purpose === "sold" ? form.price_per_kg || null : null,
      total_value: totalValue,
      buyer_name: form.buyer_name || null,
      buyer_contact: form.purpose === "sold" ? form.buyer_contact || null : null,
      linked_transaction_id: linkedTxnId,
    }).eq("id", record.id);

    setShowEdit(null);
    load();
  }

  async function deleteRecord(id, animalId) {
    if (!confirm("Delete this slaughter record? The animal's status will revert to active, and any linked income entry will be removed.")) return;
    const { data: rec } = await supabase.from("slaughter_records").select("linked_transaction_id").eq("id", id).single();
    if (rec?.linked_transaction_id) await supabase.from("transactions").delete().eq("id", rec.linked_transaction_id);
    await supabase.from("animals").update({ status: "active" }).eq("id", animalId);
    await supabase.from("slaughter_records").delete().eq("id", id);
    load();
  }

  const periodRecords = useMemo(() => records.filter((r) => inRange(r, range.from, range.to)), [records, range]);
  const summary = useMemo(() => ownerSummary(periodRecords), [periodRecords]);

  const groups = useMemo(() => {
    const byOwner = {};
    periodRecords.forEach((r) => {
      const name = ownerName(r);
      byOwner[name] = byOwner[name] || [];
      byOwner[name].push(r);
    });
    const ownerNames = Object.keys(byOwner).sort();
    const withTotals = ownerNames.map((name) => {
      const rows = byOwner[name].slice().sort((a, b) => (a.date < b.date ? -1 : 1));
      const subtotalValue = rows.reduce((sum, r) => sum + (Number(r.total_value) || 0), 0);
      const subtotalWeight = rows.reduce((sum, r) => sum + (Number(r.weight_kg) || 0), 0);
      const missingCount = rows.filter(isMissingSale).length;
      return { name, rows, subtotalValue, subtotalWeight, missingCount };
    });
    const grandTotalValue = withTotals.reduce((sum, g) => sum + g.subtotalValue, 0);
    const grandTotalWeight = withTotals.reduce((sum, g) => sum + g.subtotalWeight, 0);
    const grandMissingCount = withTotals.reduce((sum, g) => sum + g.missingCount, 0);
    return { withTotals, grandTotalValue, grandTotalWeight, grandMissingCount };
  }, [periodRecords]);

  if (loading) return <div className="container">Loading slaughter records…</div>;

  return (
    <div className="container">
      <div className="row-between no-print" style={{ marginBottom: 12 }}>
        <div className="tabs" style={{ marginBottom: 0 }}>
          <button className={`tab ${view === "list" ? "active" : ""}`} onClick={() => setView("list")}>List</button>
          <button className={`tab ${view === "owners" ? "active" : ""}`} onClick={() => setView("owners")}>Owner Summary</button>
          <button className={`tab ${view === "summary" ? "active" : ""}`} onClick={() => setView("summary")}>Detailed by owner</button>
        </div>
      </div>

      {view !== "list" && records.length > 0 && (
        <div className="card no-print" style={{ padding: "10px 12px", marginBottom: 12 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8, alignItems: "center" }}>
            {[["all", "All"], ["month", "This month"], ["last", "Last month"], ["year", "This year"]].map(([k, l]) => (
              <button key={k} onClick={() => setRange({ ...presetRange(k), preset: k })}
                style={{ fontSize: 12, padding: "4px 10px", borderRadius: 999, border: "1px solid var(--line)", cursor: "pointer",
                  background: range.preset === k ? "var(--green)" : "var(--card, #fff)", color: range.preset === k ? "#fff" : "var(--ink)" }}>{l}</button>
            ))}
            <button className="btn btn-secondary" style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 6, padding: "5px 10px", fontSize: 12 }} onClick={() => window.print()}>
              <Printer size={13} /> Print / PDF
            </button>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, alignItems: "end" }}>
            <div className="field"><span className="field-label">From</span>
              <input type="date" className="input" style={{ padding: "6px 8px" }} value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value, preset: "custom" })} /></div>
            <div className="field"><span className="field-label">To</span>
              <input type="date" className="input" style={{ padding: "6px 8px" }} value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value, preset: "custom" })} /></div>
          </div>
        </div>
      )}

      <div className="no-print">
      {view === "list" && <p style={{ fontSize: 14, color: "var(--ink-soft)", marginBottom: 16 }}>{records.length} record(s)</p>}

      {view === "list" && (records.length === 0 ? (
        <div className="card" style={{ textAlign: "center", padding: 40, borderStyle: "dashed" }}>
          <p className="font-display" style={{ fontSize: 18, marginBottom: 4 }}>No slaughter records yet</p>
        </div>
      ) : (
        <div className="card" style={{ overflow: "hidden" }}>
          {records.map((r, i) => (
            <div key={r.id} className="list-row">
              <div>
                <div style={{ fontWeight: 500, fontSize: 14 }} className="font-tag">{r.animals?.eartag_number}</div>
                <div style={{ fontSize: 12, color: "var(--ink-soft)" }}>
                  {r.date} · {r.weight_kg ? `${r.weight_kg}kg` : "no weight"} · {r.purpose === "sold" ? "Sold" : "Own consumption"}
                </div>
                {r.purpose === "sold" ? (
                  <div style={{ fontSize: 12, color: "var(--ink-soft)" }}>
                    {r.buyer_name} · N$ {Number(r.price_per_kg).toFixed(2)}/kg → N$ {Number(r.total_value).toFixed(2)}
                  </div>
                ) : (
                  r.buyer_name && <div style={{ fontSize: 12, color: "var(--ink-soft)" }}>{r.buyer_name}</div>
                )}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span className="badge" style={{ background: r.purpose === "sold" ? "var(--green-soft)" : "var(--gold-soft)", color: r.purpose === "sold" ? "var(--green)" : "#7A5A16" }}>
                  {r.purpose === "sold" ? "sold" : "own use"}
                </span>
                {isAdmin && (
                  <>
                    <button onClick={() => setShowEdit(r)} style={{ background: "none", border: "none", color: "var(--ink-soft)", cursor: "pointer" }}>
                      <Pencil size={14} />
                    </button>
                    <button onClick={() => deleteRecord(r.id, r.animal_id)} style={{ background: "none", border: "none", color: "var(--red)", cursor: "pointer" }}>
                      <Trash2 size={14} />
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      ))}

      {view === "owners" && (
        periodRecords.length === 0 ? (
          <div className="card" style={{ textAlign: "center", padding: 40, borderStyle: "dashed" }}>
            <p className="font-display" style={{ fontSize: 18, marginBottom: 4 }}>No slaughter records{records.length ? " in this period" : " yet"}</p>
          </div>
        ) : <OwnerSummary summary={summary} />
      )}

      {view === "summary" && (
        periodRecords.length === 0 ? (
          <div className="card" style={{ textAlign: "center", padding: 40, borderStyle: "dashed" }}>
            <p className="font-display" style={{ fontSize: 18, marginBottom: 4 }}>No slaughter records{records.length ? " in this period" : " yet"}</p>
          </div>
        ) : (
          <div>
            {groups.grandMissingCount > 0 && (
              <div className="card no-print" style={{ padding: "12px 16px", marginBottom: 16, background: "var(--red-soft)", display: "flex", alignItems: "center", gap: 8 }}>
                <AlertTriangle size={16} color="var(--red)" />
                <span style={{ fontSize: 13, color: "var(--red)" }}>
                  {groups.grandMissingCount} sold record(s) are missing a price or total value — flagged in red below.
                </span>
              </div>
            )}
            <DetailedTables groups={groups} />
          </div>
        )
      )}
      </div>

      {/* Printed report: Owner Summary first (management view), then the detailed list */}
      <div className="print-only">
        <div style={{ borderBottom: "2px solid #222", paddingBottom: 6, marginBottom: 12 }}>
          <div style={{ fontSize: 20, fontWeight: 700 }}>Slaughter Report{farmName ? ` — ${farmName}` : ""}</div>
          <div style={{ fontSize: 12 }}>Period: {periodLabel(range.from, range.to)} · {periodRecords.length} animal{periodRecords.length === 1 ? "" : "s"} · Printed {new Date().toISOString().slice(0, 10)}</div>
        </div>
        <h2 style={{ fontSize: 16, margin: "0 0 8px" }}>1. Owner Summary</h2>
        <OwnerSummary summary={summary} print />
        <div style={{ breakBefore: "page", pageBreakBefore: "always" }} />
        <h2 style={{ fontSize: 16, margin: "0 0 8px" }}>2. Detailed List by Owner</h2>
        <DetailedTables groups={groups} />
      </div>

      {isAdmin && (
        <button className="btn btn-primary no-print" style={{ position: "fixed", bottom: 88, right: 20, width: 56, height: 56, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center" }}
          onClick={() => setShowAdd(true)}><Plus size={24} /></button>
      )}
      {showAdd && <AddSlaughterModal animals={animals} onClose={() => setShowAdd(false)} onSave={addSlaughter} />}
      {showEdit && <EditSlaughterModal record={showEdit} animals={animals} onClose={() => setShowEdit(null)} onSave={(form) => updateSlaughter(showEdit, form)} />}
    </div>
  );
}

// The detailed per-animal report (unchanged format), used on screen and in the printed report
function DetailedTables({ groups }) {
  return (
    <>
        {groups.withTotals.map((g) => (
          <div key={g.name} style={{ marginBottom: 24 }}>
            <h3 className="font-display" style={{ fontSize: 17, marginBottom: 8 }}>{g.name}</h3>
            <table className="register-table">
              <thead>
                <tr><th>Animal</th><th>Date</th><th>Weight</th><th>Usage</th><th>Buyer / Notes</th><th>Price/kg</th><th>Total</th></tr>
              </thead>
              <tbody>
                {g.rows.map((r) => {
                  const missing = r.purpose === "sold" && (!r.price_per_kg || !r.total_value);
                  return (
                    <tr key={r.id} style={missing ? { color: "var(--red)" } : undefined}>
                      <td className="font-tag">{r.animals?.eartag_number}</td>
                      <td>{r.date}</td>
                      <td>{r.weight_kg ? `${r.weight_kg}kg` : "—"}</td>
                      <td>{r.purpose === "sold" ? "Sold" : "Own use"}</td>
                      <td>{r.buyer_name || "—"}</td>
                      <td>{r.purpose === "sold" && r.price_per_kg ? `N$ ${Number(r.price_per_kg).toFixed(2)}` : "—"}</td>
                      <td>
                        {r.purpose === "sold"
                          ? (r.total_value ? `N$ ${Number(r.total_value).toFixed(2)}` : (
                            <span style={{ display: "flex", alignItems: "center", gap: 4 }}><AlertTriangle size={12} /> missing</span>
                          ))
                          : "—"}
                      </td>
                    </tr>
                  );
                })}
                <tr style={{ fontWeight: 700 }}>
                  <td colSpan={2}>Subtotal — {g.name}</td>
                  <td>{g.subtotalWeight ? `${g.subtotalWeight}kg` : "—"}</td>
                  <td colSpan={3}></td>
                  <td>N$ {g.subtotalValue.toFixed(2)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        ))}
        <table className="register-table">
          <tbody>
            <tr style={{ fontWeight: 700, fontSize: 15 }}>
              <td colSpan={2}>Overall total</td>
              <td>{groups.grandTotalWeight}kg</td>
              <td colSpan={3}></td>
              <td>N$ {groups.grandTotalValue.toFixed(2)}</td>
            </tr>
          </tbody>
        </table>
    </>
  );
}

// Owner Summary: one row per owner with counts and totals only, plus a grand total row.
function OwnerSummary({ summary, print }) {
  const { rows, total, groups } = summary;
  const th = { fontSize: print ? 9 : 10, textTransform: "uppercase", letterSpacing: "0.02em", color: print ? "#444" : "var(--ink-soft)", padding: print ? "4px 5px" : "5px 3px", textAlign: "center", fontWeight: 600, borderBottom: "1px solid var(--line, #ccc)" };
  const td = { padding: print ? "5px 5px" : "7px 3px", textAlign: "center", borderBottom: "1px solid var(--line, #ddd)", fontVariantNumeric: "tabular-nums" };
  const sep = { borderLeft: "1px solid var(--line, #ccc)" };
  const cell = (n, strong) => <span style={{ fontWeight: strong ? 700 : 400, color: n ? "inherit" : "var(--ink-soft, #999)" }}>{n || "–"}</span>;
  const line = (row, isTotal) => {
    const rev = revenueText(row);
    const base = isTotal ? { ...td, fontWeight: 700, borderTop: "2px solid var(--ink, #222)", borderBottom: "none", background: print ? "#f2f2f2" : "var(--green-soft)" } : td;
    return (
      <tr key={row.name}>
        <td style={{ ...base, textAlign: "left", fontWeight: isTotal ? 700 : 600, lineHeight: 1.2 }}>{row.name}</td>
        {groups.map(([k]) => (
          <React.Fragment key={k}>
            <td style={{ ...base, ...sep }}>{cell(row.by[k].total, true)}</td>
            <td style={base}>{cell(row.by[k].sold)}</td>
            <td style={base}>{cell(row.by[k].own)}</td>
          </React.Fragment>
        ))}
        <td style={{ ...base, ...sep, whiteSpace: "nowrap" }}>{row.weight ? fmtKg(row.weight) : "–"}</td>
        <td style={{ ...base, textAlign: "right", lineHeight: 1.2 }}>
          <div style={{ fontWeight: 700, color: rev.incomplete ? "var(--red, #b3261e)" : "inherit", whiteSpace: rev.incomplete ? "normal" : "nowrap" }}>{rev.main}</div>
          {rev.note && rev.incomplete && <div style={{ fontSize: print ? 8 : 9, fontWeight: 400, color: "var(--ink-soft, #666)" }}>{rev.note}</div>}
        </td>
      </tr>
    );
  };
  const incomplete = rows.filter((r) => r.missing).length;
  if (!print) return <OwnerSummaryPhone summary={summary} incomplete={incomplete} />;
  return (
    <div className={print ? "" : "card"} style={print ? {} : { padding: "8px 6px", overflowX: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: print ? 11 : 12 }}>
        <thead>
          <tr>
            <th style={{ ...th, textAlign: "left" }} rowSpan={2}>Owner</th>
            {groups.map(([k, l]) => <th key={k} colSpan={3} style={{ ...th, ...sep, color: print ? "#222" : "var(--ink)", fontSize: print ? 10 : 11 }}>{l}</th>)}
            <th style={{ ...th, ...sep }} rowSpan={2}>Weight</th>
            <th style={{ ...th, textAlign: "right" }} rowSpan={2}>Revenue</th>
          </tr>
          <tr>
            {groups.map(([k]) => (
              <React.Fragment key={k}>
                <th style={{ ...th, ...sep }}>Total</th><th style={th}>Sold</th><th style={th}>Own</th>
              </React.Fragment>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => line(r))}
          {line(total, true)}
        </tbody>
      </table>
      <p style={{ fontSize: print ? 9 : 11, color: "var(--ink-soft, #555)", margin: "8px 4px 0" }}>
        Total = animals slaughtered · Sold + Own use = Total · Weight is slaughter weight of all animals.
        {incomplete > 0 && <> <b style={{ color: "var(--red, #b3261e)" }}>Incomplete Data</b>: sold animals without a price or total value – open <i>Detailed by owner</i> to see which, and edit them in the List.</>}
      </p>
    </div>
  );
}

// Phone layout: each owner takes two lines (name + revenue, then the counts) so nothing is cut off.
function OwnerSummaryPhone({ summary, incomplete }) {
  const { rows, total, groups } = summary;
  const n = groups.length * 3 + 1;
  const th = { fontSize: 10, textTransform: "uppercase", letterSpacing: "0.02em", color: "var(--ink-soft)", padding: "4px 2px", textAlign: "center", fontWeight: 600 };
  const td = { padding: "2px 2px 8px", textAlign: "center", fontVariantNumeric: "tabular-nums", fontSize: 13 };
  const sep = { borderLeft: "1px solid var(--line)" };
  const num = (v, strong) => <span style={{ fontWeight: strong ? 700 : 400, color: v ? "inherit" : "var(--ink-soft)" }}>{v || "–"}</span>;
  const block = (row, isTotal) => {
    const rev = revenueText(row);
    const bg = isTotal ? { background: "var(--green-soft)" } : {};
    return (
      <tbody key={row.name} style={{ borderTop: isTotal ? "2px solid var(--ink)" : "1px solid var(--line)", ...bg }}>
        <tr>
          <td colSpan={n} style={{ padding: "8px 4px 2px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
              <span style={{ fontWeight: 700, fontSize: 14 }}>{row.name}</span>
              <span style={{ textAlign: "right", fontWeight: 700, fontSize: 13, color: rev.incomplete ? "var(--red)" : rev.main === "—" ? "var(--ink-soft)" : "var(--green)", whiteSpace: "nowrap" }}>
                {rev.main === "—" ? "no sales" : rev.main}
              </span>
            </div>
            {rev.incomplete && <div style={{ fontSize: 11, color: "var(--ink-soft)", textAlign: "right" }}>{rev.note}</div>}
          </td>
        </tr>
        <tr>
          {groups.map(([k]) => (
            <React.Fragment key={k}>
              <td style={{ ...td, ...sep }}>{num(row.by[k].total, true)}</td>
              <td style={td}>{num(row.by[k].sold)}</td>
              <td style={td}>{num(row.by[k].own)}</td>
            </React.Fragment>
          ))}
          <td style={{ ...td, ...sep, whiteSpace: "nowrap", fontWeight: isTotal ? 700 : 400 }}>{row.weight ? (Math.round(row.weight * 10) / 10).toLocaleString("en-US") : "–"}</td>
        </tr>
      </tbody>
    );
  };
  return (
    <div className="card" style={{ padding: "8px 10px" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", tableLayout: "fixed" }}>
        <thead>
          <tr>{groups.map(([k, l]) => <th key={k} colSpan={3} style={{ ...th, ...sep, color: "var(--ink)", fontSize: 11 }}>{l}</th>)}<th style={{ ...th, ...sep }} rowSpan={2}>Weight<br />kg</th></tr>
          <tr>{groups.map(([k]) => <React.Fragment key={k}><th style={{ ...th, ...sep }}>Total</th><th style={th}>Sold</th><th style={th}>Own</th></React.Fragment>)}</tr>
        </thead>
        {rows.map((r) => block(r))}
        {block(total, true)}
      </table>
      <p style={{ fontSize: 11, color: "var(--ink-soft)", margin: "8px 2px 0" }}>
        Revenue shows at the right of each owner's name. Sold + Own = Total.
        {incomplete > 0 && <> <b style={{ color: "var(--red)" }}>Incomplete Data</b>: some sold animals have no price yet – see <i>Detailed by owner</i>, then edit them in the List.</>}
      </p>
    </div>
  );
}

function AddSlaughterModal({ animals, onClose, onSave }) {
  const today = new Date().toISOString().slice(0, 10);
  const [form, setForm] = useState({ animal_id: "", date: today, weight_kg: "", purpose: "own_consumption", price_per_kg: "", buyer_name: "", buyer_contact: "" });
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const selectedAnimal = animals.find((a) => a.id === form.animal_id);

  function save() {
    onSave({ ...form, owner_id: selectedAnimal?.owner_id });
  }

  const total = form.weight_kg && form.price_per_kg ? (Number(form.weight_kg) * Number(form.price_per_kg)).toFixed(2) : null;

  return (
    <div className="modal-overlay">
      <div className="modal">
        <div className="row-between" style={{ marginBottom: 16 }}>
          <h3 className="font-display" style={{ fontSize: 18, fontWeight: 700, display: "flex", alignItems: "center", gap: 6 }}><Scale size={18} /> Log slaughter</h3>
          <button onClick={onClose} style={{ background: "none", border: "none", color: "var(--ink-soft)", cursor: "pointer" }}><X size={20} /></button>
        </div>
        <div className="stack">
          <div className="field"><span className="field-label">Animal</span>
            <select className="input" value={form.animal_id} onChange={(e) => set("animal_id", e.target.value)}>
              <option value="">— select active animal —</option>
              {animals.map((a) => <option key={a.id} value={a.id}>{a.eartag_number} — {a.species} — {a.owners?.full_name}</option>)}
            </select>
          </div>
          <div className="grid-2">
            <div className="field"><span className="field-label">Date</span><input type="date" className="input" value={form.date} onChange={(e) => set("date", e.target.value)} /></div>
            <div className="field"><span className="field-label">Weight (kg)</span><input type="number" className="input" value={form.weight_kg} onChange={(e) => set("weight_kg", e.target.value)} /></div>
          </div>
          <div className="tabs" style={{ marginBottom: 0 }}>
            <button className={`tab ${form.purpose === "own_consumption" ? "active" : ""}`} style={{ flex: 1 }} onClick={() => set("purpose", "own_consumption")}>Own consumption</button>
            <button className={`tab ${form.purpose === "sold" ? "active" : ""}`} style={{ flex: 1 }} onClick={() => set("purpose", "sold")}>Sold</button>
          </div>
          {form.purpose === "sold" ? (
            <>
              <div className="field"><span className="field-label">Price per kg (N$)</span><input type="number" className="input" value={form.price_per_kg} onChange={(e) => set("price_per_kg", e.target.value)} /></div>
              {total && <p style={{ fontSize: 13, color: "var(--green)", fontWeight: 600 }}>Total: N$ {total}</p>}
              <div className="field"><span className="field-label">Buyer name</span><input className="input" value={form.buyer_name} onChange={(e) => set("buyer_name", e.target.value)} /></div>
              <div className="field"><span className="field-label">Buyer contact</span><input className="input" value={form.buyer_contact} onChange={(e) => set("buyer_contact", e.target.value)} /></div>
            </>
          ) : (
            <div className="field"><span className="field-label">Notes (optional)</span><input className="input" placeholder="e.g. Church donation — St. Mary's" value={form.buyer_name} onChange={(e) => set("buyer_name", e.target.value)} /></div>
          )}
          <button className="btn btn-primary" disabled={!form.animal_id} onClick={save}>Save record</button>
        </div>
      </div>
    </div>
  );
}

function EditSlaughterModal({ record, animals, onClose, onSave }) {
  const [form, setForm] = useState({
    animal_id: record.animal_id,
    date: record.date,
    weight_kg: record.weight_kg || "",
    purpose: record.purpose,
    price_per_kg: record.price_per_kg || "",
    buyer_name: record.buyer_name || "",
    buyer_contact: record.buyer_contact || "",
  });
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  // The record's own animal is "slaughtered" now, so it won't be in the
  // active-only list — add it back in so it still shows up, pre-selected.
  const animalOptions = animals.some((a) => a.id === record.animal_id)
    ? animals
    : [{ id: record.animal_id, eartag_number: record.animals?.eartag_number, species: record.animals?.species, owner_id: record.animals?.owner_id, owners: record.animals?.owners }, ...animals];

  const selectedAnimal = animalOptions.find((a) => a.id === form.animal_id);

  function save() {
    onSave({ ...form, owner_id: selectedAnimal?.owner_id });
  }

  const total = form.weight_kg && form.price_per_kg ? (Number(form.weight_kg) * Number(form.price_per_kg)).toFixed(2) : null;

  return (
    <div className="modal-overlay">
      <div className="modal">
        <div className="row-between" style={{ marginBottom: 16 }}>
          <h3 className="font-display" style={{ fontSize: 18, fontWeight: 700, display: "flex", alignItems: "center", gap: 6 }}><Scale size={18} /> Edit slaughter record</h3>
          <button onClick={onClose} style={{ background: "none", border: "none", color: "var(--ink-soft)", cursor: "pointer" }}><X size={20} /></button>
        </div>
        <div className="stack">
          <div className="field"><span className="field-label">Animal</span>
            <select className="input" value={form.animal_id} onChange={(e) => set("animal_id", e.target.value)}>
              {animalOptions.map((a) => <option key={a.id} value={a.id}>{a.eartag_number} — {a.species} — {a.owners?.full_name}</option>)}
            </select>
          </div>
          <div className="grid-2">
            <div className="field"><span className="field-label">Date</span><input type="date" className="input" value={form.date} onChange={(e) => set("date", e.target.value)} /></div>
            <div className="field"><span className="field-label">Weight (kg)</span><input type="number" className="input" value={form.weight_kg} onChange={(e) => set("weight_kg", e.target.value)} /></div>
          </div>
          <div className="tabs" style={{ marginBottom: 0 }}>
            <button className={`tab ${form.purpose === "own_consumption" ? "active" : ""}`} style={{ flex: 1 }} onClick={() => set("purpose", "own_consumption")}>Own consumption</button>
            <button className={`tab ${form.purpose === "sold" ? "active" : ""}`} style={{ flex: 1 }} onClick={() => set("purpose", "sold")}>Sold</button>
          </div>
          {form.purpose === "sold" ? (
            <>
              <div className="field"><span className="field-label">Price per kg (N$)</span><input type="number" className="input" value={form.price_per_kg} onChange={(e) => set("price_per_kg", e.target.value)} /></div>
              {total && <p style={{ fontSize: 13, color: "var(--green)", fontWeight: 600 }}>Total: N$ {total}</p>}
              <div className="field"><span className="field-label">Buyer name</span><input className="input" value={form.buyer_name} onChange={(e) => set("buyer_name", e.target.value)} /></div>
              <div className="field"><span className="field-label">Buyer contact</span><input className="input" value={form.buyer_contact} onChange={(e) => set("buyer_contact", e.target.value)} /></div>
            </>
          ) : (
            <div className="field"><span className="field-label">Notes (optional)</span><input className="input" placeholder="e.g. Church donation — St. Mary's" value={form.buyer_name} onChange={(e) => set("buyer_name", e.target.value)} /></div>
          )}
          <button className="btn btn-primary" disabled={!form.animal_id} onClick={save}>Save changes</button>
        </div>
      </div>
    </div>
  );
}
