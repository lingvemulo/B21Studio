import React, { useState, useEffect, useCallback, useMemo } from "react";

// ─── Utility helpers ───
const uid = () => Math.random().toString(36).slice(2, 10);
const fmt = (d) => d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—";
let _currencySymbol = "AED";
const currency = (n) => `${_currencySymbol} ${Number(n || 0).toFixed(0)}`;
const setCurrencySymbol = (sym) => { _currencySymbol = sym; };
const fmtHours = (h) => {
  if (!h && h !== 0) return "—";
  const hrs = Math.floor(h);
  const mins = Math.round((h - hrs) * 60);
  if (hrs === 0) return `${mins}m`;
  if (mins === 0) return `${hrs}h`;
  return `${hrs}h ${mins}m`;
};
const minsToHours = (mins) => Math.round((mins / 60) * 4) / 4; // round to nearest 0.25h
const hash = async (s) => {
  try {
    if (crypto?.subtle?.digest) {
      const e = new TextEncoder().encode(s);
      const h = await crypto.subtle.digest("SHA-256", e);
      return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join("");
    }
  } catch {}
  // Fallback for file:// or non-secure contexts
  let h1 = 5381, h2 = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x9e3779b9) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x01000193) >>> 0;
  }
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
};
const hashMode = () => !!(typeof crypto !== "undefined" && crypto?.subtle?.digest);
const today = () => new Date().toISOString().slice(0, 10);

// ─── Storage layer ───
// Uses window.storage (Claude artifact sandbox) when available,
// falls back to localStorage for direct browser / file:// use.
const S = {
  async get(k) {
    // Try Claude artifact sandbox storage first
    if (typeof window !== "undefined" && window.storage?.get) {
      try {
        const r = await window.storage.get(k);
        return r ? JSON.parse(r.value) : null;
      } catch (e) {
        // 404 = key doesn't exist yet (not an error), anything else fall through to localStorage
        if (!String(e).includes("404")) console.warn("storage.get failed, using localStorage:", e);
      }
    }
    // Fallback: localStorage (works in direct browser / file:// contexts)
    try {
      const v = localStorage.getItem("lm:" + k);
      return v ? JSON.parse(v) : null;
    } catch { return null; }
  },
  async set(k, v) {
    if (typeof window !== "undefined" && window.storage?.set) {
      try {
        await window.storage.set(k, JSON.stringify(v));
        return;
      } catch (e) {
        console.warn("storage.set failed, using localStorage:", e);
      }
    }
    try { localStorage.setItem("lm:" + k, JSON.stringify(v)); } catch (e) { console.error("Storage error:", e); }
  },
};

// ─── Seed data ───
const SEED_ADMIN = { id: "admin", name: "Admin", email: "admin", role: "admin", passwordHash: null };
const DEFAULT_PACKAGES = [
  { id: "single-private", name: "1 Hour Private", type: "single", lessonType: "private", hours: 1, price: 350, currency: "AED", active: true, createdAt: new Date().toISOString() },
  { id: "single-group", name: "1 Hour Group", type: "single", lessonType: "group", hours: 1, price: 150, currency: "AED", active: true, createdAt: new Date().toISOString() },
  { id: "block-private-5", name: "5 Hours Private", type: "block", lessonType: "private", hours: 5, price: 1500, currency: "AED", active: true, createdAt: new Date().toISOString() },
  { id: "block-private-10", name: "10 Hours Private", type: "block", lessonType: "private", hours: 10, price: 2800, currency: "AED", active: true, createdAt: new Date().toISOString() },
];

// ─── Currencies ───
const CURRENCIES = [
  { code: "AED", symbol: "AED", name: "UAE Dirham" },
  { code: "USD", symbol: "$", name: "US Dollar" },
  { code: "EUR", symbol: "€", name: "Euro" },
  { code: "GBP", symbol: "£", name: "British Pound" },
  { code: "SAR", symbol: "SAR", name: "Saudi Riyal" },
  { code: "QAR", symbol: "QAR", name: "Qatari Riyal" },
  { code: "KWD", symbol: "KWD", name: "Kuwaiti Dinar" },
  { code: "BHD", symbol: "BHD", name: "Bahraini Dinar" },
  { code: "OMR", symbol: "OMR", name: "Omani Rial" },
  { code: "EGP", symbol: "EGP", name: "Egyptian Pound" },
  { code: "INR", symbol: "₹", name: "Indian Rupee" },
  { code: "CAD", symbol: "CA$", name: "Canadian Dollar" },
  { code: "AUD", symbol: "A$", name: "Australian Dollar" },
  { code: "CHF", symbol: "CHF", name: "Swiss Franc" },
  { code: "JPY", symbol: "¥", name: "Japanese Yen" },
];

// ─── Responsive hook ───
function useIsMobile(bp = 640) {
  const [m, setM] = useState(window.innerWidth < bp);
  useEffect(() => { const h = () => setM(window.innerWidth < bp); window.addEventListener("resize", h); return () => window.removeEventListener("resize", h); }, [bp]);
  return m;
}

// ─── Design tokens ───
const T = {
  bg: "#FAFAF8", surface: "#FFFFFF", surfaceAlt: "#F5F4F0",
  border: "#E8E6E1", borderFocus: "#2D2A26",
  text: "#2D2A26", textMuted: "#8A857D", textLight: "#B5B0A8",
  accent: "#3D6B5E", accentLight: "#E8F0EC", accentDark: "#2A4D42",
  warn: "#C4553A", warnLight: "#FDF0ED",
  radius: "8px", radiusLg: "12px",
  shadow: "0 1px 3px rgba(0,0,0,0.06), 0 1px 2px rgba(0,0,0,0.04)",
  shadowLg: "0 4px 12px rgba(0,0,0,0.08)",
  font: "'DM Sans', 'Helvetica Neue', sans-serif",
  fontMono: "'JetBrains Mono', 'SF Mono', monospace",
};

const baseBtn = {
  fontFamily: T.font, fontSize: "13px", fontWeight: 500, border: "none", borderRadius: T.radius,
  cursor: "pointer", padding: "8px 16px", transition: "all 0.15s ease",
  display: "inline-flex", alignItems: "center", gap: "6px", whiteSpace: "nowrap",
};
const styles = {
  btnPrimary: { ...baseBtn, background: T.accent, color: "#fff" },
  btnSecondary: { ...baseBtn, background: T.surfaceAlt, color: T.text, border: `1px solid ${T.border}` },
  btnGhost: { ...baseBtn, background: "transparent", color: T.textMuted, padding: "6px 10px" },
  input: {
    fontFamily: T.font, fontSize: "14px", padding: "9px 12px", border: `1px solid ${T.border}`,
    borderRadius: T.radius, background: T.surface, color: T.text, width: "100%", boxSizing: "border-box",
    outline: "none", transition: "border-color 0.15s",
  },
  label: { fontSize: "12px", fontWeight: 600, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "4px", display: "block" },
  card: { background: T.surface, borderRadius: T.radiusLg, border: `1px solid ${T.border}`, padding: "16px", boxShadow: T.shadow },
  badge: (color = T.accent, bg = T.accentLight) => ({
    fontSize: "11px", fontWeight: 600, padding: "3px 8px", borderRadius: "99px",
    background: bg, color, display: "inline-block", letterSpacing: "0.3px",
  }),
};

// ─── Icons ───
const Icon = ({ d, size = 18, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
);
const Icons = {
  users: "M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
  calendar: "M19 4H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zM16 2v4M8 2v4M3 10h18",
  dollar: "M12 1v22M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6",
  package: "M16.5 9.4l-9-5.19M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16zM3.27 6.96L12 12.01l8.73-5.05M12 22.08V12",
  home: "M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  plus: "M12 5v14M5 12h14",
  x: "M18 6L6 18M6 6l12 12",
  logout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
  edit: "M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z",
  menu: "M3 12h18M3 6h18M3 18h18",
};

// ─── Reusable Components ───
const Modal = ({ open, onClose, title, children }) => {
  if (!open) return null;
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 1000, display: "flex", alignItems: "flex-end", justifyContent: "center", background: "rgba(0,0,0,0.3)", backdropFilter: "blur(2px)" }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{
        ...styles.card, width: "100%", maxWidth: "560px", maxHeight: "90vh", overflow: "auto",
        boxShadow: T.shadowLg, animation: "slideUp 0.2s ease",
        borderBottomLeftRadius: 0, borderBottomRightRadius: 0, padding: "20px",
      }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
          <h3 style={{ margin: 0, fontSize: "16px", fontWeight: 600, color: T.text }}>{title}</h3>
          <button onClick={onClose} style={{ ...styles.btnGhost, padding: "4px" }}><Icon d={Icons.x} size={18} /></button>
        </div>
        {children}
      </div>
    </div>
  );
};

const Field = ({ label, children }) => (
  <div style={{ marginBottom: "14px" }}>
    <label style={styles.label}>{label}</label>
    {children}
  </div>
);

const Input = ({ onFocus, ...props }) => (
  <input
    {...props}
    onFocus={e => { 
      if (props.type === "number") e.target.select();
      onFocus?.(e);
    }}
    style={{ ...styles.input, ...(props.style || {}) }}
  />
);
const Select = ({ children, ...props }) => <select {...props} style={{ ...styles.input, ...(props.style || {}) }}>{children}</select>;

const Stat = ({ label, value, sub, color }) => (
  <div style={{ ...styles.card, padding: "14px", flex: "1 1 0", minWidth: 0 }}>
    <div style={{ ...styles.label, fontSize: "11px" }}>{label}</div>
    <div style={{ fontSize: "20px", fontWeight: 700, color: color || T.text, marginTop: "2px", fontFamily: T.fontMono, overflow: "hidden", textOverflow: "ellipsis" }}>{value}</div>
    {sub && <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "1px" }}>{sub}</div>}
  </div>
);

const EmptyState = ({ icon, message }) => (
  <div style={{ textAlign: "center", padding: "32px 16px", color: T.textMuted }}>
    <Icon d={icon} size={28} color={T.textLight} />
    <p style={{ marginTop: "10px", fontSize: "13px" }}>{message}</p>
  </div>
);

const ListCard = ({ children, onClick }) => (
  <div onClick={onClick} style={{ ...styles.card, padding: "12px 14px", marginBottom: "8px", cursor: onClick ? "pointer" : "default" }}>
    {children}
  </div>
);

const Row = ({ left, right, bold }) => (
  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
    <span style={{ fontWeight: bold ? 600 : 400, fontSize: "13px", color: T.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0, flex: 1 }}>{left}</span>
    <span style={{ fontSize: "13px", flexShrink: 0 }}>{right}</span>
  </div>
);

const FormGrid = ({ children }) => <div className="form-grid">{children}</div>;

const GlobalStyles = () => (
  <style>{`
    @keyframes fadeIn { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
    @keyframes slideUp { from { opacity: 0; transform: translateY(40px); } to { opacity: 1; transform: translateY(0); } }
    input:focus, select:focus { border-color: ${T.borderFocus} !important; }
    ::-webkit-scrollbar { width: 6px; } ::-webkit-scrollbar-thumb { background: ${T.border}; border-radius: 3px; }
    * { box-sizing: border-box; }
    .form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0 14px; }
    @media (max-width: 560px) { .form-grid { grid-template-columns: 1fr; } }
    .stat-row { display: flex; gap: 10px; }
    @media (max-width: 480px) { .stat-row { flex-wrap: wrap; } .stat-row > div { flex: 1 1 calc(50% - 5px) !important; min-width: calc(50% - 5px) !important; } }
  `}</style>
);

// ═══════════════════════════════════════════════
// MAIN APP
// ═══════════════════════════════════════════════
export default function App() {
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState(null);
  const [data, setData] = useState({ users: [], students: [], packages: [], purchases: [], lessons: [] });

  useEffect(() => {
    (async () => {
      const subtle = hashMode();
      let d = await S.get("lm-data");
      const storedMode = await S.get("lm-hash-mode");
      const modeChanged = storedMode !== null && storedMode.value !== String(subtle);

      if (!d || modeChanged) {
        // Fresh seed (or re-seed because hash function changed between contexts)
        const adminHash = await hash("admin123");
        d = { users: [{ ...SEED_ADMIN, passwordHash: adminHash }], students: [], packages: [...DEFAULT_PACKAGES], purchases: [], lessons: [], settings: { currency: "AED", teacherName: "Admin" } };
        await S.set("lm-data", d);
        await S.set("lm-hash-mode", String(subtle));
      }
      setData(d);
      if (d.settings?.currency) {
        const cur = CURRENCIES.find(c => c.code === (d.settings.currency || "AED"));
        setCurrencySymbol(cur?.symbol || d.settings.currency || "AED");
      }
      const session = await S.get("lm-session");
      if (session) { const u = d.users.find(u => u.id === session.userId); if (u) setUser(u); }
      setLoading(false);
    })();
  }, []);

  const save = useCallback(async (nd) => {
    setData(nd);
    if (nd.settings?.currency) {
      const cur = CURRENCIES.find(c => c.code === (nd.settings.currency || "AED"));
      setCurrencySymbol(cur?.symbol || nd.settings.currency || "AED");
    }
    await S.set("lm-data", nd);
  }, []);

  const login = async (email, password) => {
    const h = await hash(password);
    const u = data.users.find(u => u.email === email && u.passwordHash === h);
    if (!u) return false;
    setUser(u); await S.set("lm-session", { userId: u.id }); return true;
  };

  const logout = async () => { setUser(null); await S.set("lm-session", null); };

  const register = async (name, email, password) => {
    if (data.users.find(u => u.email === email)) return "An account with this email already exists.";
    const id = uid();
    const pwHash = await hash(password);
    const nd = {
      ...data,
      users: [...data.users, { id, name, email, role: "client", passwordHash: pwHash }],
      students: [...data.students, { id, name, email, phone: "", notes: "", active: true, createdAt: new Date().toISOString() }],
    };
    await save(nd);
    setUser({ id, name, email, role: "client", passwordHash: pwHash });
    await S.set("lm-session", { userId: id });
    return null;
  };

  if (loading) return <div style={{ fontFamily: T.font, display: "flex", alignItems: "center", justifyContent: "center", height: "100vh", background: T.bg, color: T.textMuted }}>Loading…</div>;
  if (!user) return <LoginScreen onLogin={login} onRegister={register} />;
  if (user.role === "admin") return <AdminDashboard data={data} save={save} user={user} onLogout={logout} />;
  return <ClientDashboard data={data} user={user} onLogout={logout} />;
}

