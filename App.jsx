import React, { useState, useEffect } from "react";
import { Home as HomeIcon, PawPrint, Wallet, FileCheck, Menu, WifiOff, LogOut, Copy, Check, ChevronLeft, Eye, X } from "lucide-react";
import { supabase } from "./supabaseClient";
import { isOnline, queueLength, flushQueue, getQueue, clearQueueItem, clearAllQueue } from "./offline";
import { flushPhotos, photoPendingCount } from "./photos";
import { runSlaughterInsert } from "./slaughterOps";
import Auth from "./Auth";
import EstablishmentSetup from "./EstablishmentSetup";
import Home from "./Home";
import Owners from "./Owners";
import Animals, { runBirthInsert } from "./Animals";
import Declarations from "./Declarations";
import Slaughter from "./Slaughter";
import Finances from "./Finances";
import GrazingWater from "./GrazingWater";
import LossesHealth from "./LossesHealth";
import Registers from "./Registers";
import FarmUpdate from "./FarmUpdate";
import Kpis from "./Kpis";
import Budget from "./Budget";
import CountCheck from "./CountCheck";

const SCREEN_TITLES = {
  home: null, animals: "Animals", owners: "Owners & Brands", declarations: "Declaration",
  slaughter: "Slaughter", finances: "Finances", health: "Losses & Health", feed: "Feed / Vaccines / Meds",
  grazing: "Grazing & Water", registers: "Registers", countcheck: "Count check", more: "More", settings: "Establishment", kpis: "Farm KPIs", budget: "Monthly budget",
};

function buildQueueExecutors(estId) {
  return {
    "animals:insert": (payload) => supabase.from("animals").insert({ establishment_id: estId, ...payload }),
    "grazing:insert": (payload) => supabase.from("grazing_water_reports").insert({ establishment_id: estId, ...payload }),
    "weights:insert": (payload) => supabase.from("weights").insert(payload),
    "market_prices:insert": (payload) => supabase.from("market_prices").insert({ establishment_id: estId, ...payload }),
    "transactions:insert": (payload) => supabase.from("transactions").insert({
      establishment_id: estId, owner_id: payload.owner_id || null, type: payload.type,
      category: payload.category, amount: parseFloat(payload.amount), date: payload.date, description: payload.description || null,
    }),
    "slaughter:insert": (payload) => runSlaughterInsert(estId, payload),
    "birth:insert": (payload) => runBirthInsert(estId, payload),
    "count_check:insert": (payload) => supabase.from("count_check_lines").upsert(payload.rows.map((r) => ({ establishment_id: estId, ...r })), { onConflict: "id" }),
  };
}

const QUEUE_LABELS = {
  "animals:insert": "New animal",
  "grazing:insert": "New grazing/water report",
  "market_prices:insert": "New market price",
  "weights:insert": "New weight",
  "transactions:insert": "New finance entry",
  "slaughter:insert": "New slaughter record",
  "birth:insert": "New birth",
  "count_check:insert": "Count check",
};

