import React, { useState, useEffect, useMemo } from "react";
import { Trash2, ChevronDown, ChevronRight } from "lucide-react";
import { supabase } from "./supabaseClient";
import { dbRead, dbWrite, cacheGet, cacheSet } from "./offline";
import { newId } from "./slaughterOps";

const todayISO = () => new Date().toISOString().slice(0, 10);
const OTHER = "Other / uncategorized";
const SHEEP_CATS = ["Groot Ooie", "Jong Ooie", "Hamel/Kapater", "Lam (female)", "Lam (male)", "Lam (sex not given)", "Ram/Buck"];
const CATTLE_CATS = ["Groot Koeie", "Jong Vers", "Tollie", "Kalf (female)", "Kalf (male)", "Kalf (sex not given)", "Bull"];
const BASE = { sheep: SHEEP_CATS, goats: SHEEP_CATS, cattle: CATTLE_CATS };
const LAMBS = { sheep: ["Lam (female)", "Lam (male)", "Lam (sex not given)"], goats: ["Lam (female)", "Lam (male)", "Lam (sex not given)"], cattle: ["Kalf (female)", "Kalf (male)", "Kalf (sex not given)"] };
const SPECIES = ["sheep", "goats", "cattle"];

// Same rules as Owners & Brands, plus a Ram/Buck (breeding male) group
function categorizeCC(species, breedCategory, sexRaw) {
  const bc = (breedCategory || "").toLowerCase();
  const isMale = (sexRaw || "").toString().trim().toUpperCase().startsWith("M");
  if (species === "sheep" || species === "goats") {
    if (bc.includes("lam")) return !(sexRaw || "").toString().trim() ? "Lam (sex not given)" : isMale ? "Lam (male)" : "Lam (female)";
    if (bc.includes("hamel") || bc.includes("kapater")) return "Hamel/Kapater";
    if (bc.includes("ram") || bc.includes("buck")) return "Ram/Buck";
    if (bc.includes("jong")) return "Jong Ooie";
    if (bc.includes("groot")) return "Groot Ooie";
    return OTHER;
  }
  if (species === "cattle") {
    if (bc.includes("kalf")) return isMale ? "Kalf (male)" : "Kalf (female)";
    if (bc.includes("tollie")) return "Tollie";
    if (bc.includes("bul")) return "Bull";
    if (bc.includes("vers")) return "Jong Vers";
    if (bc.includes("groot") || bc.includes("koei")) return "Groot Koeie";
    return OTHER;
  }
  return null;
}

const num = (v) => (v === undefined || v === "" || v === null ? null : parseInt(v, 10));

function Diff({ a, s }) {
  if (a === null || a === undefined) return <span style={{ color: "var(--ink-soft)" }}>–</span>;
  const d = a - s;
  return (
    <span className="font-tag" style={{ fontWeight: 700, color: d === 0 ? "var(--green)" : "#a8651b", minWidth: 34, textAlign: "right", display: "inline-block" }}>
      {d === 0 ? "✓" : (d > 0 ? "+" : "") + d}
    </span>
  );
}