// ═══════════════════════════════════════════════
// LOGIN
// ═══════════════════════════════════════════════
function LoginScreen({ onLogin, onRegister }) {
  const [mode, setMode] = useState("login");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const switchMode = () => { setMode(m => m === "login" ? "register" : "login"); setError(""); };

  // Use refs so we always read the actual DOM value — works even when
  // password managers (Dashlane, 1Password, etc.) fill fields via DOM
  // injection without firing React's synthetic onChange events.
  const emailRef = React.useRef();
  const pwRef = React.useRef();
  const pw2Ref = React.useRef();

  const doLogin = async () => {
    setBusy(true); setError("");
    const emailVal = emailRef.current?.value || "";
    const pwVal = pwRef.current?.value || "";
    const ok = await onLogin(emailVal, pwVal);
    if (!ok) { setError("Invalid credentials"); setBusy(false); }
  };

  const doRegister = async () => {
    const emailVal = emailRef.current?.value || "";
    const pwVal = pwRef.current?.value || "";
    const pw2Val = pw2Ref.current?.value || "";
    if (pwVal !== pw2Val) { setError("Passwords don't match"); return; }
    if (pwVal.length < 4) { setError("Password must be at least 4 characters"); return; }
    if (!name || !emailVal) { setError("Name and email are required"); return; }
    setBusy(true); setError("");
    const err = await onRegister(name, emailVal, pwVal);
    if (err) { setError(err); setBusy(false); }
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter") mode === "login" ? doLogin() : doRegister();
  };

  return (
    <div style={{ fontFamily: T.font, minHeight: "100vh", background: T.bg, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
      <link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet" />
      <div style={{ ...styles.card, width: "360px", maxWidth: "100%" }}>
        <div style={{ textAlign: "center", marginBottom: "24px" }}>
          <div style={{ fontSize: "26px", fontWeight: 700, color: T.text, letterSpacing: "-0.5px" }}>Lessons</div>
          <div style={{ fontSize: "13px", color: T.textMuted, marginTop: "4px" }}>{mode === "login" ? "Sign in to your account" : "Create your account"}</div>
        </div>
        {mode === "login" ? (
          <div>
            <Field label="Email / Username"><input ref={emailRef} style={styles.input} placeholder="your@email.com" autoFocus onKeyDown={handleKeyDown} /></Field>
            <Field label="Password"><input ref={pwRef} type="password" style={styles.input} placeholder="••••••••" onKeyDown={handleKeyDown} /></Field>
            {error && <div style={{ color: T.warn, fontSize: "13px", marginBottom: "12px" }}>{error}</div>}
            <button onClick={doLogin} disabled={busy} style={{ ...styles.btnPrimary, width: "100%", justifyContent: "center", padding: "10px" }}>{busy ? "Signing in…" : "Sign in"}</button>
          </div>
        ) : (
          <div>
            <Field label="Full Name"><Input value={name} onChange={e => setName(e.target.value)} placeholder="Jane Smith" autoFocus onKeyDown={handleKeyDown} /></Field>
            <Field label="Email"><input ref={emailRef} style={styles.input} placeholder="your@email.com" onKeyDown={handleKeyDown} /></Field>
            <Field label="Password"><input ref={pwRef} type="password" style={styles.input} placeholder="••••••••" onKeyDown={handleKeyDown} /></Field>
            <Field label="Confirm Password"><input ref={pw2Ref} type="password" style={styles.input} placeholder="••••••••" onKeyDown={handleKeyDown} /></Field>
            {error && <div style={{ color: T.warn, fontSize: "13px", marginBottom: "12px" }}>{error}</div>}
            <button onClick={doRegister} disabled={busy} style={{ ...styles.btnPrimary, width: "100%", justifyContent: "center", padding: "10px" }}>{busy ? "Creating account…" : "Create account"}</button>
          </div>
        )}
        <div style={{ textAlign: "center", marginTop: "14px", fontSize: "13px", color: T.textMuted }}>
          {mode === "login"
            ? <>Don't have an account? <button onClick={switchMode} style={{ background: "none", border: "none", color: T.accent, cursor: "pointer", fontFamily: T.font, fontSize: "13px", fontWeight: 600, padding: 0 }}>Register</button></>
            : <>Already have an account? <button onClick={switchMode} style={{ background: "none", border: "none", color: T.accent, cursor: "pointer", fontFamily: T.font, fontSize: "13px", fontWeight: 600, padding: 0 }}>Sign in</button></>
          }
        </div>
        {mode === "login" && <div style={{ fontSize: "11px", color: T.textLight, textAlign: "center", marginTop: "10px" }}>Admin default: admin / admin123</div>}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════
// ADMIN DASHBOARD
// ═══════════════════════════════════════════════
function AdminDashboard({ data, save, user, onLogout }) {
  const [tab, setTab] = useState("overview");
  const mobile = useIsMobile();
  const [menuOpen, setMenuOpen] = useState(false);

  const tabs = [
    { id: "overview", label: "Dashboard", icon: Icons.home },
    { id: "students", label: "Contacts", icon: Icons.users },
    { id: "lessons", label: "Lessons", icon: Icons.calendar },
    { id: "packages", label: "Packages", icon: Icons.package },
    { id: "payments", label: "Payments", icon: Icons.dollar },
    { id: "settings", label: "Settings", icon: Icons.settings },
  ];

  const selectTab = (id) => { setTab(id); setMenuOpen(false); };

  return (
    <div style={{ fontFamily: T.font, minHeight: "100vh", background: T.bg, color: T.text }}>
      <link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet" />
      <GlobalStyles />

      {/* Top bar: studio name + sign out */}
      <div style={{ background: T.surface, borderBottom: `1px solid ${T.border}`, padding: "0 16px", display: "flex", alignItems: "center", justifyContent: "space-between", height: "44px", position: "sticky", top: 0, zIndex: 101 }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          {mobile && <button onClick={() => setMenuOpen(!menuOpen)} style={{ ...styles.btnGhost, padding: "4px" }}><Icon d={Icons.menu} size={20} /></button>}
          <div>
            <div style={{ fontSize: "15px", fontWeight: 700, letterSpacing: "-0.3px" }}>
              {data.settings?.teacherName || "My Studio"}
            </div>
          </div>
        </div>
        <button onClick={onLogout} style={styles.btnGhost}><Icon d={Icons.logout} size={16} />{!mobile && " Sign out"}</button>
      </div>

      {/* Tab nav row — desktop only, below studio name */}
      {!mobile && (
        <div style={{ background: T.surface, borderBottom: `1px solid ${T.border}`, padding: "0 16px", display: "flex", alignItems: "center", position: "sticky", top: "44px", zIndex: 100 }}>
          <nav style={{ display: "flex", gap: "2px" }}>
            {tabs.map(t => (
              <button key={t.id} onClick={() => selectTab(t.id)}
                style={{ ...baseBtn, background: "transparent", color: tab === t.id ? T.accent : T.textMuted, fontSize: "13px", padding: "10px 14px", borderRadius: 0, fontWeight: tab === t.id ? 600 : 500, borderBottom: tab === t.id ? `2px solid ${T.accent}` : "2px solid transparent" }}>
                <Icon d={t.icon} size={14} /> {t.label}
              </button>
            ))}
          </nav>
        </div>
      )}

      {/* Mobile menu */}
      {mobile && menuOpen && (
        <div style={{ background: T.surface, borderBottom: `1px solid ${T.border}`, padding: "4px 8px 8px", position: "sticky", top: "44px", zIndex: 99 }}>
          {tabs.map(t => (
            <button key={t.id} onClick={() => selectTab(t.id)}
              style={{ ...baseBtn, width: "100%", justifyContent: "flex-start", background: tab === t.id ? T.accentLight : "transparent", color: tab === t.id ? T.accent : T.textMuted, padding: "10px 12px", borderRadius: "6px", fontWeight: tab === t.id ? 600 : 500, marginBottom: "2px" }}>
              <Icon d={t.icon} size={16} /> {t.label}
            </button>
          ))}
        </div>
      )}

      <main style={{ maxWidth: "1100px", margin: "0 auto", padding: mobile ? "16px" : "24px" }}>
        {tab === "overview" && <AdminOverview data={data} setTab={selectTab} />}
        {tab === "students" && <AdminStudents data={data} save={save} />}
        {tab === "lessons" && <AdminLessons data={data} save={save} />}
        {tab === "packages" && <AdminPackages data={data} save={save} />}
        {tab === "payments" && <AdminPayments data={data} save={save} />}
        {tab === "settings" && <AdminSettings data={data} save={save} />}
      </main>
    </div>
  );
}

// ─── Admin: Overview ───
function AdminOverview({ data, setTab }) {
  const activeStudents = data.students.filter(s => s.active !== false).length;
  const thisMonth = data.lessons.filter(l => l.date?.startsWith(new Date().toISOString().slice(0, 7)));
  const monthRevenue = data.purchases.filter(p => p.date?.startsWith(new Date().toISOString().slice(0, 7))).reduce((s, p) => s + (p.paid || 0), 0);

  // Per-payer credit balance (can go negative = lessons delivered but unpaid)
  const payerBalances = data.students.filter(s => isPayingType(s.type)).map(st => {
    const bought = data.purchases.filter(p => p.studentId === st.id).reduce((a, p) => a + (p.hours || p.sessions || 0), 0);
    const usedNew = data.lessons.filter(l =>
      l.status !== "cancelled" && l.creditSource && Object.values(l.creditSource).includes(st.id)
    ).reduce((a, l) => a + (l.duration ? l.duration / 60 : 1), 0);
    const usedLegacy = data.lessons.filter(l =>
      l.status !== "cancelled" && !l.creditSource && l.studentIds?.includes(st.id)
    ).reduce((a, l) => a + (l.duration ? l.duration / 60 : 1), 0);
    const used = Math.round((usedNew + usedLegacy) * 100) / 100;
    const balance = Math.round((bought - used) * 100) / 100;
    return { id: st.id, name: st.name, bought, used, balance };
  });

  const totalCredits = payerBalances.reduce((s, b) => s + Math.max(0, b.balance), 0);
  const inDebt = payerBalances.filter(b => b.balance < 0);

  const upcoming = data.lessons.filter(l => l.date >= today() && l.status !== "cancelled").sort((a, b) => a.date.localeCompare(b.date));
  const past = data.lessons.filter(l => l.date < today() && l.status !== "cancelled").sort((a, b) => b.date.localeCompare(a.date));

  const fmtDuration = (mins) => {
    if (!mins) return "";
    const h = Math.floor(mins / 60), m = mins % 60;
    return h > 0 ? (m > 0 ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
  };

  return (
    <div style={{ animation: "fadeIn 0.2s ease" }}>
      <h2 style={{ fontSize: "18px", fontWeight: 700, margin: "0 0 16px" }}>Dashboard</h2>

      <div className="stat-row" style={{ marginBottom: "16px" }}>
        <Stat label="Contacts" value={activeStudents} />
        <Stat label="This Month" value={thisMonth.length} sub="lessons" />
        <Stat label="Revenue" value={currency(monthRevenue)} sub="this month" color={T.accent} />
        <Stat label="Hours Held" value={fmtHours(totalCredits)} sub="prepaid, not yet taught" />
      </div>

      {/* Credit balance summary — always show, flag negatives */}
      {payerBalances.some(b => b.bought > 0 || b.used > 0) && (
        <div style={{ ...styles.card, marginBottom: "16px", padding: "12px 14px" }}>
          <div style={{ fontSize: "11px", fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "8px" }}>Credit balances</div>
          {payerBalances.map(b => {
            const isNeg = b.balance < 0;
            const owed = Math.abs(b.balance);
            const avgPerSession = b.bought > 0
              ? data.purchases.filter(p => p.studentId === b.id).reduce((s, p) => s + (p.paid || 0), 0) / b.bought
              : 0;
            const estValue = avgPerSession > 0 ? Math.round(avgPerSession * owed) : null;
            return (
              <div key={b.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", padding: "5px 0", borderBottom: `1px solid ${T.border}`, fontSize: "12px" }}>
                <span style={{ fontWeight: 500, color: T.text }}>{b.name}</span>
                <div style={{ display: "flex", gap: "10px", alignItems: "center", flexShrink: 0 }}>
                  <span style={{ color: T.textMuted }}>{fmtHours(b.bought)} bought · {fmtHours(b.used)} used</span>
                  <span style={{
                    fontWeight: 700,
                    color: isNeg ? T.warn : b.balance === 0 ? T.textMuted : T.accent,
                    background: isNeg ? T.warnLight : b.balance > 0 ? T.accentLight : "transparent",
                    padding: "1px 7px", borderRadius: "99px",
                  }}>
                    {isNeg ? `${fmtHours(owed)} owed` : `${fmtHours(b.balance)} left`}
                    {isNeg && estValue ? ` ≈ ${currency(estValue)}` : ""}
                  </span>
                </div>
              </div>
            );
          })}
          {inDebt.length > 0 && (
            <div style={{ fontSize: "11px", color: T.warn, marginTop: "8px", fontWeight: 600 }}>
              ⚠ {inDebt.length} contact{inDebt.length > 1 ? "s have" : " has"} attended more sessions than purchased
            </div>
          )}
        </div>
      )}

      {/* Upcoming lessons */}
      <div style={{ ...styles.card, marginBottom: "12px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" }}>
          <h3 style={{ margin: 0, fontSize: "14px", fontWeight: 600 }}>Upcoming lessons</h3>
          <button onClick={() => setTab("lessons")} style={styles.btnGhost}>View all →</button>
        </div>
        {upcoming.length === 0
          ? <div style={{ color: T.textMuted, fontSize: "13px", padding: "4px 0" }}>No upcoming lessons</div>
          : upcoming.slice(0, 5).map(l => {
            const names = (l.studentIds || []).map(id => data.students.find(s => s.id === id)?.name || "?").join(", ");
            return (
              <div key={l.id} style={{ padding: "7px 0", borderBottom: `1px solid ${T.border}` }}>
                <Row left={<span style={{ fontWeight: 600 }}>{l.title || l.type}</span>} right={<span style={{ fontSize: "12px", color: T.textMuted }}>{fmt(l.date)} · {l.time}</span>} />
                <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "1px" }}>{names}{l.duration ? ` · ${fmtDuration(l.duration)}` : ""}</div>
              </div>
            );
          })
        }
        {upcoming.length > 5 && <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "8px" }}>+{upcoming.length - 5} more upcoming</div>}
      </div>

      {/* Recent past lessons */}
      <div style={styles.card}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" }}>
          <h3 style={{ margin: 0, fontSize: "14px", fontWeight: 600 }}>Recent lessons</h3>
          <button onClick={() => setTab("lessons")} style={styles.btnGhost}>View all →</button>
        </div>
        {past.length === 0
          ? <div style={{ color: T.textMuted, fontSize: "13px", padding: "4px 0" }}>No past lessons yet</div>
          : past.slice(0, 5).map(l => {
            const names = (l.studentIds || []).map(id => data.students.find(s => s.id === id)?.name || "?").join(", ");
            return (
              <div key={l.id} style={{ padding: "7px 0", borderBottom: `1px solid ${T.border}` }}>
                <Row left={<span style={{ color: T.textMuted }}>{l.title || l.type}</span>} right={<span style={{ fontSize: "12px", color: T.textLight }}>{fmt(l.date)}</span>} />
                <div style={{ fontSize: "12px", color: T.textLight, marginTop: "1px" }}>{names}{l.duration ? ` · ${fmtDuration(l.duration)}` : ""}</div>
              </div>
            );
          })
        }
        {past.length > 5 && <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "8px" }}>+{past.length - 5} more</div>}
      </div>

      {/* Revenue history */}
      {data.purchases.length > 0 && <RevenuePanel purchases={data.purchases} students={data.students} />}
    </div>
  );
}

function RevenuePanel({ purchases, students }) {
  const months = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() - i);
    const key = d.toISOString().slice(0, 7);
    const label = d.toLocaleDateString("en-GB", { month: "short", year: "2-digit" });
    const total = purchases.filter(p => (p.date || "").startsWith(key)).reduce((s, p) => s + (p.paid || 0), 0);
    months.push({ key, label, total });
  }

  const maxRevenue = Math.max(...months.map(m => m.total), 1);
  const allTimeTotal = purchases.reduce((s, p) => s + (p.paid || 0), 0);
  const currentMonthKey = new Date().toISOString().slice(0, 7);

  const thisMonthPurchases = purchases.filter(p => (p.date || "").startsWith(currentMonthKey));
  const byContact = Object.values(
    thisMonthPurchases.reduce((acc, p) => {
      if (!acc[p.studentId]) acc[p.studentId] = { name: students.find(s => s.id === p.studentId)?.name || "Unknown", total: 0 };
      acc[p.studentId].total += p.paid || 0;
      return acc;
    }, {})
  ).sort((a, b) => b.total - a.total);

  return (
    <div style={{ ...styles.card, marginTop: "12px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: "16px" }}>
        <h3 style={{ margin: 0, fontSize: "14px", fontWeight: 600 }}>Revenue</h3>
        <span style={{ fontSize: "12px", color: T.textMuted }}>All time: <span style={{ fontWeight: 600, color: T.text }}>{currency(allTimeTotal)}</span></span>
      </div>

      <div style={{ display: "flex", alignItems: "flex-end", gap: "6px", height: "80px", marginBottom: "6px" }}>
        {months.map(m => {
          const isCurrentMonth = m.key === currentMonthKey;
          const heightPct = m.total > 0 ? Math.max(8, Math.round((m.total / maxRevenue) * 100)) : 3;
          return (
            <div key={m.key} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: "4px", height: "100%", justifyContent: "flex-end" }}>
              {m.total > 0 && (
                <div style={{ fontSize: "9px", color: T.textMuted, fontFamily: T.fontMono }}>
                  {currency(m.total)}
                </div>
              )}
              <div style={{
                width: "100%", borderRadius: "4px 4px 0 0",
                height: `${heightPct}%`,
                background: isCurrentMonth ? T.accent : m.total > 0 ? T.accentLight : T.border,
                transition: "height 0.3s ease",
              }} />
            </div>
          );
        })}
      </div>
      <div style={{ display: "flex", gap: "6px", marginBottom: "4px" }}>
        {months.map(m => (
          <div key={m.key} style={{ flex: 1, textAlign: "center", fontSize: "10px", color: m.key === currentMonthKey ? T.accent : T.textLight, fontWeight: m.key === currentMonthKey ? 600 : 400 }}>
            {m.label}
          </div>
        ))}
      </div>

      {byContact.length > 0 && (
        <div style={{ marginTop: "14px", borderTop: `1px solid ${T.border}`, paddingTop: "12px" }}>
          <div style={{ fontSize: "11px", fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "8px" }}>This month</div>
          {byContact.map(c => (
            <div key={c.name} style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", marginBottom: "5px" }}>
              <span style={{ color: T.text }}>{c.name}</span>
              <span style={{ fontWeight: 600, color: T.accent, fontFamily: T.fontMono }}>{currency(c.total)}</span>
            </div>
          ))}
        </div>
      )}
      {byContact.length === 0 && (
        <div style={{ marginTop: "10px", fontSize: "12px", color: T.textMuted }}>No payments recorded this month.</div>
      )}
    </div>
  );
}