export default function App() {
  const [session, setSession] = useState(undefined);
  const [establishment, setEstablishment] = useState(undefined);
  const [role, setRole] = useState(null); // 'owner_admin' | 'member'
  const [owners, setOwners] = useState([]);
  const [screen, setScreen] = useState("home");
  const [online, setOnline] = useState(isOnline());
  const [pending, setPending] = useState(queueLength());
  const [loadError, setLoadError] = useState(false);

  const isAdmin = role === "owner_admin";

  useEffect(() => {
    const lastUser = () => { try { const u = JSON.parse(localStorage.getItem("kd_last_user")); return u && u.id ? u : null; } catch { return null; } };
    if (!navigator.onLine && lastUser()) setSession({ user: lastUser(), offlineOnly: true });
    const slowSession = new Promise((resolve) => setTimeout(() => resolve({ data: { session: null }, slow: true }), 4000));
    Promise.race([supabase.auth.getSession(), slowSession]).then(({ data, slow }) => {
      let sess = data?.session || null;
      if (sess?.user) {
        try { localStorage.setItem("kd_last_user", JSON.stringify({ id: sess.user.id, email: sess.user.email })); } catch {}
      } else if (!navigator.onLine || slow) {
        // Offline and the saved login could not be refreshed: reuse the last known user so the app still opens.
        try {
          const u = JSON.parse(localStorage.getItem("kd_last_user"));
          if (u?.id) sess = { user: u, offlineOnly: true };
        } catch {}
      }
      setSession(sess);
      if (sess?.user && !sess.offlineOnly) {
        supabase.from("profiles").upsert({ id: sess.user.id, email: sess.user.email, updated_at: new Date().toISOString() }).then(() => {});
      }
    });
    const { data: sub } = supabase.auth.onAuthStateChange((evt, s) => {
      if (evt === "SIGNED_OUT") {
        try {
          Object.keys(localStorage).filter((k) => k === "kd_last_user" || k.startsWith("kd_membership_") || k.startsWith("kd_owners_")).forEach((k) => localStorage.removeItem(k));
        } catch {}
      }
      if (!s && evt !== "SIGNED_OUT" && !navigator.onLine) return; // keep the offline session
      setSession(s);
      if (s?.user) {
        try { localStorage.setItem("kd_last_user", JSON.stringify({ id: s.user.id, email: s.user.email })); } catch {}
        supabase.from("profiles").upsert({ id: s.user.id, email: s.user.email, updated_at: new Date().toISOString() }).then(() => {});
      }
    });
    const goOnline = () => {
      setOnline(true);
      supabase.auth.getSession().then(({ data }) => { if (data?.session) setSession(data.session); });
      flushPhotos();
      if (establishment?.id) flushQueue(buildQueueExecutors(establishment.id)).then(() => setPending(queueLength() + photoPendingCount()));
    };
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    const interval = setInterval(async () => {
      if (establishment?.id && isOnline() && queueLength() > 0) {
        await flushQueue(buildQueueExecutors(establishment.id));
      }
      if (isOnline()) flushPhotos();
      setPending(queueLength() + photoPendingCount());
    }, 3000);
    return () => {
      sub.subscription.unsubscribe();
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
      clearInterval(interval);
    };
  }, [establishment?.id]);

  useEffect(() => {
    if (session?.user) loadEstablishment();
    else setEstablishment(session === null ? null : undefined);
  }, [session]);

  async function loadEstablishment() {
    const cacheKey = `kd_membership_${session.user.id}`;
    let result;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(cacheKey)); } catch {}
    if (saved?.establishment && !navigator.onLine) {
      // no signal: open straight from the saved copy
      setLoadError(false);
      setEstablishment(saved.establishment);
      setRole(saved.role);
      return;
    }
    try {
      const q = supabase
        .from("establishment_members")
        .select("establishment_id, role, establishments(*)")
        .eq("user_id", session.user.id)
        .limit(1)
        .maybeSingle();
      result = saved?.establishment
        ? await Promise.race([q, new Promise((resolve) => setTimeout(() => resolve({ error: new Error("slow") }), 6000))])
        : await q;
    } catch (e) {
      result = { error: e };
    }
    if (result.error) {
      // No signal / server unreachable: use the saved copy of the farm instead of showing setup.
      let cached = null;
      try { cached = JSON.parse(localStorage.getItem(cacheKey)); } catch {}
      if (cached?.establishment) {
        setLoadError(false);
        setEstablishment(cached.establishment);
        setRole(cached.role);
      } else {
        setLoadError(true);
      }
      return;
    }
    setLoadError(false);
    const data = result.data;
    try {
      if (data) localStorage.setItem(cacheKey, JSON.stringify({ establishment: data.establishments, role: data.role }));
      else localStorage.removeItem(cacheKey);
    } catch {}
    setEstablishment(data ? data.establishments : null);
    setRole(data ? data.role : null);
  }

  useEffect(() => {
    if (establishment) {
      const ownersKey = `kd_owners_${establishment.id}`;
      supabase.from("owners").select("id, full_name, brand_marks(*)").eq("establishment_id", establishment.id)
        .then(({ data, error }) => {
          if (!error && data) {
            setOwners(data);
            try { localStorage.setItem(ownersKey, JSON.stringify(data)); } catch {}
          } else {
            try { const c = JSON.parse(localStorage.getItem(ownersKey)); if (c) setOwners(c); } catch {}
          }
        })
        .catch(() => {
          try { const c = JSON.parse(localStorage.getItem(ownersKey)); if (c) setOwners(c); } catch {}
        });
    }
  }, [establishment, screen]);

  if (session === undefined) return <div className="container" style={{ paddingTop: 80 }}>Loading…</div>;
  if (!session) return <Auth onAuthed={() => {}} />;
  if (loadError && !establishment) {
    return (
      <div className="container" style={{ paddingTop: 80 }}>
        <h2 style={{ marginBottom: 8 }}>Can't reach the server</h2>
        <p style={{ color: "var(--ink-soft)", marginBottom: 16 }}>
          Your farm hasn't been saved on this phone yet. Open the app once with signal, then it will work offline.
        </p>
        <button className="btn" onClick={() => loadEstablishment()}>Try again</button>
      </div>
    );
  }
  if (establishment === undefined) return <div className="container" style={{ paddingTop: 80 }}>Loading your establishment…</div>;
  if (!establishment) return <EstablishmentSetup user={session.user} onReady={setEstablishment} />;

  const title = SCREEN_TITLES[screen];

  return (
    <div>
      {!online && (
        <div className="offline-banner">
          <WifiOff size={13} style={{ display: "inline", marginRight: 6, verticalAlign: -2 }} />
          Working offline — changes will sync when you're back online{pending > 0 ? ` (${pending} pending)` : ""}
        </div>
      )}

      <div className="topbar">
        <div className="topbar-title">
          {screen !== "home" && (
            <button onClick={() => setScreen("home")} style={{ background: "none", border: "none", color: "var(--ink)", cursor: "pointer", display: "flex" }}>
              <ChevronLeft size={20} />
            </button>
          )}
          <span>{title || establishment.name}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {!isAdmin && (
            <span className="badge" style={{ background: "var(--line)", color: "var(--ink-soft)", display: "flex", alignItems: "center", gap: 4 }}>
              <Eye size={12} /> View only
            </span>
          )}
          {online && pending > 0 && <span className="badge" style={{ background: "var(--gold-soft)", color: "#7A5A16" }}>{pending} syncing…</span>}
        </div>
      </div>

      {screen === "home" && <Home establishment={establishment} onNavigate={setScreen} />}
      {screen === "animals" && <Animals establishmentId={establishment.id} isAdmin={isAdmin} />}
      {screen === "owners" && <Owners establishmentId={establishment.id} isAdmin={isAdmin} />}
      {screen === "declarations" && <Declarations establishmentId={establishment.id} isAdmin={isAdmin} />}
      {screen === "slaughter" && <Slaughter establishmentId={establishment.id} isAdmin={isAdmin} />}
      {screen === "finances" && <Finances establishmentId={establishment.id} owners={owners} isAdmin={isAdmin} />}
      {screen === "grazing" && <GrazingWater establishmentId={establishment.id} isAdmin={isAdmin} />}
      {screen === "registers" && <Registers establishmentId={establishment.id} isAdmin={isAdmin} />}
      {screen === "health" && <LossesHealth establishmentId={establishment.id} isAdmin={isAdmin} />}
      {screen === "feed" && <LossesHealth establishmentId={establishment.id} isAdmin={isAdmin} initialTab="feed" />}
      {screen === "countcheck" && <CountCheck establishmentId={establishment.id} isAdmin={isAdmin} />}
      {screen === "kpis" && <Kpis establishmentId={establishment.id} />}
      {screen === "budget" && <Budget establishmentId={establishment.id} isAdmin={isAdmin} />}
      {screen === "more" && <MoreScreen establishment={establishment} onNavigate={setScreen} isAdmin={isAdmin} />}
      {screen === "farmupdate" && <FarmUpdate establishmentId={establishment.id} establishmentName={establishment.name} onBack={() => setScreen("more")} />}
      {screen === "settings" && <SettingsScreen establishment={establishment} isAdmin={isAdmin} onEstablishmentChange={loadEstablishment} />}

      <nav className="nav-bottom">
        <button className={`nav-item ${screen === "home" ? "active" : ""}`} onClick={() => setScreen("home")}><HomeIcon size={20} /> Home</button>
        <button className={`nav-item ${screen === "animals" ? "active" : ""}`} onClick={() => setScreen("animals")}><PawPrint size={20} /> Animals</button>
        <button className={`nav-item ${screen === "finances" ? "active" : ""}`} onClick={() => setScreen("finances")}><Wallet size={20} /> Finances</button>
        <button className={`nav-item ${screen === "declarations" ? "active" : ""}`} onClick={() => setScreen("declarations")}><FileCheck size={20} /> Declaration</button>
        <button className={`nav-item ${screen === "more" ? "active" : ""}`} onClick={() => setScreen("more")}><Menu size={20} /> More</button>
      </nav>
    </div>
  );
}