export default function CountCheck({ establishmentId, isAdmin }) {
  const [owners, setOwners] = useState([]);
  const [animals, setAnimals] = useState([]);
  const [saved, setSaved] = useState([]);
  const [loading, setLoading] = useState(true);
  const [missingTable, setMissingTable] = useState(false);
  const [species, setSpecies] = useState("sheep");
  const [date, setDate] = useState(todayISO());
  const draftKey = `kd_cc_draft_${establishmentId}`;
  const [actual, setActual] = useState(() => { try { return JSON.parse(localStorage.getItem(draftKey)) || {}; } catch { return {}; } });
  const [open, setOpen] = useState({});
  const [view, setView] = useState("count");
  const [openCheck, setOpenCheck] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => { try { localStorage.setItem(draftKey, JSON.stringify(actual)); } catch {} }, [actual]);
  useEffect(() => { load(); }, [establishmentId]);

  async function load() {
    const safe = async (key, fn) => { try { const r = await dbRead(key, fn); return r.data; } catch { return null; } };
    const cO = cacheGet(`owners_lite:${establishmentId}`);
    const cA = cacheGet(`animals_for_owners:${establishmentId}`);
    if (cO) setOwners(cO);
    if (cA) { setAnimals(cA); setLoading(false); }
    const [o, a, s] = await Promise.all([
      safe(`owners_lite:${establishmentId}`, () => supabase.from("owners").select("id, full_name, brand_marks(*)").eq("establishment_id", establishmentId)),
      safe(`animals_for_owners:${establishmentId}`, () => supabase.from("animals").select("id, owner_id, species, breed_category, sex, status").eq("establishment_id", establishmentId)),
      safe(`count_lines:${establishmentId}`, () => supabase.from("count_check_lines").select("*").eq("establishment_id", establishmentId).order("check_date", { ascending: false })),
    ]);
    if (o) setOwners(o);
    if (a) setAnimals(a);
    if (s) { setSaved(s); setMissingTable(false); } else setMissingTable(navigator.onLine);
    setLoading(false);
  }

  const ownerList = useMemo(() => [
    ...[...owners].sort((x, y) => x.full_name.localeCompare(y.full_name)).map((o) => ({ key: o.id, name: o.full_name })),
    { key: "farm", name: "Farm (shared/communal)" },
    { key: "unsplit", name: "Not split by owner (counted together)" },
  ], [owners]);
  const ownerName = (key) => (ownerList.find((o) => o.key === key) || { name: "(removed owner)" }).name;

  const system = useMemo(() => {
    const m = {};
    animals.filter((a) => a.status === "active").forEach((a) => {
      const cat = categorizeCC(a.species, a.breed_category, a.sex);
      if (!cat) return;
      const k = `${a.owner_id || "farm"}|${a.species}|${cat}`;
      m[k] = (m[k] || 0) + 1;
    });
    return m;
  }, [animals]);

  const catList = (sp) => {
    const list = [...BASE[sp]];
    const hasOther = ownerList.some((o) => (system[`${o.key}|${sp}|${OTHER}`] || 0) > 0);
    if (hasOther) list.push(OTHER);
    return list;
  };

  const totals = useMemo(() => {
    const t = {};
    catList(species).forEach((c) => { t[c] = { sys: 0, act: 0, entered: false }; });
    ownerList.forEach((o) => {
      catList(species).forEach((c) => {
        const k = `${o.key}|${species}|${c}`;
        t[c].sys += system[k] || 0;
        const v = num(actual[k]);
        if (v !== null) { t[c].act += v; t[c].entered = true; }
      });
    });
    return t;
  }, [system, actual, species, ownerList]);

  const anyEntered = Object.values(totals).some((x) => x.entered);
  const grand = Object.values(totals).reduce((g, x) => ({ sys: g.sys + x.sys, act: g.act + x.act }), { sys: 0, act: 0 });
  const lambSys = LAMBS[species].reduce((s, c) => s + (totals[c]?.sys || 0), 0);
  const lambAct = LAMBS[species].reduce((s, c) => s + (totals[c]?.act || 0), 0);

  const checks = useMemo(() => {
    const m = {};
    saved.forEach((l) => {
      if (!m[l.check_id]) m[l.check_id] = { id: l.check_id, check_date: l.check_date, created_at: l.created_at || "", lines: [] };
      m[l.check_id].lines.push(l);
    });
    return Object.values(m).sort((a, b) => (a.check_date < b.check_date ? 1 : a.check_date > b.check_date ? -1 : a.created_at < b.created_at ? 1 : -1));
  }, [saved]);

  const sinceLast = useMemo(() => {
    if (!checks.length) return null;
    const last = checks[0];
    const then = {};
    last.lines.filter((l) => l.species === species && l.system_at_check !== null && l.system_at_check !== undefined)
      .forEach((l) => { then[l.category] = (then[l.category] || 0) + l.system_at_check; });
    const rows = catList(species).map((c) => ({ cat: c, then: then[c] || 0, now: totals[c]?.sys || 0 })).filter((r) => r.then || r.now);
    return { date: last.check_date, rows };
  }, [checks, species, totals]);

  async function save() {
    if (!anyEntered && !Object.keys(actual).some((k) => num(actual[k]) !== null)) { alert("Enter at least one counted number first."); return; }
    if (!confirm(`Save this count dated ${date}? The app records what it holds today next to your counted numbers.`)) return;
    setSaving(true);
    const checkId = newId();
    const rows = [];
    SPECIES.forEach((sp) => {
      const cl = [...BASE[sp], OTHER];
      ownerList.forEach((o) => {
        cl.forEach((c) => {
          const k = `${o.key}|${sp}|${c}`;
          const sys = system[k] || 0;
          const a = num(actual[k]);
          if (!sys && a === null) return;
          rows.push({ id: newId(), check_id: checkId, check_date: date, owner_key: o.key, species: sp, category: c, actual: a, system_at_check: o.key === "unsplit" ? null : sys });
        });
      });
    });
    const res = await dbWrite(
      () => supabase.from("count_check_lines").upsert(rows.map((r) => ({ establishment_id: establishmentId, ...r })), { onConflict: "id" }),
      { key: "count_check:insert", payload: { rows } }
    );
    const withMeta = rows.map((r) => ({ ...r, establishment_id: establishmentId, created_at: new Date().toISOString() }));
    const next = [...withMeta, ...saved];
    setSaved(next);
    cacheSet(`count_lines:${establishmentId}`, next);
    setActual({});
    try { localStorage.removeItem(draftKey); } catch {}
    setSaving(false);
    alert(res.queued ? "Saved on this phone. It will upload when signal returns." : "Count saved.");
    setView("history");
    setOpenCheck(checkId);
  }

  async function deleteCheck(id) {
    if (!confirm("Delete this saved count?")) return;
    const { error } = await supabase.from("count_check_lines").delete().eq("check_id", id);
    if (error) { alert("Could not delete (needs signal): " + error.message); return; }
    const next = saved.filter((l) => l.check_id !== id);
    setSaved(next);
    cacheSet(`count_lines:${establishmentId}`, next);
  }

  if (loading) return <div className="container">Loading count check…</div>;

  return (
    <div className="container">
      <div className="tabs">
        <button className={`tab ${view === "count" ? "active" : ""}`} onClick={() => setView("count")}>New count</button>
        <button className={`tab ${view === "history" ? "active" : ""}`} onClick={() => setView("history")}>Saved counts ({checks.length})</button>
      </div>

      {missingTable && (
        <div className="card" style={{ padding: 14, marginBottom: 12, background: "var(--gold-soft)", fontSize: 13 }}>
          Saved counts are not set up yet. Run <b>migration_v14_count_check.sql</b> in Supabase. You can still compare numbers on this screen.
        </div>
      )}

      {view === "count" && (
        <>
          <div className="card" style={{ padding: 14, marginBottom: 12 }}>
            <div className="grid-2">
              <div className="field"><span className="field-label">Count date</span><input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} /></div>
              <div className="field"><span className="field-label">Active in app</span><div className="font-tag" style={{ fontSize: 20, fontWeight: 700, paddingTop: 6 }}>{animals.filter((a) => a.status === "active").length}</div></div>
            </div>
            <p style={{ fontSize: 12, color: "var(--ink-soft)", marginTop: 8 }}>
              Type what you actually counted for each owner. "Active" animals in the app are compared with your numbers. Differences caused by animals sold or slaughtered since your count date will show up too.
            </p>
          </div>

          <div className="tabs">
            {SPECIES.map((s) => (
              <button key={s} className={`tab ${species === s ? "active" : ""}`} onClick={() => setSpecies(s)}>{s[0].toUpperCase() + s.slice(1)}</button>
            ))}
          </div>

          {sinceLast && sinceLast.rows.length > 0 && (
            <div className="card" style={{ padding: 14, marginBottom: 12 }}>
              <div className="field-label" style={{ marginBottom: 6 }}>Change in the app since the count of {sinceLast.date}</div>
              {sinceLast.rows.map((r) => (
                <div key={r.cat} className="row-between" style={{ fontSize: 13, padding: "3px 0" }}>
                  <span>{r.cat}</span>
                  <span className="font-tag">{r.then} → {r.now} <b style={{ color: r.now === r.then ? "var(--ink-soft)" : "#a8651b" }}>{r.now === r.then ? "" : `(${r.now > r.then ? "+" : ""}${r.now - r.then})`}</b></span>
                </div>
              ))}
              <p style={{ fontSize: 11, color: "var(--ink-soft)", marginTop: 6 }}>For example Jong Ooie going down and Groot Ooie going up shows animals that moved up a category.</p>
            </div>
          )}

          <div className="card" style={{ padding: 14, marginBottom: 12 }}>
            <div className="field-label" style={{ marginBottom: 6 }}>{species[0].toUpperCase() + species.slice(1)}: app vs counted (all owners)</div>
            <div className="row-between" style={{ fontSize: 11, color: "var(--ink-soft)", padding: "2px 0" }}>
              <span style={{ flex: 1 }}>Category</span><span style={{ width: 46, textAlign: "right" }}>App</span><span style={{ width: 56, textAlign: "right" }}>Counted</span><span style={{ width: 40, textAlign: "right" }}>Diff</span>
            </div>
            {Object.entries(totals).map(([c, x]) => (
              <div key={c} className="row-between" style={{ fontSize: 13, padding: "4px 0", borderTop: "1px solid var(--line)" }}>
                <span style={{ flex: 1 }}>{c}</span>
                <span className="font-tag" style={{ width: 46, textAlign: "right" }}>{x.sys}</span>
                <span className="font-tag" style={{ width: 56, textAlign: "right" }}>{x.entered ? x.act : "–"}</span>
                <span style={{ width: 40, textAlign: "right" }}><Diff a={x.entered ? x.act : null} s={x.sys} /></span>
              </div>
            ))}
            {anyEntered && (
              <>
                <div className="row-between" style={{ fontSize: 13, padding: "4px 0", borderTop: "1px dashed var(--line)", fontStyle: "italic" }}>
                  <span style={{ flex: 1 }}>All lambs together</span>
                  <span className="font-tag" style={{ width: 46, textAlign: "right" }}>{lambSys}</span>
                  <span className="font-tag" style={{ width: 56, textAlign: "right" }}>{lambAct}</span>
                  <span style={{ width: 40, textAlign: "right" }}><Diff a={lambAct} s={lambSys} /></span>
                </div>
                <div className="row-between" style={{ fontSize: 14, fontWeight: 700, padding: "6px 0 0", borderTop: "2px solid var(--line)" }}>
                  <span style={{ flex: 1 }}>Total</span>
                  <span className="font-tag" style={{ width: 46, textAlign: "right" }}>{grand.sys}</span>
                  <span className="font-tag" style={{ width: 56, textAlign: "right" }}>{grand.act}</span>
                  <span style={{ width: 40, textAlign: "right" }}><Diff a={grand.act} s={grand.sys} /></span>
                </div>
              </>
            )}
          </div>

          <div className="stack">
            {ownerList.map((o) => {
              const cl = catList(species);
              const sysTot = cl.reduce((s, c) => s + (system[`${o.key}|${species}|${c}`] || 0), 0);
              const entered = cl.filter((c) => num(actual[`${o.key}|${species}|${c}`]) !== null);
              const actTot = entered.reduce((s, c) => s + num(actual[`${o.key}|${species}|${c}`]), 0);
              const isOpen = !!open[o.key];
              if (o.key === "farm" && sysTot === 0 && entered.length === 0 && !isOpen) {
                // keep the farm row available but quiet
              }
              return (
                <div key={o.key} className="card" style={{ padding: 0 }}>
                  <button onClick={() => setOpen({ ...open, [o.key]: !isOpen })} className="row-between" style={{ width: "100%", padding: "12px 14px", background: "none", border: "none", cursor: "pointer", textAlign: "left" }}>
                    <span style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, fontSize: 14 }}>
                      {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />} {o.name}
                    </span>
                    <span style={{ fontSize: 12, color: "var(--ink-soft)", display: "flex", gap: 10, alignItems: "center" }}>
                      {o.key !== "unsplit" && <span>app {sysTot}</span>}
                      <span>counted {entered.length ? actTot : "–"}</span>
                      {o.key !== "unsplit" && entered.length > 0 && <Diff a={actTot} s={sysTot} />}
                    </span>
                  </button>
                  {isOpen && (
                    <div style={{ padding: "0 14px 12px" }}>
                      {cl.map((c) => {
                        const k = `${o.key}|${species}|${c}`;
                        const sys = system[k] || 0;
                        const a = num(actual[k]);
                        return (
                          <div key={c} className="row-between" style={{ fontSize: 13, padding: "5px 0", borderTop: "1px solid var(--line)", gap: 8 }}>
                            <span style={{ flex: 1 }}>{c}</span>
                            {o.key !== "unsplit" && <span className="font-tag" style={{ width: 30, textAlign: "right", color: "var(--ink-soft)" }}>{sys}</span>}
                            <input
                              type="number" inputMode="numeric" min="0" className="input"
                              style={{ width: 64, textAlign: "right", padding: "6px 8px" }}
                              value={actual[k] ?? ""}
                              disabled={!isAdmin}
                              onChange={(e) => setActual({ ...actual, [k]: e.target.value })}
                              placeholder="0"
                            />
                            {o.key !== "unsplit" && <span style={{ width: 38, textAlign: "right" }}><Diff a={a} s={sys} /></span>}
                          </div>
                        );
                      })}
                      {o.key !== "unsplit" && <p style={{ fontSize: 11, color: "var(--ink-soft)", marginTop: 6 }}>Grey number = what the app holds. Leave a line empty if you did not count it.</p>}
                      {o.key === "unsplit" && <p style={{ fontSize: 11, color: "var(--ink-soft)", marginTop: 6 }}>Use this for animals you counted together without knowing the owner, for example lambs kept at the house. They are added to the totals above.</p>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {isAdmin ? (
            <button className="btn btn-primary" style={{ width: "100%", marginTop: 14 }} disabled={saving || missingTable} onClick={save}>
              {saving ? "Saving…" : "Save this count"}
            </button>
          ) : (
            <p style={{ fontSize: 12, color: "var(--ink-soft)", marginTop: 12 }}>View only: only the admin can enter and save a count.</p>
          )}
          <p style={{ fontSize: 11, color: "var(--ink-soft)", marginTop: 8 }}>Your numbers are kept on this phone while you type, even if you close the app.</p>
        </>
      )}

      {view === "history" && (
        <div className="stack">
          {checks.length === 0 && <div className="card" style={{ padding: 24, textAlign: "center", borderStyle: "dashed" }}>No saved counts yet.</div>}
          {checks.map((ck) => {
            const isOpen = openCheck === ck.id;
            const bySp = {};
            ck.lines.forEach((l) => {
              bySp[l.species] = bySp[l.species] || {};
              const r = (bySp[l.species][l.category] = bySp[l.species][l.category] || { sys: 0, act: 0, entered: false });
              r.sys += l.system_at_check || 0;
              if (l.actual !== null && l.actual !== undefined) { r.act += l.actual; r.entered = true; }
            });
            const byOwner = {};
            ck.lines.forEach((l) => {
              const o = (byOwner[l.owner_key] = byOwner[l.owner_key] || { sys: 0, act: 0, entered: false });
              if (l.actual !== null && l.actual !== undefined) { o.sys += l.system_at_check || 0; o.act += l.actual; o.entered = true; }
            });
            const totAct = ck.lines.reduce((s, l) => s + (l.actual || 0), 0);
            const totSys = ck.lines.reduce((s, l) => s + (l.actual !== null && l.actual !== undefined ? (l.system_at_check || 0) : 0), 0);
            return (
              <div key={ck.id} className="card" style={{ padding: 0 }}>
                <button onClick={() => setOpenCheck(isOpen ? null : ck.id)} className="row-between" style={{ width: "100%", padding: "12px 14px", background: "none", border: "none", cursor: "pointer", textAlign: "left" }}>
                  <span style={{ fontWeight: 600 }}>{ck.check_date}</span>
                  <span style={{ fontSize: 12, color: "var(--ink-soft)" }}>counted {totAct} · app held (same lines) {totSys} · <Diff a={totAct} s={totSys} /></span>
                </button>
                {isOpen && (
                  <div style={{ padding: "0 14px 12px" }}>
                    {Object.entries(bySp).map(([sp, cats]) => (
                      <div key={sp} style={{ marginTop: 8 }}>
                        <div className="field-label" style={{ textTransform: "capitalize" }}>{sp}</div>
                        {Object.entries(cats).map(([c, r]) => (
                          <div key={c} className="row-between" style={{ fontSize: 13, padding: "3px 0", borderTop: "1px solid var(--line)" }}>
                            <span style={{ flex: 1 }}>{c}</span>
                            <span className="font-tag" style={{ width: 46, textAlign: "right" }}>{r.sys}</span>
                            <span className="font-tag" style={{ width: 56, textAlign: "right" }}>{r.entered ? r.act : "–"}</span>
                            <span style={{ width: 40, textAlign: "right" }}><Diff a={r.entered ? r.act : null} s={r.sys} /></span>
                          </div>
                        ))}
                      </div>
                    ))}
                    <div className="field-label" style={{ marginTop: 12 }}>By owner</div>
                    {Object.entries(byOwner).map(([k, r]) => (
                      <div key={k} className="row-between" style={{ fontSize: 13, padding: "3px 0", borderTop: "1px solid var(--line)" }}>
                        <span style={{ flex: 1 }}>{ownerName(k)}</span>
                        <span className="font-tag" style={{ width: 46, textAlign: "right" }}>{k === "unsplit" ? "–" : r.sys}</span>
                        <span className="font-tag" style={{ width: 56, textAlign: "right" }}>{r.entered ? r.act : "–"}</span>
                        <span style={{ width: 40, textAlign: "right" }}>{k === "unsplit" ? "" : <Diff a={r.entered ? r.act : null} s={r.sys} />}</span>
                      </div>
                    ))}
                    <p style={{ fontSize: 11, color: "var(--ink-soft)", marginTop: 6 }}>Columns: app held on that day, then your count, then the difference. Totals and owner rows only compare the lines you actually counted (animals you did not count, such as cattle, are left out).</p>
                    {isAdmin && (
                      <button onClick={() => deleteCheck(ck.id)} style={{ marginTop: 8, background: "none", border: "none", color: "var(--red)", cursor: "pointer", display: "flex", alignItems: "center", gap: 4, fontSize: 13 }}>
                        <Trash2 size={14} /> Delete this count
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