// ─── Contact type helpers ───
const CONTACT_TYPES = [
  { value: "solo", label: "Independent Student", desc: "Pays for and attends their own lessons" },
  { value: "payer", label: "Sponsor", desc: "Pays for others' lessons but doesn't attend themselves" },
  { value: "payer-student", label: "Sponsor + Student", desc: "Pays and also attends lessons from the same package" },
  { value: "secondary", label: "Student – Dependent", desc: "Attends lessons; credits drawn from a sponsor's package" },
];
const isPayingType = (t) => !t || t === "solo" || t === "payer" || t === "payer-student";
const canAttend = (t) => !t || t === "solo" || t === "payer-student" || t === "secondary";
const typeLabel = (t) => CONTACT_TYPES.find(c => c.value === t)?.label || "Independent Student";
const typeBadgeColor = (t) => ({
  solo: [T.accent, T.accentLight],
  payer: ["#6B7280", "#F3F4F6"],
  "payer-student": ["#7C5CBF", "#F0EBFF"],
  secondary: ["#B07830", "#FFF5E6"],
}[t] || [T.accent, T.accentLight]);

// ─── Admin: Students ───
function AdminStudents({ data, save }) {
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState(null);
  const [search, setSearch] = useState("");
  const [filterType, setFilterType] = useState("all");
  const emptyForm = { name: "", email: "", phone: "", notes: "", password: "", type: "solo", payerIds: [] };
  const [form, setForm] = useState(emptyForm);

  const payers = data.students.filter(s => isPayingType(s.type));

  const filtered = data.students.filter(s => {
    const matchSearch = s.name?.toLowerCase().includes(search.toLowerCase()) || s.email?.toLowerCase().includes(search.toLowerCase());
    const matchType = filterType === "all" || s.type === filterType || (!s.type && filterType === "solo");
    return matchSearch && matchType;
  });

  // Hours purchased by a payer
  const getPayerHoursBought = (payerId) =>
    data.purchases.filter(p => p.studentId === payerId).reduce((a, p) => a + (p.hours || p.sessions || 0), 0);

  // Hours used from a payer's pool (sum of lesson durations billed to them)
  const getPayerHoursUsed = (payerId) =>
    data.lessons.filter(l => l.status !== "cancelled" && (
      (l.creditSource && Object.values(l.creditSource).includes(payerId)) ||
      (!l.creditSource && l.studentIds?.includes(payerId))
    )).reduce((a, l) => a + (l.duration ? l.duration / 60 : 1), 0);

  const getPayerCredits = (payerId) => {
    const bought = getPayerHoursBought(payerId);
    const used = getPayerHoursUsed(payerId);
    return Math.round((bought - used) * 100) / 100;
  };

  // Hours for a solo student
  const getSoloCredits = (sid) => {
    const bought = data.purchases.filter(p => p.studentId === sid).reduce((a, p) => a + (p.hours || p.sessions || 0), 0);
    const used = data.lessons.filter(l => l.studentIds?.includes(sid) && l.status !== "cancelled" && (!l.creditSource || l.creditSource[sid] === sid))
      .reduce((a, l) => a + (l.duration ? l.duration / 60 : 1), 0);
    return Math.round((bought - used) * 100) / 100;
  };

  const getDisplayCredits = (s) => {
    if (!s.type || s.type === "solo") return getSoloCredits(s.id);
    if (s.type === "payer" || s.type === "payer-student") return getPayerCredits(s.id);
    return null; // secondaries show payer info instead
  };

  const saveStudent = async () => {
    const isSecondary = form.type === "secondary";
    const hasEmail = !!form.email;
    const pwHash = (!isSecondary && hasEmail) ? (form.password ? await hash(form.password) : (editing ? data.users.find(u => u.id === editing.id)?.passwordHash : await hash("welcome123"))) : null;

    if (editing) {
      const updatedStudents = data.students.map(s => s.id === editing.id
        ? { ...s, name: form.name, email: form.email, phone: form.phone, notes: form.notes, type: form.type, payerIds: form.payerIds }
        : s);
      let updatedUsers;
      if (isSecondary || !hasEmail) {
        // Remove user record — no login needed
        updatedUsers = data.users.filter(u => u.id !== editing.id);
      } else {
        updatedUsers = data.users.map(u => u.id === editing.id ? { ...u, name: form.name, email: form.email, ...(form.password ? { passwordHash: pwHash } : {}) } : u);
        // If switching to a paying type with email and no user record exists, create one
        if (!data.users.find(u => u.id === editing.id)) {
          updatedUsers = [...updatedUsers, { id: editing.id, name: form.name, email: form.email, role: "client", passwordHash: pwHash }];
        }
      }
      await save({ ...data, students: updatedStudents, users: updatedUsers });
    } else {
      const id = uid();
      const newStudent = { id, name: form.name, email: form.email, phone: form.phone, notes: form.notes, type: form.type, payerIds: form.payerIds, active: true, createdAt: new Date().toISOString() };
      const newUsers = (!isSecondary && hasEmail)
        ? [...data.users, { id, name: form.name, email: form.email, role: "client", passwordHash: pwHash }]
        : data.users;
      await save({ ...data, students: [...data.students, newStudent], users: newUsers });
    }
    setShowAdd(false); setEditing(null); setForm(emptyForm);
  };

  const openEdit = (s) => {
    setEditing(s);
    setForm({ name: s.name, email: s.email || "", phone: s.phone || "", notes: s.notes || "", password: "", type: s.type || "solo", payerIds: s.payerIds || [] });
    setShowAdd(true);
  };

  const togglePayerId = (id) => setForm(f => ({ ...f, payerIds: f.payerIds.includes(id) ? f.payerIds.filter(x => x !== id) : [...f.payerIds, id] }));

  const typeFilterBtns = [{ value: "all", label: "All" }, ...CONTACT_TYPES.map(c => ({ value: c.value, label: c.label.split(" ")[0] + (c.value === "payer-student" ? "+" : c.value === "secondary" ? "–Dep" : "") }))];

  const [expanded, setExpanded] = useState(null);

  // All attendee IDs whose credits come from a given payer
  const getGroupMemberIds = (payerId) =>
    data.students.filter(s => s.type === "secondary" && (s.payerIds || []).includes(payerId)).map(s => s.id);

  // Lessons relevant to a contact (as attendee or credit source)
  const getContactLessons = (s) => {
    if (s.type === "secondary") {
      return data.lessons.filter(l => l.studentIds?.includes(s.id) && l.status !== "cancelled");
    }
    if (isPayingType(s.type)) {
      const memberIds = [s.id, ...getGroupMemberIds(s.id)];
      return data.lessons.filter(l =>
        l.status !== "cancelled" &&
        l.studentIds?.some(sid => memberIds.includes(sid)) &&
        (
          (l.creditSource && Object.values(l.creditSource).includes(s.id)) ||
          (l.studentIds?.includes(s.id) && !l.creditSource)
        )
      );
    }
    return [];
  };

  // Per-dependent credit usage breakdown for a sponsor
  const getDependentBreakdown = (payerId) => {
    const members = data.students.filter(s => s.type === "secondary" && (s.payerIds || []).includes(payerId));
    return members.map(m => {
      const used = data.lessons.filter(l =>
        l.status !== "cancelled" && l.studentIds?.includes(m.id) &&
        l.creditSource && l.creditSource[m.id] === payerId
      ).reduce((a, l) => a + (l.duration ? l.duration / 60 : 1), 0);
      return { name: m.name, used: Math.round(used * 100) / 100 };
    });
  };

  return (
    <div style={{ animation: "fadeIn 0.2s ease" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px", gap: "8px", flexWrap: "wrap" }}>
        <h2 style={{ fontSize: "18px", fontWeight: 700, margin: 0 }}>Contacts</h2>
        <button onClick={() => { setEditing(null); setForm(emptyForm); setShowAdd(true); }} style={styles.btnPrimary}><Icon d={Icons.plus} size={15} /> Add</button>
      </div>
      <div style={{ marginBottom: "8px" }}><Input placeholder="Search…" value={search} onChange={e => setSearch(e.target.value)} /></div>
      <div style={{ display: "flex", gap: "4px", marginBottom: "12px", flexWrap: "wrap" }}>
        {typeFilterBtns.map(f => (
          <button key={f.value} onClick={() => setFilterType(f.value)}
            style={{ ...baseBtn, fontSize: "12px", padding: "4px 10px", background: filterType === f.value ? T.accentLight : "transparent", color: filterType === f.value ? T.accent : T.textMuted }}>
            {f.label}
          </button>
        ))}
      </div>

      {filtered.length === 0
        ? <EmptyState icon={Icons.users} message="No contacts found." />
        : filtered.map(s => {
          const [tc, tbg] = typeBadgeColor(s.type);
          const credits = getDisplayCredits(s);
          const myPayers = s.type === "secondary" ? (s.payerIds || []).map(pid => data.students.find(st => st.id === pid)?.name).filter(Boolean) : [];
          const isExpanded = expanded === s.id;
          const lessons = isExpanded ? getContactLessons(s) : [];
          const upcomingLessons = lessons.filter(l => l.date >= today()).sort((a, b) => a.date.localeCompare(b.date));
          const pastLessons = lessons.filter(l => l.date < today()).sort((a, b) => b.date.localeCompare(a.date));
          const dependentBreakdown = isExpanded && isPayingType(s.type) ? getDependentBreakdown(s.id) : [];
          const totalPurchased = isExpanded ? data.purchases.filter(p => p.studentId === s.id).reduce((a, p) => a + (p.hours || p.sessions || 0), 0) : 0;

          return (
            <div key={s.id} style={{ ...styles.card, marginBottom: "8px", padding: 0, overflow: "hidden" }}>
              {/* Header row — always visible, click to expand */}
              <div onClick={() => setExpanded(isExpanded ? null : s.id)}
                style={{ padding: "12px 14px", cursor: "pointer", display: "flex", flexDirection: "column", gap: "3px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                  <span style={{ fontWeight: 600, fontSize: "13px" }}>{s.name}</span>
                  <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                    <span style={styles.badge(tc, tbg)}>{typeLabel(s.type)}</span>
                    {credits !== null && <span style={styles.badge(credits > 0 ? T.accent : T.warn, credits > 0 ? T.accentLight : T.warnLight)}>{fmtHours(credits)}</span>}
                    <span style={{ fontSize: "12px", color: T.textLight, marginLeft: "2px" }}>{isExpanded ? "▲" : "▼"}</span>
                  </div>
                </div>
                <div style={{ fontSize: "12px", color: T.textMuted }}>
                  {s.type === "secondary"
                    ? myPayers.length > 0 ? `Sponsor: ${myPayers.join(", ")}` : "No sponsor linked"
                    : s.email || "No login"}
                </div>
              </div>

              {/* Expanded detail panel */}
              {isExpanded && (
                <div style={{ borderTop: `1px solid ${T.border}`, padding: "12px 14px", background: T.surfaceAlt, display: "flex", flexDirection: "column", gap: "12px" }}>

                  {/* Credits breakdown for paying types */}
                  {isPayingType(s.type) && credits !== null && (
                    <div>
                      <div style={{ fontSize: "11px", fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "6px" }}>Credits</div>
                      <div style={{ display: "flex", gap: "16px", fontSize: "12px", marginBottom: dependentBreakdown.length > 0 ? "8px" : 0 }}>
                        <span><span style={{ fontWeight: 600 }}>{fmtHours(totalPurchased)}</span> <span style={{ color: T.textMuted }}>purchased</span></span>
                        <span><span style={{ fontWeight: 600 }}>{fmtHours(Math.round((totalPurchased - credits) * 100) / 100)}</span> <span style={{ color: T.textMuted }}>used</span></span>
                        <span><span style={{ fontWeight: 600, color: credits > 0 ? T.accent : T.warn }}>{fmtHours(credits)}</span> <span style={{ color: T.textMuted }}>remaining</span></span>
                      </div>
                      {dependentBreakdown.length > 0 && (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                          {s.type === "payer-student" && (
                            <span style={{ fontSize: "11px", background: T.surface, border: `1px solid ${T.border}`, borderRadius: "99px", padding: "2px 8px", color: T.textMuted }}>
                              {s.name}: {(totalPurchased - credits) - dependentBreakdown.reduce((a, d) => a + d.used, 0)} used
                            </span>
                          )}
                          {dependentBreakdown.map(d => (
                            <span key={d.name} style={{ fontSize: "11px", background: T.surface, border: `1px solid ${T.border}`, borderRadius: "99px", padding: "2px 8px", color: T.textMuted }}>
                              {d.name}: {fmtHours(d.used)} used
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Upcoming lessons */}
                  {upcomingLessons.length > 0 && (
                    <div>
                      <div style={{ fontSize: "11px", fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "5px" }}>Upcoming</div>
                      {upcomingLessons.slice(0, 3).map(l => {
                        const attendees = (l.studentIds || []).map(id => data.students.find(st => st.id === id)?.name).filter(Boolean);
                        return (
                          <div key={l.id} style={{ fontSize: "12px", padding: "4px 0", borderBottom: `1px solid ${T.border}`, display: "flex", justifyContent: "space-between", gap: "8px" }}>
                            <span style={{ color: T.text }}>{l.title || l.type}{attendees.length > 1 ? ` · ${attendees.join(", ")}` : ""}</span>
                            <span style={{ color: T.textMuted, flexShrink: 0 }}>{fmt(l.date)} {l.time}</span>
                          </div>
                        );
                      })}
                      {upcomingLessons.length > 3 && <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "4px" }}>+{upcomingLessons.length - 3} more</div>}
                    </div>
                  )}

                  {/* Past lessons */}
                  {pastLessons.length > 0 && (
                    <div>
                      <div style={{ fontSize: "11px", fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "5px" }}>Past</div>
                      {pastLessons.slice(0, 3).map(l => {
                        const attendees = (l.studentIds || []).map(id => data.students.find(st => st.id === id)?.name).filter(Boolean);
                        return (
                          <div key={l.id} style={{ fontSize: "12px", padding: "4px 0", borderBottom: `1px solid ${T.border}`, display: "flex", justifyContent: "space-between", gap: "8px" }}>
                            <span style={{ color: T.textMuted }}>{l.title || l.type}{attendees.length > 1 ? ` · ${attendees.join(", ")}` : ""}</span>
                            <span style={{ color: T.textLight, flexShrink: 0 }}>{fmt(l.date)}</span>
                          </div>
                        );
                      })}
                      {pastLessons.length > 3 && <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "4px" }}>+{pastLessons.length - 3} more</div>}
                    </div>
                  )}

                  {upcomingLessons.length === 0 && pastLessons.length === 0 && (
                    <div style={{ fontSize: "12px", color: T.textMuted }}>No lessons recorded yet.</div>
                  )}

                  {/* Edit button */}
                  <button onClick={e => { e.stopPropagation(); openEdit(s); }}
                    style={{ ...styles.btnSecondary, alignSelf: "flex-start", fontSize: "12px", padding: "6px 12px" }}>
                    <Icon d={Icons.edit} size={13} /> Edit contact
                  </button>
                </div>
              )}
            </div>
          );
        })
      }

      <Modal open={showAdd} onClose={() => { setShowAdd(false); setEditing(null); }} title={editing ? "Edit Contact" : "Add Contact"}>
        <Field label="Contact Type">
          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            {CONTACT_TYPES.map(ct => (
              <label key={ct.value} style={{ display: "flex", alignItems: "flex-start", gap: "10px", padding: "10px 12px", border: `1px solid ${form.type === ct.value ? T.accent : T.border}`, borderRadius: T.radius, cursor: "pointer", background: form.type === ct.value ? T.accentLight : T.surface }}>
                <input type="radio" name="contactType" value={ct.value} checked={form.type === ct.value} onChange={() => setForm(f => ({ ...f, type: ct.value, payerIds: ct.value !== "secondary" ? [] : (f.payerIds.length === 0 && payers.length === 1 ? [payers[0].id] : f.payerIds) }))} style={{ marginTop: "2px", accentColor: T.accent }} />
                <div>
                  <div style={{ fontSize: "13px", fontWeight: 600, color: T.text }}>{ct.label}</div>
                  <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "1px" }}>{ct.desc}</div>
                </div>
              </label>
            ))}
          </div>
        </Field>

        <Field label="Full Name"><Input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Jane Smith" autoFocus /></Field>

        {form.type !== "secondary" && <>
          <Field label="Email (login) — optional"><Input value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} placeholder="jane@example.com" /></Field>
          {form.email && <Field label={editing ? "New Password (blank = keep)" : "Password"}><Input type="password" value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} placeholder={editing ? "••••••••" : "welcome123"} /></Field>}
          {!form.email && !editing && <div style={{ fontSize: "12px", color: T.textMuted, marginBottom: "14px" }}>No email = no portal login for this contact.</div>}
        </>}

        <Field label="Phone"><Input value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} placeholder="+971 …" /></Field>

        {form.type === "secondary" && (
          <Field label="Linked Sponsor(s)">
            {payers.length === 0
              ? <div style={{ fontSize: "13px", color: T.textMuted }}>No sponsors yet — add a Sponsor-type contact first.</div>
              : <>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "6px" }}>
                  {payers.map(p => {
                    const selected = form.payerIds.includes(p.id);
                    return (
                      <button key={p.id} onClick={() => togglePayerId(p.id)}
                        style={{ ...baseBtn, fontSize: "12px", padding: "6px 12px",
                          background: selected ? T.accent : T.surface,
                          color: selected ? "#fff" : T.textMuted,
                          border: `2px solid ${selected ? T.accent : T.border}`,
                          fontWeight: selected ? 600 : 400,
                        }}>
                        {selected ? "✓ " : ""}{p.name}
                      </button>
                    );
                  })}
                </div>
                {form.payerIds.length === 0 && (
                  <div style={{ fontSize: "11px", color: T.warn }}>⚠ Tap a sponsor to link them — none selected yet.</div>
                )}
              </>
            }
          </Field>
        )}

        <Field label="Notes"><Input value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} placeholder="Any notes…" /></Field>
        <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", marginTop: "8px" }}>
          <button onClick={() => { setShowAdd(false); setEditing(null); }} style={styles.btnSecondary}>Cancel</button>
          <button onClick={saveStudent}
            disabled={!form.name}
            style={{ ...styles.btnPrimary, opacity: !form.name ? 0.5 : 1 }}>
            {editing ? "Update" : "Add"}
          </button>
        </div>
      </Modal>
    </div>
  );
}