function MoreScreen({ establishment, onNavigate, isAdmin }) {
  return (
    <div className="container">
      <div className="stack">
        {isAdmin && (
          <button className="card row-between" style={{ padding: 16, cursor: "pointer", textAlign: "left" }} onClick={() => onNavigate("farmupdate")}>
            <span>Farm Update (for sharing)</span>
          </button>
        )}
        <button className="card row-between" style={{ padding: 16, cursor: "pointer", textAlign: "left" }} onClick={() => onNavigate("countcheck")}>
          <span>Count check (herd audit)</span>
        </button>
        <button className="card row-between" style={{ padding: 16, cursor: "pointer", textAlign: "left" }} onClick={() => onNavigate("kpis")}>
          <span>Farm KPIs</span>
        </button>
        <button className="card row-between" style={{ padding: 16, cursor: "pointer", textAlign: "left" }} onClick={() => onNavigate("budget")}>
          <span>Monthly budget</span>
        </button>
        <button className="card row-between" style={{ padding: 16, cursor: "pointer", textAlign: "left" }} onClick={() => onNavigate("owners")}>
          <span>Owners & Brands</span>
        </button>
        <button className="card row-between" style={{ padding: 16, cursor: "pointer", textAlign: "left" }} onClick={() => onNavigate("health")}>
          <span>Losses & Health</span>
        </button>
        <button className="card row-between" style={{ padding: 16, cursor: "pointer", textAlign: "left" }} onClick={() => onNavigate("slaughter")}>
          <span>Slaughter records</span>
        </button>
        <button className="card row-between" style={{ padding: 16, cursor: "pointer", textAlign: "left" }} onClick={() => onNavigate("grazing")}>
          <span>Grazing & Water</span>
        </button>
        <button className="card row-between" style={{ padding: 16, cursor: "pointer", textAlign: "left" }} onClick={() => onNavigate("registers")}>
          <span>Registers (for vet visits)</span>
        </button>
        <button className="card row-between" style={{ padding: 16, cursor: "pointer", textAlign: "left" }} onClick={() => onNavigate("settings")}>
          <span>Establishment settings</span>
        </button>
      </div>
    </div>
  );
}

function SettingsScreen({ establishment, isAdmin, onEstablishmentChange }) {
  const [copied, setCopied] = useState(false);
  const [queue, setQueue] = useState(getQueue());
  const [retrying, setRetrying] = useState(false);
  const [members, setMembers] = useState([]);
  const [loadingMembers, setLoadingMembers] = useState(true);
  const [regenerating, setRegenerating] = useState(false);

  useEffect(() => { loadMembers(); }, [establishment.id]);

  async function loadMembers() {
    setLoadingMembers(true);
    const { data: rows } = await supabase.from("establishment_members")
      .select("id, user_id, role, joined_at")
      .eq("establishment_id", establishment.id)
      .order("joined_at", { ascending: true });
    const userIds = (rows || []).map((r) => r.user_id);
    let profileMap = {};
    if (userIds.length > 0) {
      const { data: profiles } = await supabase.from("profiles").select("id, email").in("id", userIds);
      (profiles || []).forEach((p) => { profileMap[p.id] = p.email; });
    }
    setMembers((rows || []).map((r) => ({ ...r, email: profileMap[r.user_id] || null })));
    setLoadingMembers(false);
  }

  async function removeMember(m) {
    if (!confirm(`Remove ${m.email || "this person"}'s access? They'll need a fresh invite code to rejoin.`)) return;
    await supabase.from("establishment_members").delete().eq("id", m.id);
    loadMembers();
  }

  async function regenerateCode() {
    if (!confirm("Generate a new invite code? The old code will stop working immediately — anyone who hasn't joined yet will need the new one.")) return;
    setRegenerating(true);
    const newCode = Array.from(crypto.getRandomValues(new Uint8Array(4))).map((b) => b.toString(16).padStart(2, "0")).join("");
    await supabase.from("establishments").update({ invite_code: newCode }).eq("id", establishment.id);
    await onEstablishmentChange();
    setRegenerating(false);
  }

  function refreshQueue() {
    setQueue(getQueue());
  }

  async function retryNow() {
    setRetrying(true);
    await flushQueue(buildQueueExecutors(establishment.id));
    setRetrying(false);
    refreshQueue();
  }

  function discardOne(id) {
    if (!confirm("Discard this pending item? It will not be saved.")) return;
    clearQueueItem(id);
    refreshQueue();
  }

  function discardAll() {
    if (!confirm(`Discard all ${queue.length} pending item(s)? None of them will be saved.`)) return;
    clearAllQueue();
    refreshQueue();
  }

  function copyCode() {
    navigator.clipboard.writeText(establishment.invite_code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }
  return (
    <div className="container">
      <div className="card" style={{ padding: 20, marginBottom: 16 }}>
        <div className="field-label" style={{ marginBottom: 6 }}>Your access</div>
        <p style={{ fontSize: 14 }}>{isAdmin ? "Full access — you can add, edit, and delete records." : "View only — you can see everything, but only the admin can make changes."}</p>
      </div>
      {isAdmin ? (
        <div className="card" style={{ padding: 20, marginBottom: 16 }}>
          <div className="field-label" style={{ marginBottom: 6 }}>Invite code</div>
          <p style={{ fontSize: 13, color: "var(--ink-soft)", marginBottom: 12 }}>Share this with anyone who should have access.</p>
          <div className="row-between" style={{ background: "#fff", border: "1px solid var(--line)", borderRadius: 8, padding: "10px 14px" }}>
            <span className="font-tag" style={{ fontSize: 16, fontWeight: 600 }}>{establishment.invite_code}</span>
            <button onClick={copyCode} style={{ background: "none", border: "none", color: "var(--ink-soft)", cursor: "pointer", display: "flex", alignItems: "center", gap: 4, fontSize: 13 }}>
              {copied ? <><Check size={14} /> Copied</> : <><Copy size={14} /> Copy</>}
            </button>
          </div>
          <button className="btn btn-secondary" style={{ width: "100%", marginTop: 10, fontSize: 13 }} disabled={regenerating} onClick={regenerateCode}>
            {regenerating ? "Generating…" : "Generate a new code"}
          </button>
        </div>
      ) : (
        <div className="card" style={{ padding: 20, marginBottom: 16 }}>
          <div className="field-label" style={{ marginBottom: 6 }}>Invite code</div>
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>Only the admin can view or share the invite code.</p>
        </div>
      )}
      {isAdmin && (
        <div className="card" style={{ padding: 20, marginBottom: 16 }}>
          <div className="field-label" style={{ marginBottom: 6 }}>People with access ({members.length})</div>
          <p style={{ fontSize: 13, color: "var(--ink-soft)", marginBottom: 12 }}>
            Everyone who has joined using your invite code. Remove anyone who shouldn't have access anymore.
          </p>
          {loadingMembers ? (
            <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>Loading…</p>
          ) : (
            <div className="stack" style={{ gap: 8 }}>
              {members.map((m) => (
                <div key={m.id} className="row-between" style={{ background: "#fff", border: "1px solid var(--line)", borderRadius: 8, padding: "10px 14px" }}>
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>{m.email || "unknown"}</div>
                    <div style={{ fontSize: 11.5, color: "var(--ink-soft)" }}>
                      {m.role === "owner_admin" ? "Admin (you)" : "View-only"} · joined {new Date(m.joined_at).toLocaleDateString()}
                    </div>
                  </div>
                  {m.role !== "owner_admin" && (
                    <button onClick={() => removeMember(m)} style={{ background: "none", border: "none", color: "var(--red)", cursor: "pointer" }}><X size={16} /></button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {isAdmin && queue.length > 0 && (
        <div className="card" style={{ padding: 20, marginBottom: 16 }}>
          <div className="row-between" style={{ marginBottom: 6 }}>
            <div className="field-label">Pending syncs ({queue.length})</div>
            <button onClick={discardAll} style={{ background: "none", border: "none", color: "var(--red)", cursor: "pointer", fontSize: 13 }}>Discard all</button>
          </div>
          <p style={{ fontSize: 13, color: "var(--ink-soft)", marginBottom: 12 }}>
            These couldn't be saved yet — usually a signal drop, or a record with a problem the app rejected. Retry now, or discard and re-enter them.
          </p>
          <div className="stack" style={{ gap: 8, marginBottom: 12 }}>
            {queue.map((item) => (
              <div key={item.id} className="row-between" style={{ background: "#fff", border: "1px solid var(--line)", borderRadius: 8, padding: "10px 14px" }}>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>{QUEUE_LABELS[item.meta.key] || item.meta.key}</div>
                  <div style={{ fontSize: 12, color: "var(--ink-soft)" }}>{new Date(item.ts).toLocaleString()}</div>
                </div>
                <button onClick={() => discardOne(item.id)} style={{ background: "none", border: "none", color: "var(--red)", cursor: "pointer" }}><X size={16} /></button>
              </div>
            ))}
          </div>
          <button className="btn btn-secondary" style={{ width: "100%" }} disabled={retrying} onClick={retryNow}>
            {retrying ? "Retrying…" : "Retry now"}
          </button>
        </div>
      )}
      <button className="btn btn-secondary" style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, width: "100%" }} onClick={() => supabase.auth.signOut()}>
        <LogOut size={15} /> Sign out
      </button>
    </div>
  );
}