// ─── Admin: Lessons ───
function AdminLessons({ data, save }) {
  const [showAdd, setShowAdd] = useState(false);
  const emptyForm = { title: "", type: "private", date: today(), time: "10:00", duration: 60, studentIds: [], creditSource: {}, notes: "", status: "scheduled" };
  const [form, setForm] = useState(emptyForm);
  const [editing, setEditing] = useState(null);
  const [filter, setFilter] = useState("upcoming");

  // Build list of all attendable people (solo, payer-student, secondary)
  const attendees = data.students.filter(s => canAttend(s.type));

  // For a given attendee, who can pay? (their payers, or themselves if solo/payer-student)
  const getPossiblePayers = (student) => {
    if (!student.type || student.type === "solo" || student.type === "payer-student") return [student];
    if (student.type === "secondary") {
      return (student.payerIds || []).map(pid => data.students.find(s => s.id === pid)).filter(Boolean);
    }
    return [];
  };

  const lessons = useMemo(() => {
    let ls = [...data.lessons];
    if (filter === "upcoming") ls = ls.filter(l => l.date >= today());
    else if (filter === "past") ls = ls.filter(l => l.date < today());
    return ls.sort((a, b) => filter === "past" ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date));
  }, [data.lessons, filter]);

  const saveLesson = async () => {
    if (editing) {
      await save({ ...data, lessons: data.lessons.map(l => l.id === editing.id ? { ...l, ...form } : l) });
    } else {
      await save({ ...data, lessons: [...data.lessons, { id: uid(), ...form, createdAt: new Date().toISOString() }] });
    }
    setShowAdd(false); setEditing(null); setForm(emptyForm);
  };

  const openEdit = (l) => {
    setEditing(l);
    setForm({ title: l.title || "", type: l.type, date: l.date, time: l.time || "10:00", duration: l.duration || 60, studentIds: l.studentIds || [], creditSource: l.creditSource || {}, notes: l.notes || "", status: l.status || "scheduled" });
    setShowAdd(true);
  };

  const toggleStudent = (id) => {
    setForm(f => {
      const included = f.studentIds.includes(id);
      const newIds = included ? f.studentIds.filter(x => x !== id) : [...f.studentIds, id];
      const newCredit = { ...f.creditSource };
      if (included) {
        delete newCredit[id];
      } else {
        // Auto-assign payer if unambiguous
        const s = data.students.find(st => st.id === id);
        const payers = getPossiblePayers(s);
        if (payers.length === 1) newCredit[id] = payers[0].id;
        // else left blank — user must choose
      }
      return { ...f, studentIds: newIds, creditSource: newCredit };
    });
  };

  const setCreditSource = (attendeeId, payerId) => {
    setForm(f => ({ ...f, creditSource: { ...f.creditSource, [attendeeId]: payerId } }));
  };

  // Auto-select all attendees for a payer and set creditSource
  const selectPayerGroup = (payerId) => {
    if (!payerId) return;
    const payer = data.students.find(s => s.id === payerId);
    if (!payer) return;
    setForm(f => {
      const newIds = [...f.studentIds];
      const newCredit = { ...f.creditSource };
      // Add the payer themselves if they can attend
      if (canAttend(payer.type) && !newIds.includes(payerId)) {
        newIds.push(payerId);
        newCredit[payerId] = payerId;
      }
      // Add all their dependents
      const dependents = data.students.filter(s => s.type === "secondary" && (s.payerIds || []).includes(payerId));
      dependents.forEach(d => {
        if (!newIds.includes(d.id)) newIds.push(d.id);
        newCredit[d.id] = payerId;
      });
      return { ...f, studentIds: newIds, creditSource: newCredit };
    });
  };

  // All payers (for the quick-add selector)
  const payers = data.students.filter(s => isPayingType(s.type));

  const [confirmDelete, setConfirmDelete] = useState(null);

  const deleteLesson = async (id) => {
    await save({ ...data, lessons: data.lessons.filter(l => l.id !== id) });
    setConfirmDelete(null);
  };

  const duplicateLesson = (l) => {
    setEditing(null);
    setForm({ title: l.title || "", type: l.type, date: today(), time: l.time || "10:00", duration: l.duration || 60, studentIds: l.studentIds || [], creditSource: l.creditSource || {}, notes: l.notes || "", status: "scheduled" });
    setShowAdd(true);
  };

  const statusColors = { scheduled: [T.accent, T.accentLight], completed: ["#6B7280", "#F3F4F6"], cancelled: [T.warn, T.warnLight] };

  return (
    <div style={{ animation: "fadeIn 0.2s ease" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px", gap: "8px", flexWrap: "wrap" }}>
        <h2 style={{ fontSize: "18px", fontWeight: 700, margin: 0 }}>Lessons</h2>
        <button onClick={() => { setEditing(null); setForm(emptyForm); setShowAdd(true); }} style={styles.btnPrimary}><Icon d={Icons.plus} size={15} /> Add</button>
      </div>
      <div style={{ display: "flex", gap: "4px", marginBottom: "12px" }}>
        {["upcoming", "past", "all"].map(f => (
          <button key={f} onClick={() => setFilter(f)} style={{ ...baseBtn, background: filter === f ? T.accentLight : "transparent", color: filter === f ? T.accent : T.textMuted, fontSize: "13px", textTransform: "capitalize", padding: "6px 12px" }}>{f}</button>
        ))}
      </div>

      {lessons.length === 0
        ? <EmptyState icon={Icons.calendar} message="No lessons found." />
        : lessons.map(l => {
          const names = (l.studentIds || []).map(id => data.students.find(s => s.id === id)?.name).filter(Boolean).join(", ") || "No students";
          const [sc, sbg] = statusColors[l.status] || statusColors.scheduled;
          const fmtDur = (m) => { if (!m) return ""; const h = Math.floor(m/60), mn = m%60; return h > 0 ? (mn > 0 ? `${h}h ${mn}m` : `${h}h`) : `${m}m`; };
          return (
            <ListCard key={l.id}>
              <div onClick={() => openEdit(l)} style={{ cursor: "pointer" }}>
                <Row left={l.title || l.type} right={<span style={styles.badge(sc, sbg)}>{l.status}</span>} bold />
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", color: T.textMuted, marginTop: "3px", gap: "8px", flexWrap: "wrap" }}>
                  <span>{names}</span>
                  <span>{fmt(l.date)} · {l.time}{l.duration ? ` · ${fmtDur(l.duration)}` : ""}</span>
                </div>
              </div>
              <div style={{ display: "flex", gap: "6px", marginTop: "8px", paddingTop: "8px", borderTop: `1px solid ${T.border}` }}>
                <button onClick={() => openEdit(l)} style={{ ...styles.btnGhost, fontSize: "12px", padding: "4px 8px" }}><Icon d={Icons.edit} size={13} /> Edit</button>
                <button onClick={() => duplicateLesson(l)} style={{ ...styles.btnGhost, fontSize: "12px", padding: "4px 8px" }}>⧉ Duplicate</button>
                <button onClick={() => setConfirmDelete(l.id)} style={{ ...styles.btnGhost, fontSize: "12px", padding: "4px 8px", color: T.warn }}>Delete</button>
              </div>
            </ListCard>
          );
        })
      }

      {/* Delete confirmation */}
      <Modal open={!!confirmDelete} onClose={() => setConfirmDelete(null)} title="Delete lesson?">
        <p style={{ fontSize: "13px", color: T.textMuted, margin: "0 0 16px" }}>
          This permanently removes the lesson record. Credits used for this lesson will be returned to the contact's balance.
        </p>
        <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
          <button onClick={() => setConfirmDelete(null)} style={styles.btnSecondary}>Cancel</button>
          <button onClick={() => deleteLesson(confirmDelete)} style={{ ...styles.btnPrimary, background: T.warn }}>Delete</button>
        </div>
      </Modal>

      <Modal open={showAdd} onClose={() => { setShowAdd(false); setEditing(null); }} title={editing ? "Edit Lesson" : "Add Lesson"}>
        <FormGrid>
          <Field label="Title"><Input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="Voice coaching" autoFocus /></Field>
          <Field label="Type">
            <Select value={form.type} onChange={e => setForm({ ...form, type: e.target.value })}>
              <option value="private">Private</option><option value="group">Group</option>
            </Select>
          </Field>
          <Field label="Date"><Input type="date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} /></Field>
          <Field label="Time"><Input type="time" value={form.time} onChange={e => setForm({ ...form, time: e.target.value })} /></Field>
          <Field label="Duration">
            <Select value={form.duration} onChange={e => setForm({ ...form, duration: Number(e.target.value) })}>
              {[15,30,45,60,75,90,105,120,135,150,165,180,210,240].map(m => {
                const h = Math.floor(m/60), mins = m%60;
                const label = h > 0 ? (mins > 0 ? `${h}h ${mins}min` : `${h}h`) : `${m}min`;
                return <option key={m} value={m}>{label}</option>;
              })}
            </Select>
          </Field>
          <Field label="Status">
            <Select value={form.status} onChange={e => setForm({ ...form, status: e.target.value })}>
              <option value="scheduled">Scheduled</option><option value="completed">Completed</option><option value="cancelled">Cancelled</option>
            </Select>
          </Field>
        </FormGrid>

        <Field label="Attendees">
          {/* Quick-add: select a payer to auto-populate their whole group */}
          {payers.length > 0 && (
            <div style={{ marginBottom: "10px", display: "flex", alignItems: "center", gap: "8px" }}>
              <span style={{ fontSize: "12px", color: T.textMuted, flexShrink: 0 }}>Quick-add group:</span>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
                {payers.map(p => {
                  const dependents = data.students.filter(s => s.type === "secondary" && (s.payerIds || []).includes(p.id));
                  const groupSize = (canAttend(p.type) ? 1 : 0) + dependents.length;
                  return (
                    <button key={p.id} onClick={() => selectPayerGroup(p.id)}
                      style={{ ...baseBtn, fontSize: "11px", padding: "4px 9px", background: T.surfaceAlt, color: T.text, border: `1px solid ${T.border}` }}>
                      {p.name}{groupSize > 1 ? ` +${groupSize - 1}` : ""}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "8px" }}>
            {attendees.map(s => {
              const [tc, tbg] = typeBadgeColor(s.type);
              const selected = form.studentIds.includes(s.id);
              return (
                <button key={s.id} onClick={() => toggleStudent(s.id)}
                  style={{ ...baseBtn, fontSize: "12px", padding: "5px 10px", background: selected ? T.accent : T.surfaceAlt, color: selected ? "#fff" : T.text, border: `1px solid ${selected ? T.accent : T.border}` }}>
                  {selected ? "✓ " : ""}{s.name}
                  <span style={{ ...styles.badge(selected ? "rgba(255,255,255,0.8)" : tc, selected ? "rgba(255,255,255,0.15)" : tbg), fontSize: "10px", padding: "1px 5px" }}>
                    {typeLabel(s.type).split(" ")[0]}
                  </span>
                </button>
              );
            })}
            {attendees.length === 0 && <span style={{ fontSize: "13px", color: T.textMuted }}>Add contacts first</span>}
          </div>

          {/* Credit source selectors for selected attendees that need one */}
          {form.studentIds.length > 0 && (
            <div style={{ borderTop: `1px solid ${T.border}`, paddingTop: "10px", marginTop: "4px" }}>
              <div style={{ fontSize: "11px", fontWeight: 600, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "8px" }}>Bill credits to</div>
              {form.studentIds.map(sid => {
                const s = data.students.find(st => st.id === sid);
                if (!s) return null;
                const possiblePayers = getPossiblePayers(s);
                if (possiblePayers.length <= 1) {
                  // Auto — just show confirmation
                  const payerName = possiblePayers[0]?.name || s.name;
                  return (
                    <div key={sid} style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", marginBottom: "6px", color: T.textMuted }}>
                      <span style={{ fontWeight: 500, color: T.text }}>{s.name}</span>
                      <span>→ {payerName}</span>
                    </div>
                  );
                }
                // Ambiguous — must choose
                return (
                  <div key={sid} style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "8px" }}>
                    <span style={{ fontSize: "13px", fontWeight: 500, color: T.text, minWidth: "80px" }}>{s.name}</span>
                    <Select value={form.creditSource[sid] || ""} onChange={e => setCreditSource(sid, e.target.value)} style={{ fontSize: "12px", padding: "5px 8px" }}>
                      <option value="">Choose payer…</option>
                      {possiblePayers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </Select>
                  </div>
                );
              })}
            </div>
          )}
        </Field>

        <Field label="Notes"><Input value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} placeholder="Any notes…" /></Field>
        <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", marginTop: "8px" }}>
          <button onClick={() => { setShowAdd(false); setEditing(null); }} style={styles.btnSecondary}>Cancel</button>
          <button onClick={saveLesson} style={styles.btnPrimary}>{editing ? "Update" : "Add Lesson"}</button>
        </div>
      </Modal>
    </div>
  );
}

// ─── Admin: Packages ───
// The packages list supports two item kinds:
//   { kind:"package", id }  — an actual package
//   { kind:"section", id, label }  — a named divider / group header
// Both live in data.packageOrder (an ordered array).
// data.packages holds the package objects themselves.

function AdminPackages({ data, save }) {
  const [pkgTab, setPkgTab] = useState("active");
  const [showAdd, setShowAdd] = useState(false);
  const [showSection, setShowSection] = useState(false);
  const [editing, setEditing] = useState(null);
  const [editingSection, setEditingSection] = useState(null);
  const [sectionLabel, setSectionLabel] = useState("");
  const [form, setForm] = useState({ name: "", type: "single", lessonType: "private", hours: 1, price: 0, currency: "AED" });
  const [dragIdx, setDragIdx] = useState(null);
  const [dragOver, setDragOver] = useState(null);

  const orderedItems = useMemo(() => {
    if (data.packageOrder?.length) return data.packageOrder;
    return data.packages.map(p => ({ kind: "package", id: p.id }));
  }, [data.packageOrder, data.packages]);

  // Check if a package has any purchases linked to it
  const hasLinkedPurchases = (pkgId) => data.purchases?.some(p => p.packageId === pkgId);

  const savePackage = async () => {
    if (editing) {
      const updated = data.packages.map(p => p.id === editing.id ? { ...p, active: false, deactivatedAt: new Date().toISOString() } : p);
      const newPkg = { id: uid(), ...form, hours: form.hours || 1, active: true, createdAt: new Date().toISOString(), previousVersionId: editing.id };
      const newOrder = orderedItems.map(item => item.id === editing.id ? { kind: "package", id: newPkg.id } : item);
      await save({ ...data, packages: [...updated, newPkg], packageOrder: newOrder });
    } else {
      const newPkg = { id: uid(), ...form, active: true, createdAt: new Date().toISOString() };
      await save({
        ...data,
        packages: [...data.packages, newPkg],
        packageOrder: [...orderedItems, { kind: "package", id: newPkg.id }],
      });
    }
    setShowAdd(false); setEditing(null); setForm({ name: "", type: "single", lessonType: "private", hours: 1, price: 0, currency: "AED" });
  };

  const saveSection = async () => {
    if (!sectionLabel.trim()) return;
    if (editingSection) {
      await save({ ...data, packageOrder: orderedItems.map(item => item.id === editingSection ? { ...item, label: sectionLabel.trim() } : item) });
    } else {
      const newSection = { kind: "section", id: uid(), label: sectionLabel.trim() };
      await save({ ...data, packageOrder: [...orderedItems, newSection] });
    }
    setShowSection(false); setEditingSection(null); setSectionLabel("");
  };

  const deleteSection = async (id) => {
    await save({ ...data, packageOrder: orderedItems.filter(item => item.id !== id) });
  };

  const retirePackage = async (pkg) => {
    await save({ ...data, packages: data.packages.map(p => p.id === pkg.id ? { ...p, active: false, deactivatedAt: new Date().toISOString() } : p) });
  };

  const restorePackage = async (pkg) => {
    await save({ ...data, packages: data.packages.map(p => p.id === pkg.id ? { ...p, active: true, deactivatedAt: null } : p) });
  };

  const deletePackage = async (pkg) => {
    if (hasLinkedPurchases(pkg.id)) return; // safety — shouldn't be called
    await save({
      ...data,
      packages: data.packages.filter(p => p.id !== pkg.id),
      packageOrder: orderedItems.filter(item => item.id !== pkg.id),
    });
  };

  // Drag handlers — track by item ID, show insertion line BEFORE the hovered item.
  // dragOver holds the id of the item we'd insert before.
  const onDragStart = (e, itemId) => {
    setDragIdx(itemId);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", itemId); // required for Firefox
  };
  const onDragOver = (e, itemId) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (itemId !== dragOver) setDragOver(itemId);
  };
  const onDrop = async (e, targetId) => {
    e.preventDefault();
    e.stopPropagation();
    if (!dragIdx || dragIdx === targetId) { setDragIdx(null); setDragOver(null); return; }
    const from = orderedItems.findIndex(i => i.id === dragIdx);
    const to = orderedItems.findIndex(i => i.id === targetId);
    if (from === -1 || to === -1) { setDragIdx(null); setDragOver(null); return; }
    const reordered = [...orderedItems];
    const [moved] = reordered.splice(from, 1);
    // Insert before target (accounting for removal shifting indices)
    const adjustedTo = to > from ? to - 1 : to;
    reordered.splice(adjustedTo, 0, moved);
    setDragIdx(null); setDragOver(null);
    await save({ ...data, packageOrder: reordered });
  };
  const onDragEnd = () => { setDragIdx(null); setDragOver(null); };

  const retiredPackages = data.packages.filter(p => !p.active);

  return (
    <div style={{ animation: "fadeIn 0.2s ease" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px", gap: "8px", flexWrap: "wrap" }}>
        <h2 style={{ fontSize: "18px", fontWeight: 700, margin: 0 }}>Packages</h2>
        {pkgTab === "active" && (
          <div style={{ display: "flex", gap: "6px" }}>
            <button onClick={() => { setEditingSection(null); setSectionLabel(""); setShowSection(true); }} style={styles.btnSecondary}>+ Section</button>
            <button onClick={() => { setEditing(null); setForm({ name: "", type: "single", lessonType: "private", hours: 1, price: 0, currency: "AED" }); setShowAdd(true); }} style={styles.btnPrimary}><Icon d={Icons.plus} size={15} /> Package</button>
          </div>
        )}
      </div>

      {/* Tab switcher */}
      <div style={{ display: "flex", gap: "4px", marginBottom: "12px" }}>
        {[["active", "Active"], ["retired", `Retired${retiredPackages.length ? ` (${retiredPackages.length})` : ""}`]].map(([val, label]) => (
          <button key={val} onClick={() => setPkgTab(val)}
            style={{ ...baseBtn, fontSize: "13px", padding: "6px 12px", background: pkgTab === val ? T.accentLight : "transparent", color: pkgTab === val ? T.accent : T.textMuted }}>
            {label}
          </button>
        ))}
      </div>

      {pkgTab === "active" && (
        <>
          <p style={{ fontSize: "12px", color: T.textMuted, marginBottom: "14px" }}>Drag to reorder. Editing creates a new version — previous purchases are preserved.</p>
          {orderedItems.filter(item => item.kind === "section" || data.packages.find(p => p.id === item.id && p.active)).map((item) => {
            const isDragging = dragIdx === item.id;
            const isOver = dragOver === item.id && dragIdx !== item.id;
            // Insertion line: render a visible bar ABOVE the hovered item using
            // box-shadow on a zero-height pseudo-wrapper so layout never shifts.
            const dragStyle = {
              opacity: isDragging ? 0.35 : 1,
              transition: "opacity 0.1s",
              position: "relative",
            };
            const insertionLine = isOver ? {
              content: '""',
              position: "absolute",
              top: "-4px",
              left: 0,
              right: 0,
              height: "2px",
              background: T.accent,
              borderRadius: "2px",
              pointerEvents: "none",
              zIndex: 10,
            } : null;

            if (item.kind === "section") {
              return (
                <div key={item.id} draggable
                  onDragStart={e => onDragStart(e, item.id)}
                  onDragOver={e => onDragOver(e, item.id)}
                  onDrop={e => onDrop(e, item.id)}
                  onDragEnd={onDragEnd}
                  style={{ ...dragStyle, display: "flex", alignItems: "center", gap: "8px", margin: "14px 0 6px", cursor: "grab", userSelect: "none", padding: "2px 0" }}>
                  {insertionLine && <div style={insertionLine} />}
                  <span style={{ fontSize: "14px", color: T.textLight, flexShrink: 0 }}>⠿</span>
                  <span style={{ fontSize: "11px", fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.8px", flex: 1 }}>{item.label}</span>
                  <button onClick={() => { setEditingSection(item.id); setSectionLabel(item.label); setShowSection(true); }} style={{ ...styles.btnGhost, padding: "2px 6px", fontSize: "11px" }}>rename</button>
                  <button onClick={() => deleteSection(item.id)} style={{ ...styles.btnGhost, padding: "2px 6px", fontSize: "11px", color: T.warn }}>remove</button>
                </div>
              );
            }

            const p = data.packages.find(pkg => pkg.id === item.id);
            if (!p) return null;

            return (
              <div key={p.id} draggable
                onDragStart={e => onDragStart(e, item.id)}
                onDragOver={e => onDragOver(e, item.id)}
                onDrop={e => onDrop(e, item.id)}
                onDragEnd={onDragEnd}
                style={{ ...dragStyle, cursor: "grab", marginBottom: "8px" }}>
                {insertionLine && <div style={insertionLine} />}
                <div style={{ ...styles.card, padding: "12px 14px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0, flex: 1 }}>
                      <span style={{ color: T.textLight, fontSize: "16px", flexShrink: 0, lineHeight: 1 }}>⠿</span>
                      <span style={{ fontWeight: 600, fontSize: "13px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
                    </div>
                    <div style={{ display: "flex", gap: "4px", alignItems: "center", flexShrink: 0 }}>
                      <span style={styles.badge(T.accent, T.accentLight)}>Active</span>
                      <button onClick={e => { e.stopPropagation(); setEditing(p); setForm({ name: p.name, type: p.type, lessonType: p.lessonType, hours: p.hours || p.sessions || 1, price: p.price, currency: p.currency || "AED" }); setShowAdd(true); }} style={styles.btnGhost}><Icon d={Icons.edit} size={14} /></button>
                      <button onClick={e => { e.stopPropagation(); retirePackage(p); }} style={{ ...styles.btnGhost, fontSize: "12px", color: T.textMuted }}>Archive</button>
                    </div>
                  </div>
                  <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "4px", paddingLeft: "24px" }}>{p.type} · {p.lessonType} · {p.sessions} sessions · {currency(p.price)}</div>
                </div>
              </div>
            );
          })}
          {orderedItems.filter(item => item.kind === "package" && data.packages.find(p => p.id === item.id && p.active)).length === 0 && (
            <EmptyState icon={Icons.package} message="No active packages. Add one above." />
          )}
        </>
      )}

      {pkgTab === "retired" && (
        <>
          <p style={{ fontSize: "12px", color: T.textMuted, marginBottom: "14px" }}>
            Retired packages are hidden from new payments. Packages with no linked purchases can be permanently deleted.
          </p>
          {retiredPackages.length === 0
            ? <EmptyState icon={Icons.package} message="No retired packages." />
            : retiredPackages.map(p => {
              const linked = hasLinkedPurchases(p.id);
              return (
                <ListCard key={p.id}>
                  <Row
                    left={p.name}
                    right={<span style={styles.badge(T.textMuted, T.surfaceAlt)}>Retired</span>}
                    bold
                  />
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "4px" }}>
                    <div style={{ fontSize: "12px", color: T.textMuted }}>{p.type} · {p.lessonType} · {fmtHours(p.hours || p.sessions)} · {currency(p.price)}</div>
                    <div style={{ display: "flex", gap: "4px", alignItems: "center" }}>
                      <button onClick={() => restorePackage(p)} style={{ ...styles.btnGhost, fontSize: "12px" }}>↩ Restore</button>
                      {linked
                        ? <span style={{ fontSize: "11px", color: T.textLight, padding: "4px 6px" }} title="Has linked purchases — cannot delete">Has purchases</span>
                        : <button onClick={() => deletePackage(p)} style={{ ...styles.btnGhost, fontSize: "12px", color: T.warn }}>Delete</button>
                      }
                    </div>
                  </div>
                </ListCard>
              );
            })
          }
        </>
      )}

      {/* Package modal */}
      <Modal open={showAdd} onClose={() => { setShowAdd(false); setEditing(null); }} title={editing ? "Edit Package (new version)" : "New Package"}>
        <Field label="Package Name"><Input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="10 Private Lessons" autoFocus /></Field>
        <FormGrid>
          <Field label="Type">
            <Select value={form.type} onChange={e => setForm({ ...form, type: e.target.value })}>
              <option value="single">Single</option><option value="block">Block</option><option value="subscription">Subscription</option><option value="other">Other</option>
            </Select>
          </Field>
          <Field label="Lesson Type">
            <Select value={form.lessonType} onChange={e => setForm({ ...form, lessonType: e.target.value })}>
              <option value="private">Private</option><option value="group">Group</option><option value="any">Any</option>
            </Select>
          </Field>
          <Field label="Hours"><Input type="number" min="0.25" step="0.25" value={form.hours} onChange={e => setForm({ ...form, hours: Number(e.target.value) })} /></Field>
          <Field label="Price (AED)"><Input type="number" min="0" value={form.price} onChange={e => setForm({ ...form, price: Number(e.target.value) })} /></Field>
        </FormGrid>
        <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", marginTop: "8px" }}>
          <button onClick={() => { setShowAdd(false); setEditing(null); }} style={styles.btnSecondary}>Cancel</button>
          <button onClick={savePackage} disabled={!form.name} style={{ ...styles.btnPrimary, opacity: !form.name ? 0.5 : 1 }}>{editing ? "Save New Version" : "Create"}</button>
        </div>
      </Modal>

      {/* Section modal */}
      <Modal open={showSection} onClose={() => { setShowSection(false); setEditingSection(null); setSectionLabel(""); }} title={editingSection ? "Rename Section" : "Add Section"}>
        <Field label="Section Name">
          <Input value={sectionLabel} onChange={e => setSectionLabel(e.target.value)} placeholder="e.g. Spring Packages, Group Intensives…" autoFocus />
        </Field>
        <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", marginTop: "8px" }}>
          <button onClick={() => { setShowSection(false); setEditingSection(null); setSectionLabel(""); }} style={styles.btnSecondary}>Cancel</button>
          <button onClick={saveSection} disabled={!sectionLabel.trim()} style={{ ...styles.btnPrimary, opacity: !sectionLabel.trim() ? 0.5 : 1 }}>{editingSection ? "Rename" : "Add"}</button>
        </div>
      </Modal>
    </div>
  );
}
// ─── Admin: Payments ───
function AdminPayments({ data, save }) {
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState(null); // holds the purchase being edited
  const [confirmDelete, setConfirmDelete] = useState(null); // holds purchase id to confirm deletion
  const emptyForm = { studentId: "", packageId: "", hours: 1, paid: 0, method: "cash", discount: 0, notes: "", date: today() };
  const [form, setForm] = useState(emptyForm);
  const activePackages = data.packages.filter(p => p.active);

  const selectedPkg = data.packages.find(p => p.id === form.packageId);

  const recalcPaid = (pkg, hours, discount) => {
    if (!pkg) return 0;
    const pkgHours = pkg.hours || pkg.sessions || 1;
    return Math.max(0, (pkg.price / pkgHours) * hours - discount);
  };

  const handlePkgChange = (pkgId) => {
    const pkg = data.packages.find(p => p.id === pkgId);
    const hrs = pkg?.hours || pkg?.sessions || 1;
    setForm(f => ({ ...f, packageId: pkgId, hours: hrs, paid: pkg ? pkg.price - f.discount : f.paid }));
  };

  const handleHoursChange = (hours) => {
    setForm(f => ({ ...f, hours, paid: recalcPaid(selectedPkg, hours, f.discount) }));
  };

  const handleDiscountChange = (discount) => {
    setForm(f => ({ ...f, discount, paid: recalcPaid(selectedPkg, f.hours, discount) }));
  };

  const openEdit = (purchase) => {
    setEditing(purchase);
    setForm({
      studentId: purchase.studentId,
      packageId: purchase.packageId,
      hours: purchase.hours || purchase.quantity || purchase.sessions || 1,
      paid: purchase.paid,
      method: purchase.method,
      discount: purchase.discount || 0,
      notes: purchase.notes || "",
      date: purchase.date,
    });
    setShowAdd(true);
  };

  const savePurchase = async () => {
    const pkg = selectedPkg;
    const hrs = form.hours || pkg?.hours || pkg?.sessions || 1;
    const pkgHours = pkg?.hours || pkg?.sessions || 1;
    const pricePerHour = pkg ? pkg.price / pkgHours : 0;
    const record = {
      studentId: form.studentId, packageId: form.packageId,
      packageName: pkg?.name || "Custom",
      hours: hrs, price: Math.round(pricePerHour * hrs),
      // keep sessions for legacy compatibility
      sessions: hrs,
      discount: form.discount, paid: form.paid, method: form.method,
      notes: form.notes, date: form.date,
      packageSnapshot: pkg ? { ...pkg } : null,
    };
    if (editing) {
      await save({ ...data, purchases: data.purchases.map(p => p.id === editing.id ? { ...p, ...record } : p) });
    } else {
      await save({ ...data, purchases: [...data.purchases, { id: uid(), ...record, createdAt: new Date().toISOString() }] });
    }
    setShowAdd(false); setEditing(null); setForm(emptyForm);
  };

  const deletePurchase = async (id) => {
    await save({ ...data, purchases: data.purchases.filter(p => p.id !== id) });
    setConfirmDelete(null);
  };

  const all = [...data.purchases].sort((a, b) => (b.date || "").localeCompare(a.date || ""));

  return (
    <div style={{ animation: "fadeIn 0.2s ease" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px", gap: "8px", flexWrap: "wrap" }}>
        <h2 style={{ fontSize: "18px", fontWeight: 700, margin: 0 }}>Payments</h2>
        <button onClick={() => { setEditing(null); setForm(emptyForm); setShowAdd(true); }} style={styles.btnPrimary}><Icon d={Icons.plus} size={15} /> Record</button>
      </div>

      {all.length === 0
        ? <EmptyState icon={Icons.dollar} message="No payments recorded yet." />
        : all.map(p => (
          <ListCard key={p.id}>
            <Row
              left={data.students.find(s => s.id === p.studentId)?.name || "Unknown"}
              right={<span style={{ fontWeight: 600, color: T.accent }}>{currency(p.paid)}</span>}
              bold
            />
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "12px", color: T.textMuted, marginTop: "3px", gap: "8px", flexWrap: "wrap" }}>
              <span>{p.packageName} · {fmtHours(p.hours || p.sessions)} · {p.method}</span>
              <span>{fmt(p.date)}{p.discount > 0 ? ` · -${currency(p.discount)}` : ""}</span>
            </div>
            <div style={{ display: "flex", gap: "6px", marginTop: "8px", paddingTop: "8px", borderTop: `1px solid ${T.border}` }}>
              <button onClick={() => openEdit(p)} style={{ ...styles.btnGhost, fontSize: "12px", padding: "4px 8px" }}><Icon d={Icons.edit} size={13} /> Edit</button>
              <button onClick={() => setConfirmDelete(p.id)} style={{ ...styles.btnGhost, fontSize: "12px", padding: "4px 8px", color: T.warn }}>Delete</button>
            </div>
          </ListCard>
        ))
      }

      {/* Delete confirmation modal */}
      <Modal open={!!confirmDelete} onClose={() => setConfirmDelete(null)} title="Delete payment?">
        <p style={{ fontSize: "13px", color: T.textMuted, margin: "0 0 16px" }}>
          This will permanently remove the payment record and the associated hours from the contact's balance. This cannot be undone.
        </p>
        <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
          <button onClick={() => setConfirmDelete(null)} style={styles.btnSecondary}>Cancel</button>
          <button onClick={() => deletePurchase(confirmDelete)} style={{ ...styles.btnPrimary, background: T.warn }}>Delete</button>
        </div>
      </Modal>

      {/* Add / Edit modal */}
      <Modal open={showAdd} onClose={() => { setShowAdd(false); setEditing(null); setForm(emptyForm); }} title={editing ? "Edit Payment" : "Record Payment"}>
        {editing && (
          <div style={{ fontSize: "12px", color: T.textMuted, marginBottom: "12px", padding: "8px 10px", background: T.surfaceAlt, borderRadius: T.radius }}>
            Editing updates the record in place. Sessions and credits will recalculate automatically.
          </div>
        )}
        <FormGrid>
          <Field label="Payer">
            <Select value={form.studentId} onChange={e => setForm({ ...form, studentId: e.target.value })}>
              <option value="">Select…</option>
              {data.students.filter(s => isPayingType(s.type)).map(s => <option key={s.id} value={s.id}>{s.name} ({typeLabel(s.type)})</option>)}
            </Select>
          </Field>
          <Field label="Package">
            <Select value={form.packageId} onChange={e => handlePkgChange(e.target.value)}>
              <option value="">Select…</option>
              {activePackages.map(p => <option key={p.id} value={p.id}>{p.name} — {currency(p.price)}</option>)}
            </Select>
          </Field>
          <Field label="Hours purchased">
            <Input type="number" min="0.25" step="0.25" value={form.hours}
              onChange={e => handleHoursChange(Math.max(0.25, Number(e.target.value)))} />
          </Field>
          {selectedPkg && (
            <Field label="Rate">
              <div style={{ padding: "9px 12px", fontSize: "13px", color: T.textMuted }}>
                {currency(Math.round(selectedPkg.price / (selectedPkg.hours || selectedPkg.sessions || 1)))}/hr
                {form.hours !== (selectedPkg.hours || selectedPkg.sessions || 1) &&
                  <span style={{ color: T.accent, fontWeight: 600, marginLeft: "8px" }}>
                    = {currency(Math.round((selectedPkg.price / (selectedPkg.hours || selectedPkg.sessions || 1)) * form.hours))}
                  </span>
                }
              </div>
            </Field>
          )}
          <Field label="Date"><Input type="date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} /></Field>
          <Field label="Method">
            <Select value={form.method} onChange={e => setForm({ ...form, method: e.target.value })}>
              <option value="cash">Cash</option><option value="transfer">Transfer</option><option value="card">Card</option><option value="other">Other</option>
            </Select>
          </Field>
          <Field label="Discount (AED)"><Input type="number" min="0" value={form.discount} onChange={e => handleDiscountChange(Number(e.target.value))} /></Field>
          <Field label="Paid (AED)"><Input type="number" min="0" value={form.paid} onChange={e => setForm({ ...form, paid: Number(e.target.value) })} /></Field>
        </FormGrid>
        <Field label="Notes"><Input value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} placeholder="Optional…" /></Field>
        <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", marginTop: "8px" }}>
          <button onClick={() => { setShowAdd(false); setEditing(null); setForm(emptyForm); }} style={styles.btnSecondary}>Cancel</button>
          <button onClick={savePurchase} disabled={!form.studentId || !form.packageId} style={{ ...styles.btnPrimary, opacity: (!form.studentId || !form.packageId) ? 0.5 : 1 }}>
            {editing ? "Save changes" : "Record"}
          </button>
        </div>
      </Modal>
    </div>
  );
}

// ═══════════════════════════════════════════════
// ADMIN: SETTINGS
// ═══════════════════════════════════════════════
// ─── CSV helpers ───
const csvEscape = (v) => {
  const s = v === null || v === undefined ? "" : String(v);
  return s.includes(",") || s.includes('"') || s.includes("\n") ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCSV = (rows, headers) => [
  headers.join(","),
  ...rows.map(r => headers.map(h => csvEscape(r[h])).join(","))
].join("\n");

const downloadCSV = (filename, csv) => {
  try {
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename; a.click();
    URL.revokeObjectURL(url);
  } catch {
    return csv; // fallback: return text for copy-paste
  }
};

// ─── Data Panel ───
function DataPanel({ data, save }) {
  const [showExport, setShowExport] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState("");
  const [importSuccess, setImportSuccess] = useState(false);
  const [copied, setCopied] = useState(false);
  const [csvMsg, setCsvMsg] = useState("");
  const exportJson = JSON.stringify(data, null, 2);

  const copyJson = () => {
    navigator.clipboard?.writeText(exportJson).then(() => {
      setCopied(true); setTimeout(() => setCopied(false), 2000);
    });
  };

  const importData = async () => {
    setImportError("");
    try {
      const parsed = JSON.parse(importText);
      if (!parsed.users || !parsed.students || !parsed.packages) {
        setImportError("Invalid data — doesn't look like a lesson manager backup.");
        return;
      }
      await save(parsed);
      setImportSuccess(true);
      setShowImport(false);
      setImportText("");
      setTimeout(() => setImportSuccess(false), 3000);
    } catch {
      setImportError("Couldn't parse — make sure it's valid JSON.");
    }
  };

  const exportPaymentsCSV = () => {
    const rows = data.purchases.map(p => {
      const student = data.students.find(s => s.id === p.studentId);
      return {
        Date: p.date || "",
        Contact: student?.name || "Unknown",
        Package: p.packageName || "",
        Hours: p.hours || p.sessions || "",
        "Price (full)": p.price || "",
        Discount: p.discount || 0,
        Paid: p.paid || "",
        Method: p.method || "",
        Notes: p.notes || "",
      };
    }).sort((a, b) => a.Date.localeCompare(b.Date));
    const csv = toCSV(rows, ["Date","Contact","Package","Hours","Price (full)","Discount","Paid","Method","Notes"]);
    const result = downloadCSV(`payments-${today()}.csv`, csv);
    if (result) { setCsvMsg("payments"); }
  };

  const exportContactsCSV = () => {
    const rows = data.students.map(s => {
      const bought = data.purchases.filter(p => p.studentId === s.id).reduce((a, p) => a + (p.hours || p.sessions || 0), 0);
      const used = data.lessons.filter(l =>
        l.status !== "cancelled" && (
          (l.creditSource && Object.values(l.creditSource).includes(s.id)) ||
          (!l.creditSource && l.studentIds?.includes(s.id))
        )
      ).reduce((a, l) => a + (l.duration ? l.duration / 60 : 1), 0);
      const sponsors = (s.payerIds || []).map(pid => data.students.find(st => st.id === pid)?.name).filter(Boolean).join("; ");
      return {
        Name: s.name || "",
        Type: typeLabel(s.type),
        Email: s.email || "",
        Phone: s.phone || "",
        Sponsor: sponsors,
        "Hours purchased": bought,
        "Hours used": Math.round(used * 100) / 100,
        "Hours remaining": Math.round((bought - used) * 100) / 100,
        Notes: s.notes || "",
      };
    });
    const csv = toCSV(rows, ["Name","Type","Email","Phone","Sponsor","Hours purchased","Hours used","Hours remaining","Notes"]);
    const result = downloadCSV(`contacts-${today()}.csv`, csv);
    if (result) setCsvMsg("contacts");
  };

  const exportLessonsCSV = () => {
    const rows = data.lessons.map(l => {
      const names = (l.studentIds || []).map(id => data.students.find(s => s.id === id)?.name).filter(Boolean).join("; ");
      return {
        Date: l.date || "",
        Time: l.time || "",
        Title: l.title || "",
        Type: l.type || "",
        "Duration (hrs)": l.duration ? Math.round((l.duration / 60) * 100) / 100 : "",
        Status: l.status || "",
        Attendees: names,
        Notes: l.notes || "",
      };
    }).sort((a, b) => a.Date.localeCompare(b.Date));
    const csv = toCSV(rows, ["Date","Time","Title","Type","Duration (hrs)","Status","Attendees","Notes"]);
    const result = downloadCSV(`lessons-${today()}.csv`, csv);
    if (result) setCsvMsg("lessons");
  };

  const ExportGroup = ({ label, hint, onExport }) => (
    <div style={{ padding: "12px 0", borderBottom: `1px solid ${T.border}` }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
        <div>
          <div style={{ fontSize: "13px", fontWeight: 500, color: T.text }}>{label}</div>
          <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "1px" }}>{hint}</div>
        </div>
        <button onClick={onExport} style={{ ...styles.btnSecondary, fontSize: "12px", flexShrink: 0 }}>↓ CSV</button>
      </div>
    </div>
  );

  return (
    <div style={{ ...styles.card, marginTop: "20px" }}>
      <h3 style={{ fontSize: "14px", fontWeight: 600, margin: "0 0 4px" }}>Data</h3>
      <p style={{ fontSize: "12px", color: T.textMuted, margin: "0 0 16px" }}>
        Export for backup and restore, or download individual tables as CSV for spreadsheets and accounting.
      </p>

      {/* CSV exports */}
      <div style={{ marginBottom: "16px" }}>
        <div style={{ fontSize: "11px", fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "2px" }}>CSV exports</div>
        <ExportGroup label="Payments" hint="All payment records — great for accounting" onExport={exportPaymentsCSV} />
        <ExportGroup label="Contacts" hint="All contacts with hour balances" onExport={exportContactsCSV} />
        <ExportGroup label="Lessons" hint="Full lesson history" onExport={exportLessonsCSV} />
      </div>

      {/* JSON backup */}
      <div style={{ fontSize: "11px", fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "8px" }}>Full backup (JSON)</div>
      <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
        <button onClick={() => { setShowExport(s => !s); setShowImport(false); }} style={styles.btnPrimary}>
          {showExport ? "Hide" : "↓ Export backup"}
        </button>
        <button onClick={() => { setShowImport(s => !s); setShowExport(false); }} style={styles.btnSecondary}>
          {showImport ? "Hide" : "↑ Import backup"}
        </button>
      </div>

      {showExport && (
        <div style={{ marginTop: "12px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
            <span style={{ fontSize: "12px", color: T.textMuted }}>Copy all of this and paste into Import on another device:</span>
            <button onClick={copyJson} style={{ ...styles.btnGhost, fontSize: "12px" }}>
              {copied ? "✓ Copied!" : "Copy"}
            </button>
          </div>
          <textarea readOnly value={exportJson} onClick={e => e.target.select()}
            style={{ ...styles.input, fontFamily: T.fontMono, fontSize: "11px", height: "160px", resize: "vertical" }} />
        </div>
      )}

      {showImport && (
        <div style={{ marginTop: "12px" }}>
          <div style={{ fontSize: "12px", color: T.textMuted, marginBottom: "6px" }}>Paste your backup JSON here:</div>
          <textarea value={importText} onChange={e => setImportText(e.target.value)}
            placeholder='{"users":[...],"students":[...],...}'
            style={{ ...styles.input, fontFamily: T.fontMono, fontSize: "11px", height: "120px", resize: "vertical" }} />
          {importError && <div style={{ fontSize: "12px", color: T.warn, marginTop: "6px" }}>⚠ {importError}</div>}
          <button onClick={importData} disabled={!importText.trim()}
            style={{ ...styles.btnPrimary, marginTop: "8px", opacity: !importText.trim() ? 0.5 : 1 }}>
            Import
          </button>
        </div>
      )}

      {importSuccess && <div style={{ fontSize: "12px", color: T.accent, marginTop: "10px" }}>✓ Data imported — all records updated.</div>}
      {csvMsg && <div style={{ fontSize: "12px", color: T.accent, marginTop: "10px" }}>✓ {csvMsg} CSV ready.</div>}
    </div>
  );
}

function AdminSettings({ data, save }) {
  const settings = data.settings || { currency: "AED", teacherName: "" };
  const [form, setForm] = useState({ currency: settings.currency || "AED", teacherName: settings.teacherName || "" });
  const [saved, setSaved] = useState(false);

  const saveSettings = async () => {
    await save({ ...data, settings: { ...settings, ...form } });
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    <div style={{ animation: "fadeIn 0.2s ease", maxWidth: "480px" }}>
      <h2 style={{ fontSize: "18px", fontWeight: 700, margin: "0 0 20px" }}>Settings</h2>

      <div style={styles.card}>
        <h3 style={{ fontSize: "14px", fontWeight: 600, margin: "0 0 14px" }}>Teacher / Studio</h3>
        <Field label="Your name or studio name">
          <Input value={form.teacherName} onChange={e => setForm({ ...form, teacherName: e.target.value })} placeholder="e.g. Bonnie · Bridging21" />
        </Field>
      </div>

      <div style={{ ...styles.card, marginTop: "12px" }}>
        <h3 style={{ fontSize: "14px", fontWeight: 600, margin: "0 0 4px" }}>Currency</h3>
        <p style={{ fontSize: "12px", color: T.textMuted, margin: "0 0 14px" }}>Used throughout the app for all prices and payments.</p>
        <Field label="Currency">
          <Select value={form.currency} onChange={e => setForm({ ...form, currency: e.target.value })}>
            {CURRENCIES.map(c => (
              <option key={c.code} value={c.code}>{c.symbol} — {c.name} ({c.code})</option>
            ))}
          </Select>
        </Field>
        <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "-8px" }}>
          Preview: <span style={{ fontWeight: 600, color: T.text }}>{CURRENCIES.find(c => c.code === form.currency)?.symbol || form.currency} 350</span>
        </div>
      </div>

      <div style={{ marginTop: "16px", display: "flex", alignItems: "center", gap: "12px" }}>
        <button onClick={saveSettings} style={styles.btnPrimary}>Save settings</button>
        {saved && <span style={{ fontSize: "13px", color: T.accent }}>✓ Saved</span>}
      </div>

      <DataPanel data={data} save={save} />
    </div>
  );
}
// ═══════════════════════════════════════════════
// CLIENT DASHBOARD
// ═══════════════════════════════════════════════
function ClientDashboard({ data, user, onLogout }) {
  const myPurchases = data.purchases.filter(p => p.studentId === user.id);
  const student = data.students.find(s => s.id === user.id);
  const myType = student?.type || "solo";

  // All attendees whose credits come from this user's package
  const myGroupMembers = myType === "payer" || myType === "payer-student"
    ? data.students.filter(s => s.type === "secondary" && (s.payerIds || []).includes(user.id))
    : [];
  const allAttendeeIds = [user.id, ...myGroupMembers.map(s => s.id)];

  // Lessons where any group member attended and this user's credits were used
  const myLessons = data.lessons.filter(l =>
    l.studentIds?.some(sid => allAttendeeIds.includes(sid)) &&
    (
      // new model: creditSource points to me
      (l.creditSource && Object.values(l.creditSource).includes(user.id)) ||
      // legacy: I'm directly in studentIds with no creditSource
      (l.studentIds?.includes(user.id) && !l.creditSource)
    )
  );

  const upcoming = myLessons.filter(l => l.date >= today() && l.status !== "cancelled").sort((a, b) => a.date.localeCompare(b.date));
  const past = myLessons.filter(l => l.date < today() || l.status === "completed").sort((a, b) => b.date.localeCompare(a.date));
  const totalSessions = myPurchases.reduce((a, p) => a + (p.hours || p.sessions || 0), 0);
  const usedSessions = Math.round(myLessons.filter(l => l.status !== "cancelled").reduce((a, l) => a + (l.duration ? l.duration / 60 : 1), 0) * 100) / 100;
  const credits = Math.max(0, Math.round((totalSessions - usedSessions) * 100) / 100);

  return (
    <div style={{ fontFamily: T.font, minHeight: "100vh", background: T.bg, color: T.text }}>
      <link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet" />
      <GlobalStyles />

      <header style={{ background: T.surface, borderBottom: `1px solid ${T.border}`, padding: "0 16px", display: "flex", alignItems: "center", justifyContent: "space-between", height: "52px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
          <span style={{ fontSize: "17px", fontWeight: 700, letterSpacing: "-0.5px" }}>Lessons</span>
          <span style={{ fontSize: "13px", color: T.textMuted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{user.name}</span>
        </div>
        <button onClick={onLogout} style={styles.btnGhost}><Icon d={Icons.logout} size={16} /></button>
      </header>

      <main style={{ maxWidth: "800px", margin: "0 auto", padding: "16px", animation: "fadeIn 0.2s ease" }}>
        <div className="stat-row" style={{ marginBottom: "16px" }}>
          <Stat label="Hours remaining" value={fmtHours(credits)} sub={credits >= 0 ? "prepaid" : "owed"} color={credits > 0 ? T.accent : T.warn} />
          <Stat label="Purchased" value={fmtHours(totalSessions)} sub="total" />
          <Stat label="Used" value={fmtHours(usedSessions)} sub="taught" />
        </div>

        {myGroupMembers.length > 0 && (
          <div style={{ ...styles.card, marginBottom: "12px", background: T.accentLight, border: `1px solid ${T.accent}22` }}>
            <div style={{ fontSize: "12px", fontWeight: 600, color: T.accent, marginBottom: "6px" }}>Your package — {fmtHours(credits)} remaining</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
              {myType === "payer-student" && <span style={styles.badge(T.accent, "#fff")}>{user.name} (you)</span>}
              {myGroupMembers.map(m => <span key={m.id} style={styles.badge(T.accent, "#fff")}>{m.name}</span>)}
            </div>
          </div>
        )}

        <div style={{ ...styles.card, marginBottom: "12px" }}>
          <h3 style={{ margin: "0 0 10px", fontSize: "14px", fontWeight: 600 }}>Upcoming Lessons</h3>
          {upcoming.length === 0
            ? <div style={{ color: T.textMuted, fontSize: "13px", padding: "6px 0" }}>No upcoming lessons scheduled.</div>
            : upcoming.map(l => {
              const groupAttendees = (l.studentIds || []).filter(sid => allAttendeeIds.includes(sid)).map(sid => data.students.find(s => s.id === sid)?.name).filter(Boolean);
              return (
                <div key={l.id} style={{ padding: "8px 0", borderBottom: `1px solid ${T.border}` }}>
                  <Row left={l.title || l.type} right={<span style={styles.badge()}>{l.type}</span>} bold />
                  <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "2px" }}>{fmt(l.date)} · {l.time} · {l.duration}min</div>
                  {myGroupMembers.length > 0 && <div style={{ fontSize: "11px", color: T.accent, marginTop: "2px" }}>Attending: {groupAttendees.join(", ")}</div>}
                </div>
              );
            })
          }
        </div>

        <div style={{ ...styles.card, marginBottom: "12px" }}>
          <h3 style={{ margin: "0 0 10px", fontSize: "14px", fontWeight: 600 }}>Lesson History</h3>
          {past.length === 0
            ? <div style={{ color: T.textMuted, fontSize: "13px", padding: "6px 0" }}>No past lessons yet.</div>
            : past.slice(0, 10).map(l => (
              <div key={l.id} style={{ padding: "6px 0", borderBottom: `1px solid ${T.border}`, fontSize: "13px" }}>
                <Row left={l.title || l.type} right={fmt(l.date)} />
              </div>
            ))
          }
        </div>

        <div style={styles.card}>
          <h3 style={{ margin: "0 0 10px", fontSize: "14px", fontWeight: 600 }}>Payment History</h3>
          {myPurchases.length === 0
            ? <div style={{ color: T.textMuted, fontSize: "13px", padding: "6px 0" }}>No payments on record.</div>
            : myPurchases.sort((a, b) => (b.date || "").localeCompare(a.date || "")).map(p => (
              <div key={p.id} style={{ padding: "8px 0", borderBottom: `1px solid ${T.border}` }}>
                <Row left={p.packageName} right={<span style={{ fontWeight: 600, color: T.accent }}>{currency(p.paid)}</span>} bold />
                <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "2px" }}>
                  {p.sessions} sessions · {fmt(p.date)}
                  {p.discount > 0 && <span> · <span style={{ color: T.warn }}>-{currency(p.discount)}</span></span>}
                </div>
              </div>
            ))
          }
        </div>
      </main>
    </div>
  );
}
