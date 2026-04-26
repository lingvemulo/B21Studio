import React, { useState, useEffect, useCallback, useMemo } from "react";

// ─── Utility helpers ───
const uid = () => Math.random().toString(36).slice(2, 10);
const fmt = (d) => d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—";
let _currencySymbol = "AED";
const currency = (n) => `${_currencySymbol} ${Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
const setCurrencySymbol = (sym) => { _currencySymbol = sym; };
let _timeFormat = "24h";
const setTimeFormat = (f) => { _timeFormat = f || "24h"; };
const fmtTime = (t) => {
  if (!t) return "";
  const [hStr, mStr] = t.split(":");
  const h = parseInt(hStr, 10), m = parseInt(mStr, 10);
  if (isNaN(h) || isNaN(m)) return t;
  if (_timeFormat === "12h") {
    const period = h >= 12 ? "PM" : "AM";
    const h12 = h % 12 || 12;
    return `${h12}:${String(m).padStart(2, "0")} ${period}`;
  }
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
};
const fmtHours = (h) => {
  if (!h && h !== 0) return "—";
  const hrs = Math.floor(h);
  const mins = Math.round((h - hrs) * 60);
  if (hrs === 0 && mins === 0) return "0 min";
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
const escHtml = (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// A "scheduled" session whose date has already passed is treated as "past" everywhere.
// "past" and "completed" are the only statuses that deduct credits.
const effectiveStatus = (l) => {
  const s = l.status || "scheduled";
  if (s === "past") return "completed";
  if (s !== "scheduled") return s;
  if (!l.date) return s;
  const todayStr = today();
  if (l.date < todayStr) return "completed";
  if (l.date === todayStr && l.time) {
    const [h, m] = l.time.split(":").map(Number);
    const endMins = h * 60 + m + (l.duration || 60);
    const now = new Date();
    if (now.getHours() * 60 + now.getMinutes() >= endMins) return "completed";
  }
  return s;
};
const countsForCredits = (l) => !l.is_trial && effectiveStatus(l) === "completed";


// ─── Nominatim geocoder (OpenStreetMap) ───
const nominatimSearch = async (query) => {
  const res = await fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=json&limit=5`, {
    headers: { "Accept-Language": "en" }
  });
  return res.json();
};

// ─── Availability / scheduling helpers ───
const DAYS = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
const DAY_FULL = ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];
const SLOT_START = 7;
const SLOT_END = 21;
const SLOTS_PER_HOUR = 4;
const TOTAL_SLOTS = (SLOT_END - SLOT_START) * SLOTS_PER_HOUR;

const slotToTime = (slot) => {
  const totalMins = SLOT_START * 60 + slot * 15;
  const h = Math.floor(totalMins / 60);
  const m = totalMins % 60;
  return `${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}`;
};
const timeToSlot = (time) => {
  const [h, m] = time.split(":").map(Number);
  return (h - SLOT_START) * SLOTS_PER_HOUR + Math.floor(m / 15);
};
const expandRule = (rule, weekStart) => {
  const cells = [];
  if (rule.kind === "recurring") {
    const startSlot = timeToSlot(rule.start);
    const endSlot = timeToSlot(rule.end);
    for (let s = startSlot; s < endSlot; s++) cells.push({ day: rule.day, slot: s, pref: rule.pref });
  } else if (rule.kind === "custom" && rule.date) {
    const d = new Date(rule.date);
    const ws = new Date(weekStart);
    const dayDiff = Math.round((d - ws) / 86400000);
    if (dayDiff >= 0 && dayDiff < 7) {
      const startSlot = timeToSlot(rule.start);
      const endSlot = timeToSlot(rule.end);
      for (let s = startSlot; s < endSlot; s++) cells.push({ day: dayDiff, slot: s, pref: rule.pref });
    }
  }
  return cells;
};
const getWeekStart = (d) => {
  const date = new Date(d);
  const day = date.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  const mon = new Date(date);
  mon.setDate(date.getDate() + diff);
  return mon.toISOString().slice(0,10);
};
const addDaysToDate = (dateStr, days) => {
  const d = new Date(dateStr);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0,10);
};
const haversine = (lat1, lng1, lat2, lng2) => {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLng/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
};

// ─── API client ───
const API = "https://tiny-math-cd55.lingvemulo.workers.dev";
const api = {
  token: localStorage.getItem("session_token") || "",
  async request(method, path, body) {
    const headers = { "Content-Type": "application/json" };
    if (api.token) headers["Authorization"] = `Bearer ${api.token}`;
    const res = await fetch(`${API}${path}`, {
      method,
      credentials: "include",
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    let data;
    try { data = await res.json(); } catch { data = { error: "Invalid response from server" }; }
    if (!res.ok) throw new Error(data.error || "Request failed");
    return data;
  },
  get: (path) => api.request("GET", path),
  post: (path, body) => api.request("POST", path, body),
  patch: (path, body) => api.request("PATCH", path, body),
  del: (path) => api.request("DELETE", path),
};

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

const TIMEZONES = [
  { value: "Pacific/Honolulu",    label: "Hawaii (UTC−10)" },
  { value: "America/Anchorage",   label: "Alaska (UTC−9)" },
  { value: "America/Los_Angeles", label: "Pacific Time (UTC−8/−7)" },
  { value: "America/Denver",      label: "Mountain Time (UTC−7/−6)" },
  { value: "America/Chicago",     label: "Central Time (UTC−6/−5)" },
  { value: "America/New_York",    label: "Eastern Time (UTC−5/−4)" },
  { value: "America/Halifax",     label: "Atlantic Time (UTC−4/−3)" },
  { value: "America/Sao_Paulo",   label: "Brazil (UTC−3)" },
  { value: "Atlantic/Azores",     label: "Azores (UTC−1)" },
  { value: "Europe/London",       label: "London / UTC (UTC+0/+1)" },
  { value: "Europe/Paris",        label: "Central Europe (UTC+1/+2)" },
  { value: "Europe/Helsinki",     label: "Eastern Europe (UTC+2/+3)" },
  { value: "Europe/Moscow",       label: "Moscow (UTC+3)" },
  { value: "Asia/Dubai",          label: "Dubai / Gulf (UTC+4)" },
  { value: "Asia/Kabul",          label: "Afghanistan (UTC+4:30)" },
  { value: "Asia/Karachi",        label: "Pakistan (UTC+5)" },
  { value: "Asia/Kolkata",        label: "India (UTC+5:30)" },
  { value: "Asia/Dhaka",          label: "Bangladesh (UTC+6)" },
  { value: "Asia/Bangkok",        label: "Southeast Asia (UTC+7)" },
  { value: "Asia/Shanghai",       label: "China / Singapore (UTC+8)" },
  { value: "Asia/Tokyo",          label: "Japan / Korea (UTC+9)" },
  { value: "Australia/Adelaide",  label: "Adelaide (UTC+9:30)" },
  { value: "Australia/Sydney",    label: "Sydney (UTC+10/+11)" },
  { value: "Pacific/Auckland",    label: "New Zealand (UTC+12/+13)" },
];

// ─── Avatar colours ───
const AVATAR_COLORS = [
  { id: "cobalt",   bg: "#E4EBF8", text: "#3B5CB8", label: "Cobalt"   },
  { id: "violet",   bg: "#EAE5F5", text: "#6448B0", label: "Violet"   },
  { id: "teal",     bg: "#DCF0EC", text: "#1A7A6E", label: "Teal"     },
  { id: "rose",     bg: "#F5E2E5", text: "#B03050", label: "Rose"     },
  { id: "amber",    bg: "#F5EDD8", text: "#9A6B20", label: "Amber"    },
  { id: "emerald",  bg: "#DDF0E5", text: "#2A7A50", label: "Emerald"  },
  { id: "indigo",   bg: "#E2E6F5", text: "#3D4A9E", label: "Indigo"   },
  { id: "fuchsia",  bg: "#F0E2F5", text: "#8A2A9A", label: "Fuchsia"  },
  { id: "orange",   bg: "#F5E8DC", text: "#A84820", label: "Orange"   },
  { id: "sky",      bg: "#DDF0F8", text: "#1A6E9A", label: "Sky"      },
  { id: "sage",     bg: "#E2EEE0", text: "#3A6840", label: "Sage"     },
  { id: "slate",    bg: "#E8EAED", text: "#4A5568", label: "Slate"    },
];
const DEFAULT_AVATAR_COLOR = AVATAR_COLORS[0];
const getAvatarColor = (colorId) => AVATAR_COLORS.find(c => c.id === colorId) || DEFAULT_AVATAR_COLOR;
const getInitials = (name) => (name || "?").split(" ").map(w => w[0]).join("").slice(0, 2).toUpperCase();

const Avatar = ({ name, colorId, photo, size = 36 }) => {
  const col = getAvatarColor(colorId);
  if (photo) return (
    <div style={{ width: size, height: size, borderRadius: "50%", overflow: "hidden", flexShrink: 0, border: `2px solid ${col.text}22` }}>
      <img src={photo} alt={name} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
    </div>
  );
  return (
    <div style={{
      width: size, height: size, borderRadius: "50%",
      background: col.bg, color: col.text,
      display: "flex", alignItems: "center", justifyContent: "center",
      fontSize: size < 32 ? "11px" : size < 44 ? "13px" : "16px",
      fontWeight: 700, flexShrink: 0, letterSpacing: "0.5px",
      border: `2px solid ${col.text}22`,
    }}>
      {getInitials(name)}
    </div>
  );
};

const PhotoUpload = ({ photo, name, colorId, size = 64, onPhoto }) => {
  const inputRef = React.useRef();
  const [processing, setProcessing] = useState(false);

  const handleFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setProcessing(true);
    try {
      const compressed = await compressPhoto(file, size * 2);
      onPhoto(compressed);
    } catch (err) {
      console.error("Photo upload failed:", err);
    } finally {
      setProcessing(false);
      // Always reset so the same file can be re-selected
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  return (
    <div style={{ cursor: "pointer", position: "relative", display: "inline-block", flexShrink: 0 }}
      onClick={() => inputRef.current?.click()}>
      <Avatar name={name} colorId={colorId} photo={photo} size={size} />
      <div style={{
        position: "absolute", inset: 0, borderRadius: "50%",
        background: processing ? "rgba(0,0,0,0.5)" : "rgba(0,0,0,0.35)",
        display: "flex", alignItems: "center", justifyContent: "center",
        opacity: processing ? 1 : 0, transition: "opacity 0.15s",
      }} className="photo-upload-overlay">
        {processing
          ? <div style={{ width: "16px", height: "16px", border: "2px solid rgba(255,255,255,0.4)", borderTop: "2px solid #fff", borderRadius: "50%", animation: "spin 0.7s linear infinite" }} />
          : <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>
            </svg>
        }
      </div>
      <input ref={inputRef} type="file" accept="image/*" onChange={handleFile} style={{ display: "none" }} />
      <style>{`
        .photo-upload-overlay { opacity: 0; }
        div:hover > .photo-upload-overlay { opacity: 1 !important; }
        @keyframes spin { to { transform: rotate(360deg); } }
      `}</style>
    </div>
  );
};

const AvatarPicker = ({ value, onChange }) => (
  <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
    {AVATAR_COLORS.map(c => (
      <button key={c.id} onClick={() => onChange(c.id)} title={c.label}
        style={{ width: "36px", height: "36px", borderRadius: "50%", background: c.bg, color: c.text,
          border: value === c.id ? `3px solid ${c.text}` : `2px solid ${c.text}33`,
          cursor: "pointer", fontWeight: 700, fontSize: "13px",
          boxShadow: value === c.id ? `0 0 0 2px white, 0 0 0 4px ${c.text}` : "none",
          transform: value === c.id ? "scale(1.15)" : "scale(1)",
          transition: "all 0.15s ease",
        }}>
        {value === c.id ? "✓" : ""}
      </button>
    ))}
  </div>
);

// ─── Photo helpers ───
const compressPhoto = (file, size = 80) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = e => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      const scale = Math.min(size / img.width, size / img.height);
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL("image/jpeg", 0.82));
    };
    img.onerror = reject;
    img.src = e.target.result;
  };
  reader.onerror = reject;
  reader.readAsDataURL(file);
});

// ─── Responsive hook ───
function useIsMobile(bp = 640) {
  const [m, setM] = useState(window.innerWidth < bp);
  useEffect(() => { const h = () => setM(window.innerWidth < bp); window.addEventListener("resize", h); return () => window.removeEventListener("resize", h); }, [bp]);
  return m;
}

// ─── Design tokens ───
const T = {
  // Clean neutral backgrounds — no colour tint
  bg: "#F8F8F7", surface: "#FFFFFF", surfaceAlt: "#F2F2F0",
  // Deep teal header (B21 brand — unchanged)
  navy: "#054A58", navyMid: "#066778", navyLight: "#0A8FA8",
  // Borders — neutral, no teal tint
  border: "#E4E4E2", borderFocus: "#0891B2",
  // Text — clean neutral hierarchy
  text: "#18181B", textMuted: "#71717A", textLight: "#A1A1AA",
  // Primary accent: B21 teal
  accent: "#0891B2", accentLight: "#EFF9FC", accentDark: "#0670A0",
  // Secondary: warm coral
  accentB: "#F97316", accentBLight: "#FFF7ED",
  // Warning / danger
  warn: "#DC2626", warnLight: "#FEF2F2",
  // Success
  success: "#059669", successLight: "#ECFDF5",
  // Warning amber
  amber: "#D97706", amberLight: "#FFFBEB",
  // Radii
  radius: "8px", radiusLg: "12px", radiusPill: "99px",
  // Shadows — clean neutral, no colour tint
  shadow: "0 1px 3px rgba(0,0,0,0.07), 0 1px 2px rgba(0,0,0,0.04)",
  shadowMd: "0 4px 12px rgba(0,0,0,0.08), 0 2px 4px rgba(0,0,0,0.04)",
  shadowLg: "0 12px 24px rgba(0,0,0,0.10), 0 4px 8px rgba(0,0,0,0.06)",
  // Typography
  font: "'Plus Jakarta Sans', 'DM Sans', 'Helvetica Neue', sans-serif",
  fontMono: "'Plus Jakarta Sans', 'DM Sans', sans-serif",
  fontCode: "'JetBrains Mono', 'SF Mono', monospace",
};

const baseBtn = {
  fontFamily: T.font, fontSize: "13px", fontWeight: 600, border: "none", borderRadius: T.radius,
  cursor: "pointer", padding: "8px 16px", transition: "all 0.12s ease",
  display: "inline-flex", alignItems: "center", gap: "6px", whiteSpace: "nowrap",
  letterSpacing: "0.2px",
};
const styles = {
  btnPrimary: { ...baseBtn, background: T.accent, color: "#fff", boxShadow: "0 1px 3px rgba(0,0,0,0.12)" },
  btnSecondary: { ...baseBtn, background: T.surface, color: T.text, border: `1.5px solid ${T.border}` },
  btnGhost: { ...baseBtn, background: "transparent", color: T.textMuted, padding: "6px 10px", fontWeight: 500 },
  btnDanger: { ...baseBtn, background: T.warn, color: "#fff" },
  input: {
    fontFamily: T.font, fontSize: "14px", padding: "9px 12px",
    border: `1.5px solid ${T.border}`,
    borderRadius: T.radius, background: T.surface, color: T.text,
    width: "100%", boxSizing: "border-box",
    outline: "none", transition: "all 0.15s",
  },
  label: {
    fontSize: "11px", fontWeight: 700, color: T.textMuted,
    textTransform: "uppercase", letterSpacing: "0.7px",
    marginBottom: "5px", display: "block",
  },
  card: {
    background: T.surface, borderRadius: T.radiusLg,
    border: `1px solid ${T.border}`, padding: "16px",
    boxShadow: T.shadow,
  },
  badge: (color = T.accent, bg = T.accentLight) => ({
    fontSize: "11px", fontWeight: 700, padding: "3px 9px", borderRadius: T.radiusPill,
    background: bg, color, display: "inline-block", letterSpacing: "0.4px",
    textTransform: "uppercase",
  }),
};

// ─── Icons ───
const Icon = ({ d, size = 18, color = "currentColor" }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
);
const Icons = {
  users: "M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
  calendar: "M19 4H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zM16 2v4M8 2v4M3 10h18",
  planner: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  dollar: "M12 1v22M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6",
  package: "M16.5 9.4l-9-5.19M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16zM3.27 6.96L12 12.01l8.73-5.05M12 22.08V12",
  home: "M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  plus: "M12 5v14M5 12h14",
  x: "M18 6L6 18M6 6l12 12",
  logout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
  audit: "M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2m-6 9l2 2 4-4",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
  edit: "M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z",
  menu: "M3 12h18M3 6h18M3 18h18",
  revenue: "M18 20V10M12 20V4M6 20v-6",
  platform: "M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5",
  trash: "M3 6h18M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z",
  notes: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M16 13H8M16 17H8M10 9H8",
  help: "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01",
  building: "M3 21h18M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14H3zM9 21V9M15 21V9M9 13h6M9 17h6",
  receipt: "M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1M8 9h8M8 13h8M8 17h5",
};

// ─── Reusable Components ───
const Modal = ({ open, onClose, title, children }) => {
  if (!open) return null;
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 1000, display: "flex", alignItems: "flex-end", justifyContent: "center", background: "rgba(0,0,0,0.3)", backdropFilter: "blur(2px)" }} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div onClick={e => e.stopPropagation()} style={{
        ...styles.card, width: "100%", maxWidth: "560px", maxHeight: "90vh", overflow: "auto",
        boxShadow: T.shadowLg, animation: "slideUp 0.2s ease",
        borderBottomLeftRadius: 0, borderBottomRightRadius: 0, padding: "24px",
        borderTop: `4px solid ${T.accent}`,
        background: "linear-gradient(to bottom, #E6F7FA 0%, #ffffff 64px)",
      }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "20px" }}>
          <h3 style={{ margin: 0, fontSize: "18px", fontWeight: 700, color: T.text, fontFamily: T.font }}>{title}</h3>
          <button onClick={onClose} style={{ ...styles.btnGhost, padding: "4px" }}><Icon d={Icons.x} size={18} /></button>
        </div>
        {children}
      </div>
    </div>
  );
};

const Field = ({ label, children, onInfo }) => (
  <div style={{ marginBottom: "14px" }}>
    {onInfo ? (
      <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "5px" }}>
        <label style={{ ...styles.label, marginBottom: 0 }}>{label}</label>
        <button type="button" onClick={onInfo} style={{ background: T.surfaceAlt, border: `1px solid ${T.border}`, borderRadius: "50%", width: "16px", height: "16px", fontSize: "10px", cursor: "pointer", color: T.textMuted, display: "flex", alignItems: "center", justifyContent: "center", padding: 0, fontFamily: T.font, lineHeight: 1, flexShrink: 0 }}>i</button>
      </div>
    ) : (
      <label style={styles.label}>{label}</label>
    )}
    {children}
  </div>
);

const Input = ({ onFocus, onClick, type, ...props }) => {
  const isNum = type === "number";
  return (
    <input
      {...props}
      type={isNum ? "text" : type}
      inputMode={isNum ? "decimal" : undefined}
      onFocus={e => { if (isNum) e.target.select(); onFocus?.(e); }}
      onClick={e => { if (isNum) e.target.select(); onClick?.(e); }}
      style={{ ...styles.input, ...(props.style || {}) }}
    />
  );
};
const Select = ({ children, ...props }) => <select {...props} style={{ ...styles.input, ...(props.style || {}) }}>{children}</select>;

const Stat = ({ label, value, sub, color, onClick }) => (
  <div onClick={onClick} style={{ background: color || T.accent, borderRadius: T.radiusLg, padding: "14px 16px", flex: "1 1 0", minWidth: 0, boxShadow: T.shadowMd, filter: "saturate(0.6) brightness(1.1)", cursor: onClick ? "pointer" : "default", transition: "all 0.15s" }}
    onMouseEnter={onClick ? e => e.currentTarget.style.filter = "brightness(1.08)" : undefined}
    onMouseLeave={onClick ? e => e.currentTarget.style.filter = "" : undefined}>
    <div style={{ fontSize: "10px", fontWeight: 700, color: "rgba(255,255,255,0.75)", textTransform: "uppercase", letterSpacing: "0.7px", marginBottom: "4px" }}>{label}{onClick && <span style={{ marginLeft: "4px", fontSize: "9px" }}>↗</span>}</div>
    <div style={{ fontSize: "20px", fontWeight: 700, color: "#fff", fontFamily: T.fontMono, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", lineHeight: 1.2 }}>{value}</div>
    {sub && <div style={{ fontSize: "11px", color: "rgba(255,255,255,0.7)", marginTop: "3px" }}>{sub}</div>}
  </div>
);

const EmptyState = ({ icon, message }) => (
  <div style={{ textAlign: "center", padding: "32px 16px", color: T.textMuted }}>
    <Icon d={icon} size={28} color={T.textLight} />
    <p style={{ marginTop: "10px", fontSize: "13px" }}>{message}</p>
  </div>
);

const ListCard = ({ children, onClick }) => (
  <div onClick={onClick} className={onClick ? "list-card-hover" : ""}
    style={{ ...styles.card, padding: "12px 16px", marginBottom: "8px", cursor: onClick ? "pointer" : "default", transition: "all 0.15s ease" }}>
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

const MINUTE_OPTS = [0,5,10,15,20,25,30,35,40,45,50,55];
const TimePicker = ({ value, onChange, style }) => {
  const parts = value ? value.split(":") : [];
  const hVal = parts.length >= 2 ? parseInt(parts[0], 10) : "";
  const mVal = parts.length >= 2 ? parseInt(parts[1], 10) : "";
  const emit = (h, m) => onChange({ target: { value: `${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}` } });
  const hourOpts = Array.from({ length: 24 }, (_, i) => {
    const label = _timeFormat === "12h"
      ? (i === 0 ? "12 AM" : i < 12 ? `${i} AM` : i === 12 ? "12 PM" : `${i - 12} PM`)
      : String(i).padStart(2, "0");
    return { value: i, label };
  });
  return (
    <div style={{ display: "flex", gap: "4px", alignItems: "center", ...style }}>
      <Select value={hVal === "" ? "" : hVal} onChange={e => emit(Number(e.target.value), mVal === "" ? 0 : mVal)} style={{ flex: 1, minWidth: 0 }}>
        <option value="">HH</option>
        {hourOpts.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </Select>
      <span style={{ color: "var(--text-muted,#888)", fontWeight: 700, flexShrink: 0 }}>:</span>
      <Select value={mVal === "" ? "" : mVal} onChange={e => emit(hVal === "" ? 0 : hVal, Number(e.target.value))} style={{ flex: 1, minWidth: 0 }}>
        <option value="">MM</option>
        {MINUTE_OPTS.map(m => <option key={m} value={m}>{String(m).padStart(2,"0")}</option>)}
      </Select>
    </div>
  );
};

const GlobalStyles = () => (
  <style>{`
    @import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@300;400;500;600;700;800&family=JetBrains+Mono:wght@400;500&display=swap');
    @keyframes fadeIn { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: translateY(0); } }
    @keyframes slideUp { from { opacity: 0; transform: translateY(32px); } to { opacity: 1; transform: translateY(0); } }
    * { box-sizing: border-box; }
    body { overflow-x: hidden; }
    input:focus, select:focus, textarea:focus { border-color: ${T.accent} !important; box-shadow: 0 0 0 3px rgba(14,168,197,0.14) !important; outline: none !important; }
    button { transition: all 0.12s ease !important; }
    button:not(:disabled):hover { transform: translateY(-1px); filter: brightness(1.04); }
    button:not(:disabled):active { transform: translateY(0) !important; }
    ::-webkit-scrollbar { width: 5px; } ::-webkit-scrollbar-thumb { background: ${T.border}; border-radius: 4px; }
    .form-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0 16px; }
    @media (max-width: 560px) { .form-grid { grid-template-columns: 1fr; } }
    .stat-row { display: flex; gap: 12px; }
    @media (max-width: 480px) { .stat-row { flex-wrap: wrap; } .stat-row > div { flex: 1 1 calc(50% - 6px) !important; min-width: calc(50% - 6px) !important; } }
    h1,h2,h3 { font-family: 'Plus Jakarta Sans', sans-serif; font-weight: 700; letter-spacing: -0.2px; }
    .list-card-hover:hover { border-color: ${T.accent} !important; box-shadow: 0 4px 14px rgba(14,168,197,0.12) !important; transform: translateY(-1px); transition: all 0.15s ease; }
    .landing-card { transition: all 0.2s ease; cursor: pointer; }
    .landing-card:hover { transform: translateY(-6px); box-shadow: 0 20px 48px rgba(0,0,0,0.13) !important; }
  `}</style>
);

// ═══════════════════════════════════════════════
// ERROR BOUNDARY
// ═══════════════════════════════════════════════
class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(err) { return { error: err.message || "Unknown error" }; }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: "32px 24px", textAlign: "center" }}>
          <div style={{ fontSize: "15px", fontWeight: 600, color: "#DC2626", marginBottom: "8px" }}>Something went wrong</div>
          <div style={{ fontSize: "12px", color: "#6B7280", marginBottom: "16px", fontFamily: "monospace", background: "#F9FAFB", padding: "8px 12px", borderRadius: "6px", display: "inline-block" }}>{this.state.error}</div>
          <div><button onClick={() => this.setState({ error: null })} style={{ fontSize: "13px", padding: "8px 16px", background: "#0D9488", color: "#fff", border: "none", borderRadius: "8px", cursor: "pointer" }}>Try again</button></div>
        </div>
      );
    }
    return this.props.children;
  }
}

// ═══════════════════════════════════════════════
// MAIN APP
// ═══════════════════════════════════════════════
export default function App() {
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState(null);
  const [data, setData] = useState({ users: [], students: [], packages: [], purchases: [], lessons: [], settings: {}, audit: [], invoices: [] });
  const [publicSettings, setPublicSettings] = useState({});
  const [initErr, setInitErr] = useState("");
  const [resetToken, setResetToken] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("token") || null;
  });

  const loadData = useCallback(async () => {
    try {
      const d = await api.get("/data");
      // Normalize settings from array to object
      if (Array.isArray(d.settings)) {
        const settingsObj = {};
        d.settings.forEach(s => { settingsObj[s.key] = s.value; });
        d.settings = settingsObj;
      }
      if (d.settings?.currency) {
        const cur = CURRENCIES.find(c => c.code === d.settings.currency);
        setCurrencySymbol(cur?.symbol || d.settings.currency || "AED");
      }
      setTimeFormat(d.settings?.time_format);
      setData(d);
    } catch (e) {
      console.error("loadData failed:", e.message);
      // Don't set initErr on reload failures — only on initial load
    }
  }, []);

  useEffect(() => {
    (async () => {
      // Always load public settings so cancellation policy shows on register screen
      try {
        const settings = await api.get("/public/settings");
        if (settings) { setPublicSettings(settings); setData(d => ({ ...d, settings })); }
      } catch {}
      try {
        const u = await api.get("/auth/me");
        if (u?.id) { setUser(u); await loadData(); }
      } catch {}
      setLoading(false);
    })();
  }, [loadData]);

  const reload = useCallback(() => loadData(), [loadData]);

  // save() accepts a mutated data object and syncs the relevant changed parts to the API.
  // For backward compatibility with all existing save({...data, students: [...]}) call sites,
  // we detect what changed and call the appropriate API endpoints.
  const save = useCallback(async (nd) => {
    setData(nd);
    if (nd.settings?.currency) {
      const cur = CURRENCIES.find(c => c.code === nd.settings.currency);
      setCurrencySymbol(cur?.symbol || nd.settings.currency || "AED");
    }
    setTimeFormat(nd.settings?.time_format);
    // Reload from server to stay in sync
    await reload();
  }, [reload]);

  const login = async (emailOrUsername, password) => {
    try {
      const { user: u, token } = await api.post("/auth/login", { email: emailOrUsername, password });
      // Enforce role matches intended path from landing page
      if (intendedRole === "teacher" && u.role === "client") {
        return { error: 'This is a student account. Please go back and use "Sign in as Student".' };
      }
      if (intendedRole === "student" && (u.role === "teacher" || u.role === "admin")) {
        return { error: 'This is a teacher account. Please go back and use "Sign in as Teacher".' };
      }
      if (token) { api.token = token; localStorage.setItem("session_token", token); }
      setUser(u);
      await loadData();
      return { ok: true };
    } catch { return { error: "Invalid credentials" }; }
  };

  const completeSetup = async (username, newPassword, avatarColor) => {
    await api.patch(`/users/${user.id}`, { username, avatar_color: avatarColor, setup_complete: true, ...(newPassword ? { password: newPassword } : {}) });
    setUser({ ...user, username, avatar_color: avatarColor, setup_complete: true });
    await reload();
  };

  const completeTeacherOnboarding = async () => {
    await api.patch(`/users/${user.id}`, { setup_complete: true });
    setUser({ ...user, setup_complete: true });
    await loadData();
  };

  const urlInviteCode = new URLSearchParams(window.location.search).get("invite");
  const [intendedRole, setIntendedRole] = useState(urlInviteCode ? "student" : null); // "teacher" | "student" | null
  const [startRegister, setStartRegister] = useState(false);
  const logout = async () => {
    try { await api.post("/auth/logout", {}); } catch {}
    api.token = ""; localStorage.removeItem("session_token");
    setUser(null);
    setIntendedRole(null);
    setData({ users: [], students: [], packages: [], purchases: [], lessons: [], settings: publicSettings, audit: [], invoices: [] });
  };

  const register = async (name, email, password, role, inviteCode, address) => {
    try {
      const { user: u, token } = await api.post("/auth/register", { name, email, password, role, invite_code: inviteCode, address: address || undefined });
      if (token) { api.token = token; localStorage.setItem("session_token", token); }
      setUser(u);
      if (u.approved !== false) await loadData();
      return null;
    } catch (e) { return e.message; }
  };

  if (loading) return <div style={{ fontFamily: T.font, display: "flex", alignItems: "center", justifyContent: "center", height: "100vh", background: T.bg, color: T.textMuted }}>Loading…</div>;
  if (initErr) return <div style={{ fontFamily: T.font, display: "flex", alignItems: "center", justifyContent: "center", height: "100vh", background: T.bg, padding: "24px" }}><div style={{ color: "#DC2626", maxWidth: "400px" }}>{initErr}</div></div>;
  if (resetToken) return <ResetPasswordScreen token={resetToken} onDone={() => { setResetToken(null); window.history.replaceState({}, "", window.location.pathname); }} />;
  if (!user && !intendedRole) return <LandingPage onProviderSignIn={() => { setStartRegister(false); setIntendedRole("teacher"); }} onProviderRegister={() => { setStartRegister(true); setIntendedRole("teacher"); }} onClientSignIn={() => { setStartRegister(false); setIntendedRole("student"); }} onClientRegister={() => { setStartRegister(true); setIntendedRole("student"); }} settings={{ ...publicSettings, ...data.settings }} />;
  if (!user) return <LoginScreen onLogin={login} onRegister={register} intendedRole={intendedRole} initialMode={startRegister ? "register" : "login"} initialInviteCode={urlInviteCode || ""} onBack={() => { setIntendedRole(null); setStartRegister(false); }} data={{ ...data, settings: { ...publicSettings, ...data.settings } }} />;
  if (user.role === "teacher" && user.approved === false) return <PendingApprovalScreen user={user} onLogout={logout} />;
  if (user.role === "teacher" && !user.setup_complete) return <TeacherSetupWizard user={user} onComplete={completeTeacherOnboarding} onLogout={logout} />;
  if (user.role === "teacher" || user.role === "admin") return <AdminDashboard data={data} save={save} reload={reload} user={user} onLogout={logout} onUserUpdate={setUser} />;
  if (!user.setup_complete && user.role === "client") return <FirstLoginSetup user={user} onComplete={completeSetup} onLogout={logout} />;
  return <ClientDashboard data={data} save={save} reload={reload} user={user} onLogout={logout} onUserUpdate={setUser} />;
}

// ═══════════════════════════════════════════════
// LANDING PAGE
// ═══════════════════════════════════════════════
function LandingPage({ onProviderSignIn, onProviderRegister, onClientSignIn, onClientRegister }) {
  const featureCards = [
    { tone: "cool", title: "Session management", body: "Schedule sessions, record attendance, and keep a full history, searchable and filterable by contact or month." },
    { tone: "warm", title: "Payments & balances", body: "Log payments against packages, track credit usage, and see at a glance who is up to date and who has an outstanding balance." },
    { tone: "cool", title: "Professional invoices", body: "Generate branded PDF invoices with your logo, business details, and tax support. Suitable for individual and corporate clients." },
    { tone: "warm", title: "Flexible contact types", body: "Add individual contacts or linked groups, ideal for families, couples, or corporate accounts with multiple participants." },
    { tone: "cool", title: "Packages & credit", body: "Create packages for any billing model: fixed-session bundles, open-ended credit, or recurring arrangements." },
    { tone: "warm", title: "Private & secure", body: "Each provider's data is completely isolated. Clients only see their own records. No advertising, no data sharing." },
  ];
  return (
    <div style={{ fontFamily: T.font, minHeight: "100vh", background: T.bg }}>
      <GlobalStyles />

      {/* ── Hero (unchanged) ── */}
      <div style={{ position: "relative", background: "url(/faces.webp) center 30% / cover no-repeat", minHeight: "420px", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", paddingBottom: "90px" }}>
        <div style={{ position: "absolute", inset: 0, background: "linear-gradient(to right, rgba(254,157,46,0.78) 1%, rgba(33,179,241,0.78) 94%)" }} />
        <div style={{ position: "relative", zIndex: 1, textAlign: "center", padding: "56px 20px 0" }}>
          <div style={{ width: "92px", height: "92px", borderRadius: "22px", overflow: "hidden", margin: "0 auto 24px", boxShadow: "0 8px 32px rgba(0,0,0,0.28)" }}>
            <img src="/b21-logo.png" alt="Bridging21 Studio" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
          </div>
          <div style={{ fontSize: "58px", fontWeight: 800, color: "#fff", letterSpacing: "-2px", lineHeight: 1, textShadow: "0 2px 24px rgba(0,0,0,0.22)" }}>
            Bridging21 Studio
          </div>
          <div style={{ fontSize: "16px", color: "rgba(255,255,255,0.75)", marginTop: "16px", letterSpacing: "0.3px" }}>
            Manage sessions, scheduling, and payments
          </div>
        </div>
        <div style={{ position: "absolute", bottom: -1, left: 0, right: 0 }}>
          <svg viewBox="0 0 1440 90" preserveAspectRatio="none" style={{ display: "block", width: "100%", height: "90px" }}>
            <path d="M0,90 C480,0 960,0 1440,90 L1440,90 L0,90 Z" fill={T.bg} />
          </svg>
        </div>
      </div>

      {/* ── Role cards ── */}
      <div style={{ padding: "16px 0 8px", textAlign: "center", fontSize: "11px", fontWeight: 700, letterSpacing: "1px", textTransform: "uppercase", color: T.textMuted }}>
        How would you like to sign in?
      </div>
      <div style={{ display: "flex", justifyContent: "center", alignItems: "flex-start", gap: "28px", padding: "20px 24px 56px", flexWrap: "wrap" }}>

        {/* Provider */}
        <div onClick={onProviderSignIn} className="landing-card" style={{ background: T.surface, borderRadius: "20px", padding: "40px 36px", width: "300px", maxWidth: "100%", boxShadow: T.shadowMd, border: `1px solid ${T.border}`, borderTop: "5px solid #FE9D2E", display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center" }}>
          <div style={{ fontSize: "24px", fontWeight: 800, color: T.text, marginBottom: "12px", letterSpacing: "-0.4px" }}>I'm a Provider</div>
          <div style={{ fontSize: "14px", color: T.textMuted, lineHeight: 1.7, marginBottom: "28px" }}>
            Whether you're a tutor, coach, therapist, or trainer, Bridging21 Studio helps you manage your contacts, sessions, payments and invoices in one place.
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: "10px", width: "100%" }}>
            <button onClick={onProviderSignIn} style={{ ...styles.btnPrimary, background: "linear-gradient(135deg, #FE9D2E 0%, #f97316 100%)", boxShadow: "0 4px 14px rgba(254,157,46,0.4)", width: "100%", justifyContent: "center", padding: "13px", fontSize: "15px", fontWeight: 700, borderRadius: "12px" }}>Sign in →</button>
            <button onClick={onProviderRegister} style={{ ...styles.btnPrimary, background: "white", color: "#d97706", border: "1.5px solid #fcd34d", boxShadow: "none", width: "100%", justifyContent: "center", padding: "11px", fontSize: "14px", fontWeight: 600, borderRadius: "12px" }}>Create an account</button>
          </div>
        </div>

        {/* Client */}
        <div onClick={onClientSignIn} className="landing-card" style={{ background: T.surface, borderRadius: "20px", padding: "40px 36px", width: "300px", maxWidth: "100%", boxShadow: T.shadowMd, border: `1px solid ${T.border}`, borderTop: `5px solid ${T.accent}`, display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center" }}>
          <div style={{ fontSize: "24px", fontWeight: 800, color: T.text, marginBottom: "12px", letterSpacing: "-0.4px" }}>I'm a Client</div>
          <div style={{ fontSize: "14px", color: T.textMuted, lineHeight: 1.7, marginBottom: "28px", flex: 1 }}>
            View your upcoming sessions, check your account balance and keep track of your payment history. Everything is shared with you directly by your provider.
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: "10px", width: "100%" }}>
            <button onClick={onClientSignIn} style={{ ...styles.btnPrimary, width: "100%", justifyContent: "center", padding: "13px", fontSize: "15px", fontWeight: 700, borderRadius: "12px" }}>Sign in →</button>
            <button onClick={onClientRegister} style={{ ...styles.btnPrimary, background: "white", color: T.accent, border: `1.5px solid ${T.accentMid || "#99f6e4"}`, boxShadow: "none", width: "100%", justifyContent: "center", padding: "11px", fontSize: "14px", fontWeight: 600, borderRadius: "12px" }}>Register with an invite code</button>
            <div style={{ fontSize: "11px", color: T.textLight, marginTop: "2px", lineHeight: 1.5 }}>New here? You'll need an invite code from your provider to register.</div>
          </div>
        </div>

      </div>

      {/* ── Features ── */}
      <div style={{ background: "white", padding: "56px 24px 64px" }}>
        <div style={{ textAlign: "center", marginBottom: "40px" }}>
          <div style={{ display: "inline-block", background: T.accentLight, color: T.accent, fontSize: "11px", fontWeight: 700, letterSpacing: "0.5px", textTransform: "uppercase", borderRadius: "999px", padding: "4px 14px", marginBottom: "14px" }}>What's included</div>
          <div style={{ fontFamily: T.font, fontSize: "28px", fontWeight: 800, color: T.text, marginBottom: "8px", letterSpacing: "-0.5px" }}>Everything in one place</div>
          <div style={{ fontSize: "15px", color: T.textMuted, maxWidth: "440px", margin: "0 auto", lineHeight: 1.7 }}>Bridging21 Studio handles the business side of your practice so you can focus on the work that matters.</div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: "16px", maxWidth: "900px", margin: "0 auto" }}>
          {featureCards.map((f, i) => (
            <div key={i} style={{ borderRadius: "18px", padding: "24px", border: `1px solid ${f.tone === "warm" ? "rgba(254,157,46,0.2)" : "rgba(13,148,136,0.15)"}`, background: f.tone === "warm" ? "rgba(254,157,46,0.06)" : "rgba(13,148,136,0.05)" }}>
              <div style={{ fontFamily: T.font, fontSize: "16px", fontWeight: 700, color: T.text, marginBottom: "6px" }}>
                {f.title}
                {f.badge && <span style={{ display: "inline-block", background: "#fef3c7", color: "#92400e", fontSize: "10px", fontWeight: 700, letterSpacing: "0.5px", textTransform: "uppercase", borderRadius: "999px", padding: "2px 8px", marginLeft: "8px", verticalAlign: "middle" }}>{f.badge}</span>}
              </div>
              <div style={{ fontSize: "13px", color: T.textMuted, lineHeight: 1.65 }}>{f.body}</div>
            </div>
          ))}
        </div>
      </div>

      {/* ── Footer ── */}
      <div style={{ background: "#0891B2", padding: "24px 32px", display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" }}>
        <div style={{ fontFamily: T.font, fontWeight: 700, fontSize: "14px", color: "white" }}>Bridging21 Studio</div>
        <div style={{ fontSize: "12px", color: "rgba(255,255,255,0.85)" }}>© {new Date().getFullYear()} Bridging21. All rights reserved.</div>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════
// FORGOT PASSWORD SCREEN
// ═══════════════════════════════════════════════
function ForgotPasswordScreen({ onBack }) {
  const [email, setEmail] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [done, setDone] = React.useState(false);
  const [error, setError] = React.useState("");

  const submit = async () => {
    if (!email.trim()) { setError("Please enter your email or username."); return; }
    setBusy(true); setError("");
    try {
      await api.post("/auth/forgot", { email: email.trim() });
      setDone(true);
    } catch(e) { setError(e.message); }
    setBusy(false);
  };

  return (
    <div style={{ fontFamily: T.font, minHeight: "100vh", background: "linear-gradient(to right, rgba(254,157,46,0.78) 1%, rgba(33,179,241,0.78) 94%), url(/faces.webp) center / cover no-repeat", display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
      <GlobalStyles />
      <div style={{ ...styles.card, width: "400px", maxWidth: "100%", boxShadow: "0 24px 64px rgba(5,74,88,0.35)", border: "none", borderTop: `4px solid ${T.accent}` }}>
        <div style={{ textAlign: "center", marginBottom: "28px" }}>
          <div style={{ width: "72px", height: "72px", borderRadius: "16px", overflow: "hidden", margin: "0 auto 16px", boxShadow: T.shadowMd }}>
            <img src="/b21-logo.png" alt="Bridging21 Studio" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
          </div>
          <div style={{ fontSize: "26px", fontWeight: 700, color: T.text, fontFamily: T.font, letterSpacing: "-0.3px" }}>Reset password</div>
          <div style={{ fontSize: "12px", fontWeight: 600, color: T.accent, letterSpacing: "0.5px", textTransform: "uppercase", marginTop: "4px" }}>by Bridging21</div>
          <div style={{ fontSize: "13px", color: T.textMuted, marginTop: "8px" }}>
            {done ? "Check your email" : "Enter your email and we'll send a reset link"}
          </div>
        </div>

        {done ? (
          <div>
            <div style={{ background: T.successLight, border: `1px solid ${T.success}44`, borderRadius: T.radius, padding: "14px 16px", marginBottom: "20px", fontSize: "13px", color: T.success, lineHeight: 1.6 }}>
              ✓ If that email is registered, a reset link is on its way. Check your inbox (and spam folder).
            </div>
            <button onClick={onBack} style={{ ...styles.btnPrimary, width: "100%", justifyContent: "center" }}>Back to sign in</button>
          </div>
        ) : (
          <div>
            <Field label="Email or username">
              <Input value={email} onChange={e => setEmail(e.target.value)} placeholder="your@email.com"
                autoFocus onKeyDown={e => e.key === "Enter" && submit()} />
            </Field>
            {error && <div style={{ color: T.warn, fontSize: "13px", marginBottom: "12px" }}>⚠ {error}</div>}
            <button onClick={submit} disabled={busy}
              style={{ ...styles.btnPrimary, width: "100%", justifyContent: "center", padding: "10px", marginBottom: "12px" }}>
              {busy ? "Sending…" : "Send reset link"}
            </button>
            <button onClick={onBack} style={{ ...styles.btnGhost, width: "100%", justifyContent: "center", color: T.textMuted }}>
              ← Back to sign in
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════
// RESET PASSWORD SCREEN
// ═══════════════════════════════════════════════
function ResetPasswordScreen({ token, onDone }) {
  const [pw, setPw] = React.useState("");
  const [pw2, setPw2] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [done, setDone] = React.useState(false);
  const [error, setError] = React.useState("");

  const submit = async () => {
    if (pw.length < 4) { setError("Password must be at least 4 characters."); return; }
    if (pw !== pw2) { setError("Passwords don't match."); return; }
    setBusy(true); setError("");
    try {
      await api.post("/auth/reset", { token, password: pw });
      setDone(true);
    } catch(e) { setError(e.message); }
    setBusy(false);
  };

  return (
    <div style={{ fontFamily: T.font, minHeight: "100vh", background: "linear-gradient(to right, rgba(254,157,46,0.78) 1%, rgba(33,179,241,0.78) 94%), url(/faces.webp) center / cover no-repeat", display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
      <GlobalStyles />
      <div style={{ ...styles.card, width: "400px", maxWidth: "100%", boxShadow: "0 24px 64px rgba(5,74,88,0.35)", border: "none", borderTop: `4px solid ${T.accent}` }}>
        <div style={{ textAlign: "center", marginBottom: "28px" }}>
          <div style={{ width: "72px", height: "72px", borderRadius: "16px", overflow: "hidden", margin: "0 auto 16px", boxShadow: T.shadowMd }}>
            <img src="/b21-logo.png" alt="Bridging21 Studio" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
          </div>
          <div style={{ fontSize: "26px", fontWeight: 700, color: T.text, fontFamily: T.font, letterSpacing: "-0.3px" }}>
            {done ? "Password updated!" : "Choose a new password"}
          </div>
          <div style={{ fontSize: "12px", fontWeight: 600, color: T.accent, letterSpacing: "0.5px", textTransform: "uppercase", marginTop: "4px" }}>by Bridging21</div>
        </div>

        {done ? (
          <div>
            <div style={{ background: T.successLight, border: `1px solid ${T.success}44`, borderRadius: T.radius, padding: "14px 16px", marginBottom: "20px", fontSize: "13px", color: T.success }}>
              ✓ Your password has been updated. You can now sign in.
            </div>
            <button onClick={onDone} style={{ ...styles.btnPrimary, width: "100%", justifyContent: "center" }}>Go to sign in</button>
          </div>
        ) : (
          <div>
            <Field label="New password">
              <Input type="password" value={pw} onChange={e => setPw(e.target.value)}
                placeholder="At least 4 characters" autoFocus />
            </Field>
            <Field label="Confirm password">
              <Input type="password" value={pw2} onChange={e => setPw2(e.target.value)}
                placeholder="••••••••" onKeyDown={e => e.key === "Enter" && submit()} />
            </Field>
            {error && <div style={{ color: T.warn, fontSize: "13px", marginBottom: "12px" }}>⚠ {error}</div>}
            <button onClick={submit} disabled={busy}
              style={{ ...styles.btnPrimary, width: "100%", justifyContent: "center", padding: "10px" }}>
              {busy ? "Saving…" : "Set new password"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════
// LOGIN
// ═══════════════════════════════════════════════
function PendingApprovalScreen({ user, onLogout }) {
  return (
    <div style={{ fontFamily: T.font, minHeight: "100vh", background: T.bg, display: "flex", alignItems: "center", justifyContent: "center", padding: "24px" }}>
      <GlobalStyles />
      <div style={{ ...styles.card, maxWidth: "420px", width: "100%", textAlign: "center", padding: "40px 32px" }}>
        <div style={{ width: "56px", height: "56px", borderRadius: "50%", background: T.amberLight, display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 20px", fontSize: "24px" }}>
          ⏳
        </div>
        <h2 style={{ fontSize: "20px", fontWeight: 700, margin: "0 0 10px", color: T.text }}>Account pending approval</h2>
        <p style={{ fontSize: "14px", color: T.textMuted, lineHeight: 1.6, margin: "0 0 24px" }}>
          Hi {user.name} - your teacher account has been created and is waiting for review by the platform administrator. You'll be able to sign in once it's approved.
        </p>
        <p style={{ fontSize: "12px", color: T.textMuted, margin: "0 0 24px" }}>
          Registered as: <strong style={{ color: T.text }}>{user.email}</strong>
        </p>
        <button onClick={onLogout} style={{ ...styles.btnSecondary, width: "100%", justifyContent: "center" }}>
          Sign out
        </button>
      </div>
    </div>
  );
}

function LoginScreen({ onLogin, onRegister, onBack, intendedRole, initialMode, initialInviteCode, data }) {
  const [mode, setMode] = useState(initialInviteCode ? "register" : (initialMode || "login")); // "login" | "register" | "forgot"
  const [name, setName] = useState("");
  const [policyAccepted, setPolicyAccepted] = useState(false);
  const [privacyAccepted, setPrivacyAccepted] = useState(false);
  const [showPrivacy, setShowPrivacy] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [regRole, setRegRole] = useState(intendedRole === "student" ? "student" : "teacher"); // "teacher" | "student"
  const [inviteCode, setInviteCode] = useState(initialInviteCode || "");
  const [inviteTeacher, setInviteTeacher] = useState(null); // { teacher_name } | null | "invalid"
  const [checkingCode, setCheckingCode] = useState(false);
  const [homeAddress, setHomeAddress] = useState("");
  const policy = data?.settings?.cancellation_policy || "";
  const switchMode = () => { setMode(m => m === "login" ? "register" : "login"); setError(""); setPolicyAccepted(false); setPrivacyAccepted(false); };

  // Refs must be declared before any conditional returns (React rules of hooks)
  const emailRef = React.useRef();
  const pwRef = React.useRef();
  const pw2Ref = React.useRef();

  // Debounced invite code lookup
  React.useEffect(() => {
    setInviteTeacher(null);
    if (regRole !== "student" || inviteCode.trim().length < 6) return;
    const t = setTimeout(async () => {
      setCheckingCode(true);
      try {
        const data = await api.get(`/auth/invite/${inviteCode.trim().toUpperCase()}`);
        setInviteTeacher(data);
      } catch {
        setInviteTeacher("invalid");
      }
      setCheckingCode(false);
    }, 500);
    return () => clearTimeout(t);
  }, [inviteCode, regRole]);

  if (mode === "forgot") return <ForgotPasswordScreen onBack={() => setMode("login")} />;

  const doLogin = async () => {
    setBusy(true); setError("");
    const emailVal = emailRef.current?.value || "";
    const pwVal = pwRef.current?.value || "";
    const result = await onLogin(emailVal, pwVal);
    if (result?.error) { setError(result.error); setBusy(false); }
  };

  const doRegister = async () => {
    const emailVal = emailRef.current?.value || "";
    const pwVal = pwRef.current?.value || "";
    const pw2Val = pw2Ref.current?.value || "";
    if (pwVal !== pw2Val) { setError("Passwords don't match"); return; }
    if (pwVal.length < 8) { setError("Password must be at least 8 characters"); return; }
    if (!name || !emailVal) { setError("Name and email are required"); return; }
    if (regRole === "student" && !inviteCode.trim()) { setError("Please enter your teacher's invite code."); return; }
    if (regRole === "student" && inviteTeacher === "invalid") { setError("That invite code isn't valid. Please check with your teacher."); return; }
    if (policy && !policyAccepted) { setError("Please read and accept the cancellation policy to continue."); return; }
    if (regRole === "teacher" && !privacyAccepted) { setError("Please accept the Privacy Policy and Terms to continue."); return; }
    setBusy(true); setError("");
    const err = await onRegister(name, emailVal, pwVal, regRole, inviteCode.trim().toUpperCase(), homeAddress.trim());
    if (err) { setError(err); setBusy(false); }
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter") mode === "login" ? doLogin() : doRegister();
  };

  return (
    <div style={{ fontFamily: T.font, minHeight: "100vh", background: "#fff" }}>
      <GlobalStyles />

      {/* ── Hero ── */}
      <div style={{ position: "relative", background: "url(/faces.webp) center top / cover no-repeat", minHeight: "300px", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", paddingBottom: "70px" }}>
        <div style={{ position: "absolute", inset: 0, background: "linear-gradient(to right, rgba(254,157,46,0.75) 1%, rgba(33,179,241,0.75) 94%)" }} />
        <div style={{ position: "relative", zIndex: 1, textAlign: "center", padding: "40px 20px 0" }}>
          <div style={{ width: "80px", height: "80px", borderRadius: "18px", overflow: "hidden", margin: "0 auto 20px", boxShadow: "0 6px 24px rgba(0,0,0,0.28)" }}>
            <img src="/b21-logo.png" alt="Bridging21 Studio" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
          </div>
          <div style={{ fontSize: "38px", fontWeight: 800, color: "#fff", letterSpacing: "-1px", lineHeight: 1, textShadow: "0 2px 16px rgba(0,0,0,0.25)" }}>Bridging21 Studio</div>
          <div style={{ fontSize: "15px", color: "rgba(255,255,255,0.72)", marginTop: "14px", letterSpacing: "0.2px" }}>
            Manage sessions, scheduling, and payments
          </div>
        </div>
        {/* Bridge curve */}
        <div style={{ position: "absolute", bottom: -1, left: 0, right: 0 }}>
          <svg viewBox="0 0 1440 80" preserveAspectRatio="none" style={{ display: "block", width: "100%", height: "80px" }}>
            <path d="M0,80 C480,0 960,0 1440,80 L1440,80 L0,80 Z" fill="#ffffff" />
          </svg>
        </div>
      </div>

      {/* ── Form ── */}
      <div style={{ display: "flex", justifyContent: "center", padding: "4px 16px 48px" }}>
        <div style={{ width: "420px", maxWidth: "100%" }}>
          <div style={{ textAlign: "center", marginBottom: "24px" }}>
            {onBack && (
              <button onClick={onBack} style={{ background: "none", border: "none", color: T.textMuted, cursor: "pointer", fontFamily: T.font, fontSize: "13px", padding: "0 0 12px", display: "flex", alignItems: "center", gap: "4px", margin: "0 auto" }}>
                ← Back
              </button>
            )}
            {intendedRole && (
              <div style={{ display: "inline-block", fontSize: "11px", fontWeight: 700, letterSpacing: "1.5px", textTransform: "uppercase", color: intendedRole === "teacher" ? "#FE9D2E" : T.accent, background: intendedRole === "teacher" ? "#FFF4E6" : T.accentLight, borderRadius: "20px", padding: "4px 12px", marginBottom: "10px" }}>
                {intendedRole === "teacher" ? "Teacher sign-in" : "Student sign-in"}
              </div>
            )}
            <div style={{ fontSize: "20px", fontWeight: 700, color: T.text, letterSpacing: "-0.2px" }}>
              {mode === "login" ? "Sign in to your account" : "Create your account"}
            </div>
          </div>

          {mode === "login" ? (
            <div>
              <Field label="Email or username"><input ref={emailRef} style={styles.input} placeholder="email or username" autoFocus onKeyDown={handleKeyDown} /></Field>
              <Field label="Password"><input ref={pwRef} type="password" style={styles.input} placeholder="••••••••" onKeyDown={handleKeyDown} /></Field>
              {error && <div style={{ color: T.warn, fontSize: "13px", marginBottom: "12px" }}>{error}</div>}
              <button onClick={doLogin} disabled={busy} style={{ ...styles.btnPrimary, width: "100%", justifyContent: "center", padding: "11px", fontSize: "15px" }}>{busy ? "Signing in…" : "Sign in"}</button>
              <button onClick={() => setMode("forgot")} style={{ ...styles.btnGhost, width: "100%", justifyContent: "center", fontSize: "13px", color: T.textMuted, marginTop: "8px" }}>
                Forgot password?
              </button>
            </div>
          ) : (
            <div>
              {/* Role selector — only shown when no intended role was pre-selected from landing page */}
              {!intendedRole && (
                <div style={{ marginBottom: "18px" }}>
                  <div style={styles.label}>I am a…</div>
                  <div style={{ display: "flex", gap: "8px" }}>
                    {[{ v: "teacher", label: "Teacher" }, { v: "student", label: "Student" }].map(({ v, label }) => (
                      <button key={v} type="button" onClick={() => { setRegRole(v); setError(""); setInviteCode(""); setInviteTeacher(null); }}
                        style={{ ...baseBtn, flex: 1, justifyContent: "center", padding: "10px",
                          background: regRole === v ? T.accent : T.surface,
                          color: regRole === v ? "#fff" : T.textMuted,
                          border: `1.5px solid ${regRole === v ? T.accent : T.border}` }}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {regRole === "student" && (
                <div style={{ marginBottom: "16px" }}>
                  <div style={styles.label}>Teacher invite code</div>
                  <input
                    value={inviteCode}
                    onChange={e => setInviteCode(e.target.value.toUpperCase())}
                    style={{ ...styles.input, letterSpacing: "3px", fontWeight: 700, textTransform: "uppercase" }}
                    placeholder="e.g. AB3XYZ78"
                    maxLength={10}
                    onKeyDown={handleKeyDown}
                  />
                  {checkingCode && <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "4px" }}>Checking code…</div>}
                  {!checkingCode && inviteTeacher && inviteTeacher !== "invalid" && (
                    <div style={{ fontSize: "12px", color: T.accent, marginTop: "4px", fontWeight: 600 }}>
                      ✓ Code accepted — registering with {inviteTeacher.teacher_name}
                    </div>
                  )}
                  {!checkingCode && inviteTeacher === "invalid" && (
                    <div style={{ fontSize: "12px", color: T.warn, marginTop: "4px" }}>
                      Code not found. Please check with your teacher.
                    </div>
                  )}
                  <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "4px" }}>Ask your teacher for their invite code to create an account.</div>
                </div>
              )}

              {regRole === "student" && (
                <div style={{ marginBottom: "16px" }}>
                  <div style={styles.label}>Home address <span style={{ fontWeight: 400, color: T.textMuted }}>(optional)</span></div>
                  <input
                    value={homeAddress}
                    onChange={e => setHomeAddress(e.target.value)}
                    style={styles.input}
                    placeholder="e.g. 12 Al Wasl Road, Dubai"
                    onKeyDown={handleKeyDown}
                  />
                  <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "4px" }}>If your teacher comes to you, this lets them navigate directly from your contact card.</div>
                </div>
              )}

              <Field label="Full Name"><Input value={name} onChange={e => setName(e.target.value)} placeholder="Jane Smith" autoFocus onKeyDown={handleKeyDown} /></Field>
              <Field label="Email"><input ref={emailRef} style={styles.input} placeholder="your@email.com" onKeyDown={handleKeyDown} /></Field>
              <Field label="Password"><input ref={pwRef} type="password" style={styles.input} placeholder="••••••••" onKeyDown={handleKeyDown} /></Field>
              <Field label="Confirm Password"><input ref={pw2Ref} type="password" style={styles.input} placeholder="••••••••" onKeyDown={handleKeyDown} /></Field>

              {regRole === "teacher" && (
                <>
                  <div style={{ background: T.amberLight, border: `1px solid ${T.amber}55`, borderRadius: T.radius, padding: "10px 12px", marginBottom: "14px", fontSize: "12px", color: T.text, lineHeight: 1.6 }}>
                    Teacher accounts require admin approval before you can sign in. You'll be notified by email once your account is reviewed.
                  </div>
                  <div style={{ marginBottom: "14px" }}>
                    <label style={{ display: "flex", alignItems: "flex-start", gap: "10px", cursor: "pointer" }}>
                      <input type="checkbox" checked={privacyAccepted} onChange={e => setPrivacyAccepted(e.target.checked)}
                        style={{ marginTop: "2px", accentColor: T.accent, width: "15px", height: "15px", flexShrink: 0 }} />
                      <span style={{ fontSize: "12px", color: T.text, lineHeight: 1.5 }}>
                        I agree to the{" "}
                        <button type="button" onClick={() => setShowPrivacy(true)} style={{ background: "none", border: "none", color: T.accent, cursor: "pointer", fontFamily: T.font, fontSize: "12px", fontWeight: 700, padding: 0, textDecoration: "underline" }}>Privacy Policy</button>
                        {" "}and take responsibility for obtaining consent for any minors I add to the platform.
                      </span>
                    </label>
                  </div>
                </>
              )}
              {policy && (
                <div style={{ marginBottom: "14px" }}>
                  <div style={{ background: T.amberLight, border: `1px solid ${T.amber}55`, borderRadius: T.radius, padding: "10px 12px", marginBottom: "10px" }}>
                    <div style={{ fontSize: "11px", fontWeight: 700, color: T.amber, textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "5px" }}>Cancellation policy</div>
                    <div style={{ fontSize: "12px", color: T.text, lineHeight: 1.6 }}>{policy}</div>
                  </div>
                  <label style={{ display: "flex", alignItems: "flex-start", gap: "10px", cursor: "pointer" }}>
                    <input type="checkbox" checked={policyAccepted} onChange={e => setPolicyAccepted(e.target.checked)}
                      style={{ marginTop: "2px", accentColor: T.accent, width: "15px", height: "15px", flexShrink: 0 }} />
                    <span style={{ fontSize: "12px", color: T.text, lineHeight: 1.5 }}>I have read and agree to the cancellation policy above.</span>
                  </label>
                </div>
              )}
              {error && <div style={{ color: T.warn, fontSize: "13px", marginBottom: "12px" }}>{error}</div>}
              <button onClick={doRegister} disabled={busy || (!!policy && !policyAccepted) || (regRole === "teacher" && !privacyAccepted)}
                style={{ ...styles.btnPrimary, width: "100%", justifyContent: "center", padding: "11px", fontSize: "15px", opacity: ((!!policy && !policyAccepted) || (regRole === "teacher" && !privacyAccepted)) ? 0.5 : 1 }}>
                {busy ? "Creating account…" : "Create account"}
              </button>
            </div>
          )}

          <div style={{ textAlign: "center", marginTop: "16px", fontSize: "13px", color: T.textMuted }}>
            {mode === "login"
              ? <>Don't have an account? <button onClick={switchMode} style={{ background: "none", border: "none", color: T.accent, cursor: "pointer", fontFamily: T.font, fontSize: "13px", fontWeight: 700, padding: 0 }}>Register</button></>
              : <>Already have an account? <button onClick={switchMode} style={{ background: "none", border: "none", color: T.accent, cursor: "pointer", fontFamily: T.font, fontSize: "13px", fontWeight: 700, padding: 0 }}>Sign in</button></>
            }
          </div>
          <div style={{ textAlign: "center", marginTop: "10px" }}>
            <button type="button" onClick={() => setShowPrivacy(true)} style={{ background: "none", border: "none", color: T.textMuted, cursor: "pointer", fontFamily: T.font, fontSize: "11px", padding: 0, textDecoration: "underline" }}>Privacy Policy</button>
          </div>
        </div>
      </div>
      <PrivacyModal open={showPrivacy} onClose={() => setShowPrivacy(false)} />
    </div>
  );
}

// ═══════════════════════════════════════════════
// HELP / FAQ MODAL
// ═══════════════════════════════════════════════
const FAQ_SECTIONS = [
  {
    title: "Getting started",
    items: [
      { q: "What is Bridging21 Studio?", a: "A private app for independent teachers to manage their students, sessions, packages, and payments - all in one place. Everything is linked to your account, so your data is completely separate from other teachers." },
      { q: "How do I add my first student?", a: "Go to People and click Add. Fill in their name and contact type — most students are 'Individual'. Once added, you can record a payment and start booking sessions." },
      { q: "What are the different contact types?", a: React.createElement("div", null,
        React.createElement("div", { style: { marginBottom: "10px", fontSize: "13px", color: "inherit" } }, "There are six types. Tap the ⓘ button next to 'Contact Type' when adding a contact to see this at any time."),
        [
          { label: "Individual", attends: "✅", credits: "✅", desc: "The most common type — pays for and attends their own sessions." },
          { label: "Account holder", attends: "—", credits: "✅", desc: "Pays for others but doesn't attend (e.g. a parent)." },
          { label: "Account holder + Student", attends: "✅", credits: "✅", desc: "Pays and also attends from the same credit balance." },
          { label: "Linked student", attends: "✅", credits: "—", desc: "Attends sessions; credits drawn from a linked account holder." },
          { label: "Company / School", attends: "—", credits: "✅", desc: "Organisation billed for sessions. No portal login." },
          { label: "Company / School Group", attends: "✅", credits: "—", desc: "Named group within a company — billed to the parent organisation." },
        ].map(row => React.createElement("div", { key: row.label, style: { display: "flex", gap: "8px", padding: "6px 0", borderBottom: "1px solid #e5e7eb", alignItems: "flex-start" } },
          React.createElement("div", { style: { minWidth: "160px", fontWeight: 600, fontSize: "12px" } }, row.label),
          React.createElement("div", { style: { fontSize: "12px", color: "#6b7280" } }, row.desc)
        ))
      )},
      { q: "How do I set up a parent paying for a child?", a: "Add the parent as an 'Account holder' contact and record their payment against that account. Then add the child as a 'Linked student' and link them to the parent. When you book a session for the child, their hours are drawn from the parent's credit balance." },
    ],
  },
  {
    title: "Packages",
    items: [
      { q: "What is a package?", a: "A package is a pre-payment for sessions - it can be a single session or a multi-session bundle. For example, you might have a '10-hour bundle' or simply a 'Single session' package. Think of it as the rate card for your services." },
      { q: "Can I have different packages for different subjects or session types?", a: "Yes. Create as many packages as you need - one for private sessions, one for group sessions, one for trials, etc. When recording a payment you choose which package applies." },
      { q: "A student wants to pay a non-standard amount - what do I do?", a: "On the Payments page, use the quick package creation link below the Package selector to create a one-off package on the spot with the exact price and hours. This keeps all your records tidy without cluttering your main package list." },
      { q: "How do I retire an old package?", a: "On the Packages page, click the three-dot menu on the package and choose 'Edit / new version'. When you save a new version the old one is automatically retired - existing purchases are preserved." },
    ],
  },
  {
    title: "Sessions",
    items: [
      { q: "How does session credit work?", a: "When you record a payment, the student's package gives them a credit balance (hours or sessions). Each session you mark as completed automatically deducts from that balance. You can see each student's remaining balance on their People card." },
      { q: "Can I book a session for a group?", a: "Yes - when adding a session set the Type to 'Group', then select all the attendees. For each attendee you choose which package their credit comes from." },
      { q: "What does the Notes field on a session do?", a: "The session notes field is yours to use however you like - jot down what was covered, homework set, a reminder for next time, or anything you want to remember about that session. You can view all your session notes organised by student on the Notes page." },
      { q: "Can I book recurring sessions?", a: "Yes. In Add Session, choose a repeat option: Weekly, Fortnightly, or Custom (set your own interval in days or weeks). You also set how many occurrences to create." },
      { q: "What is a Trial session?", a: "Selecting 'Trial (no charge)' as the session type means no credit is deducted from any package. Use it for introductory sessions you offer for free." },
    ],
  },
  {
    title: "Payments",
    items: [
      { q: "When should I record a payment?", a: "Whenever a student pays you - before or after sessions. Recording a payment is what gives them a credit balance to draw from." },
      { q: "What is the Discount field?", a: "An optional amount deducted from the full package price. The 'Paid' field is what was actually received. These are separate so you can track both the discount you gave and the actual cash received." },
      { q: "Can I edit a payment after saving it?", a: "Yes - click the pencil icon on any payment row. Hours and credits recalculate automatically when you save the edit." },
    ],
  },
  {
    title: "Calendar",
    items: [
      { q: "What does the Calendar do?", a: "The Calendar is your scheduling hub. It shows a live week view (6am–10pm) with all your sessions visible. Click any empty slot to create a session, click an existing one to edit it, or drag sessions to reschedule them. Changes are saved immediately and reflected everywhere in the app." },
      { q: "Can I drag sessions to reschedule them?", a: "Yes — grab any session block and drag it to a new day or time slot. A preview ghost shows where it will land, snapped to the nearest 15 minutes. Drop to save. The Sessions tab and credit balances update automatically." },
    ],
  },
  {
    title: "Google Calendar",
    items: [
      { q: "How do I connect Google Calendar?", a: "Go to Settings and click 'Connect Google Calendar'. You'll be taken to Google to sign in and grant calendar access. After approving, you'll be brought back to the app automatically. Navigate away from Settings and back to see the calendar picker appear — then choose which calendar to sync to and click Save." },
      { q: "Is the sync two-way?", a: "No — sync is one-way only: sessions created, edited, or deleted in Bridging21 Studio are pushed to Google Calendar automatically. Changes made directly in Google Calendar (edits, deletions, new events) are not reflected back in the app. Always make session changes here." },
      { q: "Which calendar does it sync to?", a: "After connecting, the Settings page shows a 'Sync sessions to' dropdown listing all your Google calendars by name. Pick the one you want and click Save. You can switch calendars at any time — future syncs will go to the newly chosen one." },
      { q: "Will my existing sessions sync to Google?", a: "Not automatically — only sessions created, edited, or deleted after connecting will sync. To push all your upcoming sessions at once, go to Settings > Google Calendar and click 'Sync upcoming sessions to Google'." },
      { q: "What happens when I edit or delete a session?", a: "Edits (date, time, title, notes) update the corresponding Google Calendar event automatically. Deleting a session removes the event from Google Calendar." },
      { q: "How do I disconnect?", a: "Go to Settings > Google Calendar and click Disconnect. Sessions already in your Google Calendar are not affected — they stay as-is. New sessions created after disconnecting won't sync." },
    ],
  },
  {
    title: "Revenue & Reports",
    items: [
      { q: "What does the Revenue page show?", a: "A month-by-month breakdown of income recorded through payments - totals and a simple bar chart so you can see trends at a glance." },
      { q: "Can I export my data?", a: "Yes. Settings > Data has CSV exports for Payments, People, and Sessions - great for accounting or spreadsheets. There's also a full JSON backup you can copy and restore from." },
    ],
  },
  {
    title: "People",
    items: [
      { q: "Why can't I delete a contact?", a: "Contacts must be archived before they can be deleted — this is a safety step to prevent accidental removal. Archiving hides the contact from your active lists and forms straight away, while keeping all their session and payment records intact. Use archive when someone stops being a student but you want to keep their history.\n\nIf you do want to permanently remove a contact, archive them first (via the People tab), then use the Delete option in the archived section. Be aware that deleting is permanent: their payment records will be removed, and any sessions that included them will remain in your history but without the contact name attached." },
    ],
  },
  {
    title: "Account & Settings",
    items: [
      { q: "How do I change my currency?", a: "Go to Settings and change the Currency field. All prices and payment totals will display in the new currency immediately." },
      { q: "What is the Cancellation Policy field for?", a: "The text you enter there is shown to your students on their own dashboard when they log in. It's a good place to put your cancellation and rescheduling terms." },
      { q: "My data looks different on mobile than on desktop - why?", a: "Make sure you sign out and sign back in after any major changes. If you're still seeing old data, check your internet connection - the app loads fresh data on each sign-in." },
    ],
  },
  {
    title: "Privacy & Data",
    items: [
      { q: "Where is my data stored?", a: "Your data is stored securely using Cloudflare (application hosting) and Supabase (database), both of which are GDPR-compliant infrastructure providers based in the United States. No data is stored locally on Bridging21 servers." },
      { q: "Can other teachers see my students?", a: "No. Bridging21 Studio is fully multi-tenant — each teacher's data is completely separate. Other teachers cannot see your students, sessions, packages, or payments, and you cannot see theirs." },
      { q: "Can I delete my account and data?", a: "Yes. Contact us at hello@bridging21.com and we will delete your account and associated data. Session and payment records may be retained briefly for legal compliance before being removed." },
      { q: "Do you share my data with anyone?", a: "We do not sell your data. We share it only with the infrastructure providers needed to run the platform: Cloudflare, Supabase, and Resend (for emails). All three maintain GDPR-compliant data processing agreements." },
      { q: "Where can I read the full Privacy Policy?", a: "You can view the full Privacy Policy below.", action: "privacy" },
    ],
  },
];

const CLIENT_FAQ_SECTIONS = [
  {
    title: "Your session balance",
    items: [
      { q: "What does my hours balance mean?", a: "Your balance shows how many prepaid hours you have left. Each session deducts from it — so if you bought a 10-hour package and have had 3 hours of sessions, your balance is 7 hours." },
      { q: "What does 'owed' mean?", a: "If your balance goes negative it means you've had sessions that haven't been paid for yet. Your teacher will be in touch to arrange payment." },
      { q: "Why has my balance changed?", a: "Your balance changes when your teacher logs a new session or when a new payment is recorded. If something looks wrong, contact your teacher directly." },
      { q: "What are the 'purchased' and 'used' figures?", a: "'Purchased' is the total hours across all your payments. 'Used' is the total hours of completed sessions. Your remaining balance is purchased minus used." },
    ],
  },
  {
    title: "Sessions",
    items: [
      { q: "Where can I see my upcoming sessions?", a: "Your upcoming sessions are listed on your dashboard under 'Upcoming sessions'. They're sorted by date, nearest first." },
      { q: "Where can I see past sessions?", a: "Your session history is on the dashboard below the upcoming sessions. Click 'Show all' to see the full list." },
      { q: "Can I book my own sessions?", a: "Session scheduling is managed by your teacher. If you'd like to arrange a session, contact your teacher directly." },
    ],
  },
  {
    title: "Availability",
    items: [
      { q: "What is the Availability page for?", a: "It lets you tell your teacher when you're generally free for sessions. They can use this when planning the schedule." },
      { q: "How do I update my availability?", a: "Go to the Availability tab, click the time slots that work for you, and save. Your teacher will be able to see your updated preferences." },
      { q: "Does setting my availability automatically book sessions?", a: "No — it just gives your teacher visibility into when you're free. Your teacher will confirm all session times with you directly." },
    ],
  },
  {
    title: "Payments",
    items: [
      { q: "Where can I see what I've paid?", a: "Your payment history is at the bottom of your dashboard under 'Payment history'. It shows each payment, the package it was for, and the date." },
      { q: "I've made a payment but it's not showing — what do I do?", a: "Payments are recorded by your teacher. If you've paid but don't see it reflected, check with your teacher to confirm they've logged it." },
    ],
  },
  {
    title: "Account & settings",
    items: [
      { q: "How do I change my password?", a: "Go to Settings and use the 'Change password' section. You'll need to enter your current password to confirm." },
      { q: "How do I update my profile photo?", a: "Go to Settings and click on your profile photo to upload a new one. You can also choose an avatar colour." },
      { q: "How do I connect to a second teacher?", a: "On your dashboard, click 'Connect another teacher' and enter the invite code they've given you." },
      { q: "I can't sign in — what do I do?", a: "Use the 'Forgot password?' link on the sign-in screen to reset your password by email. If that doesn't work, ask your teacher to help." },
    ],
  },
  {
    title: "Privacy & data",
    items: [
      { q: "Who can see my information?", a: "Only your teacher and the Bridging21 Studio platform can see your data. Other teachers or students cannot see your information." },
      { q: "Can I ask for my data to be deleted?", a: "Yes. Contact us at hello@bridging21.com and we will remove your account and associated data." },
      { q: "Where is my data stored?", a: "Your data is stored securely using Cloudflare (hosting) and Supabase (database). No data is stored locally on Bridging21 servers." },
      { q: "Where can I read the full Privacy Policy?", a: "You can view the full Privacy Policy below.", action: "privacy" },
    ],
  },
];

function HelpModal({ open, onClose, onPrivacy }) {
  const [openSection, setOpenSection] = React.useState(null);
  const [search, setSearch] = React.useState("");
  const sq = search.toLowerCase().trim();

  const filtered = sq
    ? FAQ_SECTIONS.map(s => ({ ...s, items: s.items.filter(i => i.q.toLowerCase().includes(sq) || i.a.toLowerCase().includes(sq)) })).filter(s => s.items.length > 0)
    : FAQ_SECTIONS;

  return (
    <Modal open={open} onClose={onClose} title="Help & FAQ">
      <input
        value={search} onChange={e => setSearch(e.target.value)}
        placeholder="Search questions…"
        style={{ ...{ fontFamily: "system-ui", fontSize: "14px", padding: "9px 12px", border: `1.5px solid ${T.border}`, borderRadius: T.radius, background: T.surface, color: T.text, width: "100%", boxSizing: "border-box", outline: "none", marginBottom: "16px" } }}
        autoFocus
      />
      {filtered.map((section, si) => (
        <div key={si} style={{ marginBottom: "4px" }}>
          <button onClick={() => setOpenSection(openSection === si ? null : si)}
            style={{ width: "100%", textAlign: "left", background: T.surfaceAlt, border: `1px solid ${T.border}`,
              borderRadius: T.radius, padding: "10px 14px", cursor: "pointer", fontFamily: T.font,
              fontSize: "13px", fontWeight: 700, color: T.text, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            {section.title}
            <span style={{ color: T.textMuted, fontWeight: 400 }}>{openSection === si ? "▲" : "▼"}</span>
          </button>
          {(openSection === si || sq) && (
            <div style={{ border: `1px solid ${T.border}`, borderTop: "none", borderRadius: `0 0 ${T.radius} ${T.radius}`, overflow: "hidden" }}>
              {section.items.map((item, ii) => (
                <div key={ii} style={{ padding: "12px 14px", borderBottom: ii < section.items.length - 1 ? `1px solid ${T.border}` : "none" }}>
                  <div style={{ fontSize: "13px", fontWeight: 600, color: T.text, marginBottom: "4px" }}>{item.q}</div>
                  <div style={{ fontSize: "13px", color: T.textMuted, lineHeight: 1.55, whiteSpace: "pre-wrap" }}>{item.a}</div>
                  {item.action === "privacy" && onPrivacy && (
                    <button type="button" onClick={() => { onClose(); onPrivacy(); }} style={{ marginTop: "6px", background: "none", border: `1px solid ${T.accent}`, borderRadius: T.radius, color: T.accent, cursor: "pointer", fontFamily: T.font, fontSize: "12px", fontWeight: 600, padding: "4px 10px" }}>
                      View Privacy Policy
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
      {filtered.length === 0 && <p style={{ fontSize: "13px", color: T.textMuted, textAlign: "center", padding: "24px 0" }}>No results for "{search}"</p>}
    </Modal>
  );
}

// ═══════════════════════════════════════════════
// PRIVACY POLICY MODAL
// ═══════════════════════════════════════════════
function PrivacyModal({ open, onClose }) {
  const Section = ({ title, children }) => (
    <div style={{ marginBottom: "20px" }}>
      <div style={{ fontSize: "13px", fontWeight: 700, color: T.text, marginBottom: "6px", borderBottom: `1px solid ${T.border}`, paddingBottom: "4px" }}>{title}</div>
      <div style={{ fontSize: "13px", color: T.textMuted, lineHeight: 1.65 }}>{children}</div>
    </div>
  );
  return (
    <Modal open={open} onClose={onClose} title="Privacy Policy">
      <div style={{ fontSize: "11px", color: T.textMuted, marginBottom: "16px" }}>Bridging21 Studio · Last updated: April 2026</div>

      <Section title="1. Who We Are">
        Bridging21 Studio is a session management platform operated by Bridging21. For questions about your data, contact us at{" "}
        <a href="mailto:hello@bridging21.com" style={{ color: T.accent }}>hello@bridging21.com</a>.
      </Section>

      <Section title="2. Who This Policy Applies To">
        This policy applies to all users of Bridging21 Studio: teachers and studio owners, students, and visitors to the login and registration pages.
      </Section>

      <Section title="3. What Data We Collect">
        <strong>You provide directly:</strong> name, email, password (hashed — never stored in plain text), session and schedule information, payment and credit records, availability preferences, and profile details.<br /><br />
        <strong>Collected automatically:</strong> a session token to keep you signed in, and key action logs (sign-ins, account creation) for security purposes. We do not track browsing behaviour or use advertising trackers.
      </Section>

      <Section title="4. How We Use Your Data">
        We use your data solely to operate Bridging21 Studio: providing session management services, sending transactional emails (account approval, password reset), keeping your account secure, and complying with legal obligations. We do not use your data for advertising or profiling.
      </Section>

      <Section title="5. Who We Share Your Data With">
        We do not sell your data. We share it only with infrastructure providers who act as data processors on our behalf:{" "}
        <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noreferrer" style={{ color: T.accent }}>Cloudflare</a> (hosting),{" "}
        <a href="https://supabase.com/privacy" target="_blank" rel="noreferrer" style={{ color: T.accent }}>Supabase</a> (database), and{" "}
        <a href="https://resend.com/legal/privacy-policy" target="_blank" rel="noreferrer" style={{ color: T.accent }}>Resend</a> (email).<br /><br />
        Student data is visible only to the teacher they are registered with. Teachers cannot see data belonging to other teachers' students.
      </Section>

      <Section title="6. International Data Transfers">
        Our infrastructure is based in the United States. By using Bridging21 Studio, you acknowledge that your data may be transferred to and processed there. We rely on the data protection commitments of our providers in line with GDPR and the UAE Personal Data Protection Law (Federal Decree-Law No. 45 of 2021).
      </Section>

      <Section title="7. How Long We Keep Your Data">
        We retain your data for as long as your account is active. On account deletion, personal data is removed; session and payment records may be kept briefly for legal compliance before deletion. Rejected teacher accounts are deleted immediately.
      </Section>

      <Section title="8. Cookies and Sessions">
        Bridging21 Studio uses a single session token stored in your browser to keep you signed in. We do not use advertising cookies, analytics cookies, or third-party tracking.
      </Section>

      <Section title="9. Your Rights">
        Depending on your location, you may have the right to access, correct, delete, restrict, or port your data, or to object to certain uses. Contact us at{" "}
        <a href="mailto:hello@bridging21.com" style={{ color: T.accent }}>hello@bridging21.com</a> and we will respond within 30 days. EU/UK users may also lodge a complaint with their local data protection authority.
      </Section>

      <Section title="10. Children's Data">
        Bridging21 Studio may be used to manage sessions for minors. We do not interact directly with minors — all student accounts are created or invited by a registered teacher. By accepting this policy, teachers take responsibility for obtaining appropriate parental or guardian consent before adding a minor to the platform, and for handling that data in accordance with applicable law.
      </Section>

      <Section title="11. Changes to This Policy">
        We may update this policy from time to time. The "Last updated" date at the top will reflect any changes. Continued use of the platform after changes constitutes acceptance.
      </Section>

      <Section title="12. Contact">
        <a href="mailto:hello@bridging21.com" style={{ color: T.accent }}>hello@bridging21.com</a> · bridging21.com
      </Section>
    </Modal>
  );
}

// ═══════════════════════════════════════════════
// ADMIN DASHBOARD
// ═══════════════════════════════════════════════
function AdminDashboard({ data, save, user, onLogout, onUserUpdate }) {
  const [tab, setTab] = useState("overview");
  const [plannerPrefill, setPlannerPrefill] = useState(null);
  const mobile = useIsMobile(640);
  const narrow = useIsMobile(960);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [showPrivacy, setShowPrivacy] = useState(false);
  const [googleConnected, setGoogleConnected] = useState(false);
  React.useEffect(() => {
    api.get("/auth/google/status").then(s => setGoogleConnected(!!s.connected)).catch(() => {});
  }, []);
  const tabs = [
    { id: "overview", label: "Dashboard", icon: Icons.home },
    { id: "students", label: "People", icon: Icons.users },
    { id: "lessons", label: "Sessions", icon: Icons.calendar },
    { id: "packages", label: "Packages", icon: Icons.package },
    { id: "payments", label: "Payments", icon: Icons.dollar },
    { id: "invoices", label: "Invoices", icon: Icons.receipt },
    { id: "planner", label: "Calendar", icon: Icons.planner },
    { id: "revenue", label: "Revenue", icon: Icons.revenue },
    { id: "notes", label: "Notes", icon: Icons.notes },
    { id: "settings", label: "Settings", icon: Icons.settings },
    ...(user.role === "admin" ? [{ id: "platform", label: "Platform", icon: Icons.platform }] : []),
  ];

  const selectTab = (id) => { if (id !== "lessons") setPlannerPrefill(null); setTab(id); setMenuOpen(false); };

  return (
    <div style={{ fontFamily: T.font, minHeight: "100vh", background: T.bg, color: T.text }}>
      <GlobalStyles />

      {/* ── Unified hero header ── */}
      <div style={{ position: "sticky", top: 0, zIndex: 101 }}>
        {/* Image + gradient */}
        <div style={{ position: "relative", overflow: "hidden", background: `url(/faces.webp) center 25% / cover no-repeat` }}>
          <div style={{ position: "absolute", inset: 0, background: "linear-gradient(to right, rgba(254,157,46,0.82) 1%, rgba(5,74,88,0.88) 94%)" }} />

          {/* Top row: branding + sign out */}
          <div style={{ position: "relative", zIndex: 1, display: "flex", alignItems: "center", justifyContent: "space-between", padding: mobile ? "10px 14px 6px" : "12px 24px 6px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              {mobile && (
                <button onClick={() => setMenuOpen(!menuOpen)} style={{ background: "none", border: "none", color: "#fff", cursor: "pointer", padding: "2px", display: "flex" }}>
                  <Icon d={Icons.menu} size={20} />
                </button>
              )}
              <div style={{ width: "30px", height: "30px", borderRadius: "7px", overflow: "hidden", flexShrink: 0, boxShadow: "0 1px 6px rgba(0,0,0,0.3)" }}>
                <img src="/b21-logo.png" alt="Bridging21 Studio" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
              </div>
              <div>
                <div style={{ fontSize: "15px", fontWeight: 800, color: "#fff", letterSpacing: "-0.3px", lineHeight: 1.1, textShadow: "0 1px 6px rgba(0,0,0,0.25)" }}>
                  Bridging21 Studio{data.settings?.teacher_name ? <span style={{ fontWeight: 800 }}> — {data.settings.teacher_name}</span> : ""}
                </div>
                <div style={{ fontSize: "11px", fontWeight: 500, color: "rgba(255,255,255,0.65)", letterSpacing: "0.2px" }}>Manage sessions, scheduling, and payments</div>
              </div>
            </div>
            <button onClick={onLogout} style={{ background: "rgba(255,255,255,0.15)", border: "1px solid rgba(255,255,255,0.35)", borderRadius: T.radius, color: "#fff", cursor: "pointer", fontFamily: T.font, fontSize: "12px", padding: "5px 10px", display: "flex", alignItems: "center", gap: "5px" }}>
              <Icon d={Icons.logout} size={13} />{!mobile && " Sign out"}
            </button>
          </div>

          {/* Nav tabs — full labels when wide, icons-only when narrow, hamburger when mobile */}
          {!mobile && (
            <div style={{ position: "relative", zIndex: 1, display: "flex", overflowX: "auto", padding: "0 16px", scrollbarWidth: "none" }}>
              {tabs.map(t => (
                <button key={t.id} onClick={() => selectTab(t.id)} title={narrow ? t.label : undefined} style={{
                  background: "none", border: "none", borderBottom: tab === t.id ? "2.5px solid #fff" : "2.5px solid transparent",
                  color: tab === t.id ? "#fff" : "rgba(255,255,255,0.6)",
                  cursor: "pointer", fontFamily: T.font, fontSize: "12px", fontWeight: tab === t.id ? 700 : 500,
                  padding: narrow ? "8px 10px 10px" : "8px 14px 10px", display: "flex", alignItems: "center", gap: "5px",
                  whiteSpace: "nowrap", transition: "color 0.15s",
                }}>
                  <Icon d={t.icon} size={13} /> {!narrow && t.label}
                </button>
              ))}
            </div>
          )}

          {/* Bridge arc */}
          <div style={{ position: "relative", zIndex: 1, marginBottom: "-1px" }}>
            <svg viewBox="0 0 1440 40" preserveAspectRatio="none" style={{ width: "100%", height: "40px", display: "block" }}>
              <path d="M0,40 C480,0 960,0 1440,40 L1440,40 L0,40 Z" fill={T.bg} />
            </svg>
          </div>
        </div>

        {/* Mobile dropdown menu */}
        {mobile && menuOpen && (
          <>
            <div onClick={() => setMenuOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 98 }} />
            <div style={{ position: "absolute", top: "100%", left: 0, right: 0, background: "#054A58", zIndex: 99, padding: "4px 12px 10px", boxShadow: "0 8px 24px rgba(0,0,0,0.25)" }}>
              {tabs.map(t => (
                <button key={t.id} onClick={() => selectTab(t.id)} style={{
                  background: tab === t.id ? "rgba(255,255,255,0.12)" : "transparent",
                  border: "none", borderRadius: "6px", color: tab === t.id ? "#fff" : "rgba(255,255,255,0.55)",
                  cursor: "pointer", fontFamily: T.font, fontSize: "13px", fontWeight: tab === t.id ? 700 : 400,
                  padding: "10px 12px", display: "flex", alignItems: "center", gap: "10px",
                  width: "100%", marginBottom: "2px",
                }}>
                  <Icon d={t.icon} size={15} /> {t.label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <main style={{ maxWidth: "1100px", margin: "0 auto", padding: mobile ? "16px" : "16px 32px 32px" }}>
        {tab === "overview" && <AdminOverview data={data} setTab={selectTab} user={user} onAddLesson={() => { selectTab("lessons"); setPlannerPrefill({}); }} />}
        {tab === "students" && <AdminStudents data={data} save={save} user={user} />}
        {tab === "lessons" && <AdminLessons data={data} save={save} plannerPrefill={plannerPrefill} setPlannerPrefill={setPlannerPrefill} />}
        {tab === "packages" && <AdminPackages data={data} save={save} />}
        {tab === "payments" && <AdminPayments data={data} save={save} />}
        {tab === "invoices" && <AdminInvoices data={data} save={save} />}
        {tab === "planner" && <ErrorBoundary><AdminPlanner data={data} save={save} setTab={selectTab} setPlannerPrefill={setPlannerPrefill} googleConnected={googleConnected} user={user} /></ErrorBoundary>}
        {tab === "revenue" && <AdminRevenue data={data} />}
        {tab === "notes" && <AdminNotes data={data} />}
        {tab === "settings" && <AdminSettings data={data} save={save} user={user} setUser={onUserUpdate} />}
        {tab === "platform" && user.role === "admin" && <AdminPlatform user={user} />}
      </main>

      {/* Floating help button */}
      <button onClick={() => setShowHelp(true)}
        style={{ position: "fixed", bottom: "20px", right: "20px", width: "40px", height: "40px", borderRadius: "50%",
          background: T.surface, border: `1.5px solid ${T.border}`, color: T.textMuted,
          display: "flex", alignItems: "center", justifyContent: "center",
          boxShadow: T.shadow, cursor: "pointer", zIndex: 200, fontSize: "16px", fontWeight: 700, fontFamily: T.font }}>
        ?
      </button>
      <HelpModal open={showHelp} onClose={() => setShowHelp(false)} onPrivacy={() => setShowPrivacy(true)} />
      <PrivacyModal open={showPrivacy} onClose={() => setShowPrivacy(false)} />
    </div>
  );
}

// ─── Admin: Overview ───
function AdminOverview({ data, setTab, user, onAddLesson }) {
  const [showAllBalances, setShowAllBalances] = useState(false);
  const activeStudents = data.students.filter(s => s.active !== false).length;
  const thisMonth = data.lessons.filter(l => l.date?.startsWith(new Date().toISOString().slice(0, 7)));
  const monthRevenue = data.purchases.filter(p => p.date?.startsWith(new Date().toISOString().slice(0, 7))).reduce((s, p) => s + (p.paid || 0), 0);

  // Per-payer credit balance (can go negative = lessons delivered but unpaid)
  const payerBalances = data.students.filter(s => isPayingType(s.type) && s.active !== false).map(st => {
    const bought = data.purchases.filter(p => p.student_id === st.id).reduce((a, p) => a + (p.hours || p.sessions || 0), 0);
    const used = Math.round(data.lessons.filter(l => {
      if (!countsForCredits(l)) return false;
      const hasCredit = l.credit_source && Object.keys(l.credit_source).length > 0;
      if (hasCredit) return Object.values(l.credit_source).includes(st.id);
      if (l.bill_to === st.id && !l.student_ids?.length) return true;
      return l.student_ids?.includes(st.id);
    }).reduce((a, l) => a + (l.duration ? l.duration / 60 : 1), 0) * 100) / 100;
    const balance = Math.round((bought - used + (st.credit_adjustment || 0)) * 100) / 100;
    return { id: st.id, name: st.name, bought, used, balance };
  });

  const totalCredits = payerBalances.reduce((s, b) => s + Math.max(0, b.balance), 0);
  const inDebt = payerBalances.filter(b => b.balance < 0);

  const upcoming = data.lessons.filter(l => l.date && l.date >= today() && l.status !== "cancelled").sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  const past = data.lessons.filter(l => l.date && l.date < today() && l.status !== "cancelled").sort((a, b) => (b.date || "").localeCompare(a.date || ""));

  const fmtDuration = (mins) => {
    if (!mins) return "";
    const h = Math.floor(mins / 60), m = mins % 60;
    return h > 0 ? (m > 0 ? `${h}h ${m}m` : `${h}h`) : `${m}m`;
  };

  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const greetingSub = hour < 12 ? "What would you like to do this morning?" : hour < 17 ? "What would you like to do this afternoon?" : "What would you like to do this evening?";
  const firstName = (user?.name || "").split(" ")[0] || "there";

  const actionCards = [
    { label: "Log a Session", desc: "Record a new session", icon: Icons.calendar, color: T.accentB, bg: T.accentBLight, tab: "lessons" },
    { label: "View People", desc: "Manage your tribe", icon: Icons.users, color: T.accent, bg: T.accentLight, tab: "students" },
    { label: "Calendar", desc: "View & schedule sessions", icon: Icons.planner, color: T.navyMid, bg: "#E6F2F5", tab: "planner" },
    { label: "Payments", desc: "Packages & purchases", icon: Icons.dollar, color: T.success, bg: T.successLight, tab: "payments" },
  ];

  return (
    <div style={{ animation: "fadeIn 0.2s ease" }}>

      {/* Greeting */}
      <div style={{ marginBottom: "24px" }}>
        <div style={{ fontSize: "26px", fontWeight: 800, color: T.text, letterSpacing: "-0.5px" }}>{greeting}, {firstName}!</div>
        <div style={{ fontSize: "14px", color: T.textMuted, marginTop: "4px" }}>
          {greetingSub}
        </div>
      </div>

      {/* Quick action cards */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "14px", marginBottom: "28px" }}>
        {actionCards.map(c => (
          <button key={c.tab} onClick={() => c.tab === "lessons" && onAddLesson ? onAddLesson() : setTab(c.tab)}
            className="landing-card"
            style={{ background: c.color, border: "none", filter: "saturate(0.6) brightness(1.1)",
              borderRadius: T.radiusLg, padding: "16px 18px", textAlign: "left", cursor: "pointer",
              display: "flex", flexDirection: "row", alignItems: "center", gap: "14px", boxShadow: T.shadowMd }}>
            <div style={{ width: "44px", height: "44px", borderRadius: "12px", background: "rgba(255,255,255,0.2)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d={c.icon} />
              </svg>
            </div>
            <div>
              <div style={{ fontSize: "15px", fontWeight: 700, color: "#fff", letterSpacing: "-0.2px" }}>{c.label}</div>
              <div style={{ fontSize: "12px", color: "rgba(255,255,255,0.75)", marginTop: "2px" }}>{c.desc}</div>
            </div>
          </button>
        ))}
      </div>

      <div className="stat-row" style={{ marginBottom: "16px" }}>
        <Stat label="People" value={activeStudents} sub="active contacts" />
        <Stat label="Sessions" value={thisMonth.length} sub="this month" />
        <Stat label="Revenue" value={currency(monthRevenue)} sub="this month" color={T.accent} onClick={() => setTab("revenue")} />
        <Stat label="In Credit" value={fmtHours(totalCredits)} sub="prepaid balance" />
      </div>

      {/* Credit balance summary — always show, flag negatives */}
      {payerBalances.some(b => b.bought > 0 || b.used > 0) && (
        <div style={{ ...styles.card, marginBottom: "16px", padding: "12px 14px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
            <div style={{ fontSize: "14px", fontWeight: 600, color: T.text }}>Credit balances</div>
            {payerBalances.length > 10 && (
              <button onClick={() => setShowAllBalances(v => !v)} style={{ background: "none", border: "none", color: T.accent, fontSize: "12px", cursor: "pointer", fontFamily: T.font, padding: 0 }}>
                {showAllBalances ? "Show less" : `View all ${payerBalances.length}`}
              </button>
            )}
          </div>
          <div style={showAllBalances ? { maxHeight: "360px", overflowY: "auto" } : {}}>
          {(showAllBalances ? payerBalances : payerBalances.slice(0, 10)).map(b => {
            const isNeg = b.balance < 0;
            const owed = Math.abs(b.balance);
            const avgPerSession = b.bought > 0
              ? data.purchases.filter(p => p.student_id === b.id).reduce((s, p) => s + (p.paid || 0), 0) / b.bought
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
          </div>
          {inDebt.length > 0 && (
            <div style={{ fontSize: "11px", color: T.warn, marginTop: "8px", fontWeight: 600 }}>
              ⚠ {inDebt.length} contact{inDebt.length > 1 ? "s have" : " has"} attended more sessions than purchased
            </div>
          )}
        </div>
      )}

      {/* Upcoming sessions */}
      <div style={{ ...styles.card, marginBottom: "12px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" }}>
          <h3 style={{ margin: 0, fontSize: "14px", fontWeight: 600 }}>Upcoming sessions</h3>
          <button onClick={() => setTab("lessons")} style={styles.btnGhost}>View all →</button>
        </div>
        {upcoming.length === 0
          ? <div style={{ color: T.textMuted, fontSize: "13px", padding: "4px 0" }}>No upcoming sessions</div>
          : upcoming.slice(0, 5).map(l => {
            const names = (l.student_ids || []).map(id => data.students.find(s => s.id === id)?.name || "?").join(", ");
            return (
              <div key={l.id} style={{ padding: "7px 0", borderBottom: `1px solid ${T.border}` }}>
                <Row left={<span style={{ fontWeight: 600 }}>{l.title || l.type}</span>} right={<span style={{ fontSize: "12px", color: T.textMuted }}>{fmt(l.date)} · {fmtTime(l.time) || "TBD"}</span>} />
                <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "1px" }}>{names}{l.duration ? ` · ${fmtDuration(l.duration)}` : ""}</div>
              </div>
            );
          })
        }
        {upcoming.length > 5 && <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "8px" }}>+{upcoming.length - 5} more upcoming</div>}
      </div>

      {/* Recent past sessions */}
      <div style={styles.card}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" }}>
          <h3 style={{ margin: 0, fontSize: "14px", fontWeight: 600 }}>Recent sessions</h3>
          <button onClick={() => setTab("lessons")} style={styles.btnGhost}>View all →</button>
        </div>
        {past.length === 0
          ? <div style={{ color: T.textMuted, fontSize: "13px", padding: "4px 0" }}>No past sessions yet</div>
          : past.slice(0, 5).map(l => {
            const names = (l.student_ids || []).map(id => data.students.find(s => s.id === id)?.name || "?").join(", ");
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
      if (!acc[p.student_id]) acc[p.student_id] = { name: students.find(s => s.id === p.student_id)?.name || "Unknown", total: 0 };
      acc[p.student_id].total += p.paid || 0;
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

// ─── Admin: Revenue History ───
function AdminRevenue({ data }) {
  const purchases = data.purchases || [];
  const students = data.students || [];
  const [expandedMonth, setExpandedMonth] = useState(null);

  // Build full month-by-month history from earliest purchase
  const allMonths = (() => {
    if (!purchases.length) return [];
    const dates = purchases.map(p => p.date || "").filter(Boolean).sort();
    if (!dates.length) return [];
    const first = dates[0].slice(0, 7);
    // Use local date for "now" to avoid UTC offset flipping the month
    const d = new Date();
    const now = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const months = [];
    let cur = first;
    // Advance months using pure string arithmetic — no timezone issues
    const nextMonth = (ym) => {
      const [y, m] = ym.split("-").map(Number);
      const ny = m === 12 ? y + 1 : y;
      const nm = m === 12 ? 1 : m + 1;
      return `${ny}-${String(nm).padStart(2, "0")}`;
    };
    while (cur <= now) {
      const [y, m] = cur.split("-").map(Number);
      const label = new Date(y, m - 1, 1).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
      const ps = purchases.filter(p => (p.date || "").startsWith(cur));
      const total = ps.reduce((s, p) => s + (p.paid || 0), 0);
      months.push({ key: cur, label, total, purchases: ps });
      cur = nextMonth(cur);
    }
    return months.reverse();
  })();

  const allTimeTotal = purchases.reduce((s, p) => s + (p.paid || 0), 0);
  const thisYearKey = new Date().toISOString().slice(0, 4);
  const thisYearTotal = purchases.filter(p => (p.date || "").startsWith(thisYearKey)).reduce((s, p) => s + (p.paid || 0), 0);
  const thisMonthKey = new Date().toISOString().slice(0, 7);
  const thisMonthTotal = purchases.filter(p => (p.date || "").startsWith(thisMonthKey)).reduce((s, p) => s + (p.paid || 0), 0);
  const activeMonths = allMonths.filter(m => m.total > 0).length;
  const avgPerMonth = activeMonths > 0 ? Math.round(allTimeTotal / activeMonths) : 0;

  const maxBar = Math.max(...allMonths.map(m => m.total), 1);

  return (
    <div style={{ animation: "fadeIn 0.2s ease" }}>
      <h2 style={{ fontSize: "26px", fontWeight: 800, margin: "0 0 20px", color: T.text, letterSpacing: "-0.5px" }}>Revenue History</h2>

      {/* Summary stats */}
      <div className="stat-row" style={{ marginBottom: "24px" }}>
        <Stat label="All Time" value={currency(allTimeTotal)} color={T.success} />
        <Stat label={`${thisYearKey}`} value={currency(thisYearTotal)} color={T.accent} />
        <Stat label="This Month" value={currency(thisMonthTotal)} color={T.accentB} />
        <Stat label="Monthly Avg" value={currency(avgPerMonth)} sub="active months only" />
      </div>

      {/* Per-contact all-time breakdown */}
      {(() => {
        const byContact = Object.values(purchases.reduce((acc, p) => {
          const name = students.find(s => s.id === p.student_id)?.name || "Unknown";
          if (!acc[p.student_id]) acc[p.student_id] = { name, total: 0, count: 0 };
          acc[p.student_id].total += p.paid || 0;
          acc[p.student_id].count += 1;
          return acc;
        }, {})).sort((a, b) => b.total - a.total);
        if (!byContact.length) return null;
        return (
          <div style={{ ...styles.card, marginBottom: "24px", padding: "16px 20px" }}>
            <div style={{ fontSize: "11px", fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>All-time by contact</div>
            {byContact.map((c, i) => {
              const pct = allTimeTotal > 0 ? (c.total / allTimeTotal) * 100 : 0;
              return (
                <div key={i} style={{ marginBottom: "10px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: "13px", marginBottom: "4px" }}>
                    <span style={{ fontWeight: 600, color: T.text }}>{c.name}</span>
                    <span style={{ color: T.accent, fontWeight: 700 }}>{currency(c.total)} <span style={{ fontWeight: 400, color: T.textMuted }}>· {c.count} purchase{c.count !== 1 ? "s" : ""}</span></span>
                  </div>
                  <div style={{ height: "5px", background: T.surfaceAlt, borderRadius: "99px", overflow: "hidden" }}>
                    <div style={{ height: "100%", width: `${pct}%`, background: T.accent, borderRadius: "99px" }} />
                  </div>
                </div>
              );
            })}
          </div>
        );
      })()}

      {/* Month-by-month list */}
      {allMonths.length === 0
        ? <div style={{ color: T.textMuted, fontSize: "14px" }}>No purchases recorded yet.</div>
        : allMonths.map(m => {
          const isOpen = expandedMonth === m.key;
          const byContact = Object.values(m.purchases.reduce((acc, p) => {
            const name = students.find(s => s.id === p.student_id)?.name || "Unknown";
            if (!acc[p.student_id]) acc[p.student_id] = { name, total: 0, items: [] };
            acc[p.student_id].total += p.paid || 0;
            acc[p.student_id].items.push(p);
            return acc;
          }, {})).sort((a, b) => b.total - a.total);
          const barPct = m.total > 0 ? Math.max(4, Math.round((m.total / maxBar) * 100)) : 0;

          return (
            <div key={m.key} style={{ ...styles.card, marginBottom: "10px", padding: "0", overflow: "hidden" }}>
              <button onClick={() => setExpandedMonth(isOpen ? null : m.key)}
                style={{ ...baseBtn, width: "100%", padding: "14px 18px", borderRadius: 0, display: "flex", alignItems: "center", gap: "14px", background: "transparent", transform: "none", boxShadow: "none" }}>
                <div style={{ flex: "0 0 80px", fontSize: "13px", fontWeight: 600, color: m.key === thisMonthKey ? T.accent : T.text, textAlign: "left" }}>{m.label}</div>
                <div style={{ flex: 1, height: "8px", background: T.surfaceAlt, borderRadius: "99px", overflow: "hidden" }}>
                  <div style={{ height: "100%", width: `${barPct}%`, background: m.key === thisMonthKey ? T.accent : T.accentLight, borderRadius: "99px" }} />
                </div>
                <div style={{ flex: "0 0 80px", textAlign: "right", fontWeight: 700, fontSize: "14px", color: m.total > 0 ? T.text : T.textLight, fontFamily: T.fontMono }}>
                  {m.total > 0 ? currency(m.total) : "—"}
                </div>
                <div style={{ color: T.textMuted, fontSize: "12px", transform: isOpen ? "rotate(90deg)" : "none", transition: "transform 0.2s" }}>›</div>
              </button>

              {isOpen && (
                <div style={{ borderTop: `1px solid ${T.border}`, padding: "12px 18px 16px", background: T.bg }}>
                  {byContact.length === 0
                    ? <div style={{ fontSize: "13px", color: T.textMuted }}>No purchases this month.</div>
                    : byContact.map((c, i) => (
                      <div key={i} style={{ marginBottom: "12px" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "13px", fontWeight: 600, marginBottom: "4px" }}>
                          <span>{c.name}</span>
                          <span style={{ color: T.accent }}>{currency(c.total)}</span>
                        </div>
                        {c.items.map((p, j) => (
                          <div key={j} style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", color: T.textMuted, paddingLeft: "10px", marginBottom: "2px" }}>
                            <span>{p.package_id ? data.packages?.find(pk => pk.id === p.package_id)?.name || "Package" : "Purchase"} · {fmt(p.date)}</span>
                            <span style={{ fontWeight: 500, color: T.text }}>{currency(p.paid)}</span>
                          </div>
                        ))}
                      </div>
                    ))
                  }
                </div>
              )}
            </div>
          );
        })
      }
    </div>
  );
}

// ─── Contact type helpers ───
const CONTACT_TYPES = [
  { value: "solo", label: "Individual", desc: "Pays for and attends their own sessions" },
  { value: "payer", label: "Account holder", desc: "Pays for others' sessions but doesn't attend themselves (e.g. a parent)" },
  { value: "payer-student", label: "Account holder + Student", desc: "Pays and also attends sessions from the same credit balance" },
  { value: "secondary", label: "Linked student", desc: "Attends sessions; credits drawn from a linked account holder" },
  { value: "company", label: "Company / School", desc: "Organisation billed for sessions — no portal login" },
  { value: "group", label: "Company / School Group", desc: "A named group within a company or school — sessions billed to the parent organisation" },
];
const isPayingType = (t) => !t || t === "solo" || t === "payer" || t === "payer-student" || t === "primary" || t === "company";
const canAttend = (t) => !t || t === "solo" || t === "payer-student" || t === "secondary" || t === "primary" || t === "group";
const deriveBillTo = (creditSource, currentBillTo) => {
  const uniquePayers = [...new Set(Object.values(creditSource).filter(Boolean))];
  return uniquePayers.length === 1 ? uniquePayers[0] : currentBillTo;
};
const getPossiblePayers = (student, students) => {
  if (!student) return [];
  if (!student.type || student.type === "solo" || student.type === "payer-student") return [student];
  if (student.type === "secondary" || student.type === "group") {
    return (student.payer_ids || []).map(pid => students.find(s => s.id === pid)).filter(Boolean);
  }
  return [];
};
const typeLabel = (t) => CONTACT_TYPES.find(c => c.value === t)?.label || "Individual";
const typeBadgeColor = (t) => ({
  solo: [T.accent, T.accentLight],
  payer: ["#6B7280", "#F3F4F6"],
  "payer-student": ["#7C5CBF", "#F0EBFF"],
  secondary: ["#B07830", "#FFF5E6"],
  company: ["#0E7490", "#ECFEFF"],
  group: ["#4338CA", "#EEF2FF"],
}[t] || [T.accent, T.accentLight]);

// ─── Admin: Students ───
function AdminStudents({ data, save, user }) {
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState(null);
  const [search, setSearch] = useState("");
  const [filterType, setFilterType] = useState("all");
  const [showArchivedStudents, setShowArchivedStudents] = useState(false);
  const [confirmDeleteStudent, setConfirmDeleteStudent] = useState(null);
  const [showAllPastFor, setShowAllPastFor] = useState(null);
  const [showTypeInfo, setShowTypeInfo] = useState(false);
  const [photoPopup, setPhotoPopup] = useState(null);
  const emptyForm = { name: "", email: "", phone: "", address: "", notes: "", password: "", type: "solo", payer_ids: [], avatar_color: "cobalt", photo: null, company_name: "", client_tax_number: "", billing_address: "", vat_applicable: false };
  const [showBilling, setShowBilling] = useState(false);
  const [navStudent, setNavStudent] = useState(null); // student whose navigate dialog is open
  const [form, setForm] = useState(emptyForm);
  const [adjustingStudent, setAdjustingStudent] = useState(null);
  const [adjustForm, setAdjustForm] = useState({ hours: "", note: "" });
  const [adjustSaving, setAdjustSaving] = useState(false);
  const [previewStudent, setPreviewStudent] = useState(null);

  const payers = data.students.filter(s => isPayingType(s.type) && s.active !== false);
  const companies = data.students.filter(s => s.type === "company" && s.active !== false);

  const filtered = data.students.filter(s => {
    if (s.active === false) return false;
    const matchSearch = s.name?.toLowerCase().includes(search.toLowerCase()) || s.email?.toLowerCase().includes(search.toLowerCase());
    const matchType = filterType === "all" || s.type === filterType || (!s.type && filterType === "solo");
    return matchSearch && matchType;
  });

  const archivedStudents = data.students.filter(s => s.active === false &&
    (!search || s.name?.toLowerCase().includes(search.toLowerCase()) || s.email?.toLowerCase().includes(search.toLowerCase()))
  );

  // Hours purchased by a payer
  const getPayerHoursBought = (payerId) =>
    data.purchases.filter(p => p.student_id === payerId).reduce((a, p) => a + (p.hours || p.sessions || 0), 0);

  // Hours used from a payer's pool (sum of lesson durations billed to them)
  const getPayerHoursUsed = (payerId) =>
    data.lessons.filter(l => {
      if (!countsForCredits(l)) return false;
      const hasCredit = l.credit_source && Object.keys(l.credit_source).length > 0;
      if (hasCredit) return Object.values(l.credit_source).includes(payerId);
      if (l.bill_to === payerId && !l.student_ids?.length) return true;
      return l.student_ids?.includes(payerId);
    }).reduce((a, l) => a + (l.duration ? l.duration / 60 : 1), 0);

  const getPayerCredits = (payerId) => {
    const bought = getPayerHoursBought(payerId);
    const used = getPayerHoursUsed(payerId);
    const adj = data.students.find(s => s.id === payerId)?.credit_adjustment || 0;
    return Math.round((bought - used + adj) * 100) / 100;
  };

  // Hours for a solo student
  const getSoloCredits = (sid) => {
    const bought = data.purchases.filter(p => p.student_id === sid).reduce((a, p) => a + (p.hours || p.sessions || 0), 0);
    const used = data.lessons.filter(l => l.student_ids?.includes(sid) && countsForCredits(l) && (!l.credit_source || l.credit_source[sid] === sid))
      .reduce((a, l) => a + (l.duration ? l.duration / 60 : 1), 0);
    const adj = data.students.find(s => s.id === sid)?.credit_adjustment || 0;
    return Math.round((bought - used + adj) * 100) / 100;
  };

  const getDisplayCredits = (s) => {
    if (!s.type || s.type === "solo") return getSoloCredits(s.id);
    if (s.type === "payer" || s.type === "payer-student" || s.type === "company") return getPayerCredits(s.id);
    return null; // secondaries show payer info instead
  };

  const openAdjust = (e, s) => {
    e.stopPropagation();
    setAdjustingStudent(s);
    setAdjustForm({ hours: s.credit_adjustment != null ? String(s.credit_adjustment) : "", note: s.credit_adjustment_note || "" });
  };

  const saveAdjust = async () => {
    if (!adjustingStudent) return;
    const hrs = parseFloat(adjustForm.hours);
    if (isNaN(hrs)) { alert("Please enter a valid number (use 0 to clear the adjustment)."); return; }
    setAdjustSaving(true);
    try {
      await api.patch(`/students/${adjustingStudent.id}`, {
        credit_adjustment: hrs,
        credit_adjustment_note: adjustForm.note || null,
      });
      await save({ ...data });
      setAdjustingStudent(null);
    } catch(e) { alert("Error saving adjustment: " + e.message); }
    finally { setAdjustSaving(false); }
  };

  const saveStudent = async () => {
    const isSecondary = form.type === "secondary";
    const isCompany = form.type === "company";
    const isGroup = form.type === "group";
    const hasEmail = (isCompany || isGroup) ? false : !!form.email;
    try {
      if (editing) {
        await api.patch(`/students/${editing.id}`, {
          name: form.name, email: form.email, phone: form.phone, address: form.address, notes: form.notes,
          type: form.type, payer_ids: form.payer_ids, avatar_color: form.avatar_color,
          photo: form.photo ?? undefined,
          company_name: form.company_name || null, client_tax_number: form.client_tax_number || null,
          billing_address: form.billing_address || null, vat_applicable: form.vat_applicable || false,
          ...(form.password ? { password: form.password } : {}),
          is_secondary: isSecondary, has_email: hasEmail,
        });
      } else {
        await api.post("/students", {
          name: form.name, email: form.email, phone: form.phone, address: form.address, notes: form.notes,
          type: form.type, payer_ids: form.payer_ids, avatar_color: form.avatar_color || "cobalt",
          photo: form.photo || null, password: form.password,
          company_name: form.company_name || null, client_tax_number: form.client_tax_number || null,
          billing_address: form.billing_address || null, vat_applicable: form.vat_applicable || false,
          is_secondary: isSecondary, has_email: hasEmail,
        });
      }
      await save({...data}).catch(() => reload());
    } catch(e) {
      if (e.message === "Invalid response from server") {
        await reload().catch(() => {});
      } else {
        alert("Error saving student: " + e.message);
      }
    }
    setShowAdd(false); setEditing(null); setForm(emptyForm); setTypeChangeNote("");
  };

  const openEdit = (s) => {
    setEditing(s);
    setForm({ name: s.name, email: s.email || "", phone: s.phone || "", address: s.address || "", notes: s.notes || "", password: "", type: s.type || "solo", payer_ids: s.payer_ids || [], avatar_color: s.avatar_color || "cobalt", photo: s.photo || null, company_name: s.company_name || "", client_tax_number: s.client_tax_number || "", billing_address: s.billing_address || "", vat_applicable: s.vat_applicable || false });
    setShowBilling(!!(s.company_name || s.client_tax_number || s.billing_address || s.vat_applicable));
    setShowAdd(true);
  };

  const togglePayerId = (id) => setForm(f => ({ ...f, payer_ids: f.payer_ids.includes(id) ? f.payer_ids.filter(x => x !== id) : [...f.payer_ids, id] }));

  const [typeChangeNote, setTypeChangeNote] = useState("");
  const [resetPwStudent, setResetPwStudent] = useState(null); // student to reset password for
  const [resetPwValue, setResetPwValue] = useState("");
  const [resetPwBusy, setResetPwBusy] = useState(false);
  const [resetPwDone, setResetPwDone] = useState("");

  const doResetPassword = async () => {
    if (!resetPwValue || resetPwValue.length < 4) { alert("Password must be at least 4 characters."); return; }
    setResetPwBusy(true);
    try {
      await api.patch(`/students/${resetPwStudent.id}`, {
        name: resetPwStudent.name,
        is_secondary: false,
        has_email: true,
        password: resetPwValue,
      });
      setResetPwDone(`✓ Password updated for ${resetPwStudent.name}`);
      setTimeout(() => { setResetPwStudent(null); setResetPwValue(""); setResetPwDone(""); }, 2000);
    } catch(e) { alert("Failed: " + e.message); }
    setResetPwBusy(false);
  };

  const getTypeChangeNote = (oldType, newType, name) => {
    if (!oldType || oldType === newType) return "";
    const oldAttends = canAttend(oldType);
    const newAttends = canAttend(newType);
    const oldPays = isPayingType(oldType);
    const newPays = isPayingType(newType);
    const lines = [];
    if (!oldAttends && newAttends) lines.push(`${name} will now appear as an attendee in new sessions.`);
    if (oldAttends && !newAttends) lines.push(`${name} will no longer appear as an attendee in new sessions.`);
    if (!oldPays && newPays) lines.push(`${name} can now purchase packages and hold credits.`);
    if (oldPays && !newPays) lines.push(`${name} will no longer appear in the payments payer list.`);
    if (newType === "secondary") lines.push(`Link ${name} to a primary account below.`);
    lines.push("Past records are unchanged.");
    return lines.join(" ");
  };

  const handleTypeChange = (newType) => {
    const note = editing ? getTypeChangeNote(editing.type || "solo", newType, form.name || editing.name) : "";
    setTypeChangeNote(note);
    setForm(f => ({ ...f, type: newType, payer_ids: (newType !== "secondary" && newType !== "group") ? [] : f.payer_ids }));
  };

  const typeFilterBtns = [{ value: "all", label: "All" }, ...CONTACT_TYPES.map(c => ({ value: c.value, label: c.value === "company" ? "Company" : c.value === "group" ? "C/S Group" : c.label.split(" ")[0] + (c.value === "payer-student" ? "+" : "") }))];

  const [expanded, setExpanded] = useState(null);
  const [scrollToId, setScrollToId] = useState(null);
  React.useEffect(() => {
    if (!scrollToId) return;
    const el = document.getElementById(`contact-${scrollToId}`);
    if (el) { el.scrollIntoView({ behavior: "smooth", block: "start" }); setScrollToId(null); }
  }, [scrollToId, expanded]);

  // All attendee IDs whose credits come from a given payer
  const getGroupMemberIds = (payerId) =>
    data.students.filter(s => (s.type === "secondary" || s.type === "group") && (s.payer_ids || []).includes(payerId)).map(s => s.id);

  // Lessons relevant to a contact (as attendee or credit source)
  const getContactLessons = (s) => {
    if (s.type === "secondary" || s.type === "group") {
      return data.lessons.filter(l => l.student_ids?.includes(s.id) && l.status !== "cancelled");
    }
    if (isPayingType(s.type)) {
      const memberIds = [s.id, ...getGroupMemberIds(s.id)];
      return data.lessons.filter(l =>
        l.status !== "cancelled" &&
        (
          (l.student_ids?.some(sid => memberIds.includes(sid)) && (
            (l.credit_source && Object.keys(l.credit_source).length > 0 && Object.values(l.credit_source).includes(s.id)) ||
            ((!l.credit_source || !Object.keys(l.credit_source).length) && l.student_ids?.includes(s.id))
          )) ||
          (l.bill_to === s.id && !l.student_ids?.length)
        )
      );
    }
    return [];
  };

  // Per-dependent credit usage breakdown for a sponsor
  const getDependentBreakdown = (payerId) => {
    const members = data.students.filter(s => (s.type === "secondary" || s.type === "group") && (s.payer_ids || []).includes(payerId));
    return members.map(m => {
      const used = data.lessons.filter(l =>
        l.status !== "cancelled" && l.student_ids?.includes(m.id) &&
        l.credit_source && l.credit_source[m.id] === payerId
      ).reduce((a, l) => a + (l.duration ? l.duration / 60 : 1), 0);
      return { name: m.name, used: Math.round(used * 100) / 100 };
    });
  };

  const archiveStudent = async (s) => {
    if (!confirm(`Archive ${s.name}? They'll be hidden from the active list and can be restored later.`)) return;
    try {
      await api.post(`/students/${s.id}/archive`, {});
      await save({ ...data });
    } catch(e) { alert("Error: " + e.message); }
  };

  const restoreStudent = async (s) => {
    try {
      await api.post(`/students/${s.id}/restore`, {});
      await save({ ...data });
    } catch(e) { alert("Error: " + e.message); }
  };

  const deleteStudentConfirmed = async () => {
    const s = confirmDeleteStudent;
    setConfirmDeleteStudent(null);
    try {
      await api.del(`/students/${s.id}`);
      await save({ ...data });
    } catch(e) { alert("Error deleting: " + e.message); }
  };

  const renderCard = (s) => {
    
      const [tc, tbg] = typeBadgeColor(s.type);
    const credits = getDisplayCredits(s);
    const myPayers = (s.type === "secondary" || s.type === "group") ? (s.payer_ids || []).map(pid => data.students.find(st => st.id === pid)?.name).filter(Boolean) : [];
    const isExpanded = expanded === s.id;
    const lessons = isExpanded ? getContactLessons(s) : [];
    const upcomingLessons = lessons.filter(l => l.date && l.date >= today()).sort((a, b) => (a.date || "").localeCompare(b.date || ""));
    const pastLessons = lessons.filter(l => l.date && l.date < today()).sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    const dependentBreakdown = isExpanded && isPayingType(s.type) ? getDependentBreakdown(s.id) : [];
    const totalPurchased = isExpanded ? data.purchases.filter(p => p.student_id === s.id).reduce((a, p) => a + (p.hours || p.sessions || 0), 0) : 0;
    
      return (
      <div key={s.id} id={`contact-${s.id}`} style={{ ...styles.card, marginBottom: "6px", padding: 0, overflow: "hidden", transition: "all 0.15s ease" }} className="list-card-hover">
        {/* Header row — always visible, click to expand */}
        <div onClick={() => setExpanded(isExpanded ? null : s.id)}
          style={{ padding: "8px 12px", cursor: "pointer", display: "flex", alignItems: "center", gap: "10px" }}>
          {(s.type === "company" || s.type === "group") && !s.photo
            ? <div style={{ width: 46, height: 46, borderRadius: "10px", background: s.type === "company" ? "#ECFEFF" : "#EEF2FF", border: `1.5px solid ${s.type === "company" ? "#A5F3FC" : "#C7D2FE"}`, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                <Icon d={s.type === "company" ? Icons.building : Icons.users} size={20} color={s.type === "company" ? "#0E7490" : "#4338CA"} />
              </div>
            : <div onClick={s.photo ? e => { e.stopPropagation(); setPhotoPopup(s); } : undefined}
                style={{ flexShrink: 0, cursor: s.photo ? "zoom-in" : "default" }}>
                <Avatar name={s.name} colorId={s.avatar_color || "cobalt"} photo={s.photo} size={46} />
              </div>
          }
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "8px" }}>
              <span style={{ fontWeight: 600, fontSize: "13px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.name}</span>
              <div style={{ display: "flex", gap: "5px", alignItems: "center", flexShrink: 0 }}>
                {s.leave_requested && <span style={{ fontSize: "10px", fontWeight: 600, color: T.amber, background: "#FEF3C7", border: "1px solid #FDE68A", borderRadius: "99px", padding: "2px 8px" }}>Wants to leave</span>}
                {credits !== null && (
                  <span style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                    <span style={{ fontSize: "12px", fontWeight: 700, color: credits > 0 ? "#166534" : "#991b1b" }}>
                      {fmtHours(credits)}
                      {s.credit_adjustment ? <span title={s.credit_adjustment_note || "Manual adjustment"} style={{ marginLeft: "3px", fontSize: "10px", color: T.textMuted, fontWeight: 400 }}>({s.credit_adjustment > 0 ? "+" : ""}{s.credit_adjustment}h adj)</span> : null}
                    </span>
                    <button onClick={e => openAdjust(e, s)} title="Adjust credit balance"
                      style={{ background: "none", border: `1px solid ${T.border}`, borderRadius: "6px", padding: "1px 5px", cursor: "pointer", fontSize: "11px", color: T.textMuted, lineHeight: 1.4 }}>±</button>
                  </span>
                )}
                {(() => {
                  let loc = null; try { loc = s.location ? JSON.parse(s.location) : null; } catch {}
                  const locTarget = loc?.type === "place" && loc.lat ? { label: loc.label, lat: loc.lat, lng: loc.lng } : null;
                  const addrTarget = s.address ? { label: s.address } : null;
                  const target = locTarget || addrTarget;
                  if (!target) return null;
                  return (
                    <button onClick={e => { e.stopPropagation(); setNavStudent({ ...s, _navTarget: target }); }}
                      title={target.label}
                      style={{ background: T.accentLight, border: `1px solid ${T.accent}44`, borderRadius: "8px", padding: "3px 8px", cursor: "pointer", fontSize: "12px", color: T.accent, fontWeight: 600, display: "flex", alignItems: "center", gap: "4px" }}>
                      <span>📍</span> Go
                    </button>
                  );
                })()}
                <span style={{ fontSize: "12px", color: T.textLight }}>{isExpanded ? "▲" : "▼"}</span>
              </div>
            </div>
            {(s.email || s.type === "company") && (
              <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "1px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {s.type === "company" ? (s.phone ? `Contact: ${s.phone}` : s.email || "") : s.email}
              </div>
            )}
            <div style={{ fontSize: "10px", color: T.textLight, marginTop: "1px", display: "flex", alignItems: "center", gap: "4px", flexWrap: "wrap" }}>
              <span>{typeLabel(s.type)}</span>
              {s.type !== "company" && s.type !== "group" && (() => {
                const portalUser = data.users.find(u => u.id === s.user_id);
                return (
                  <>
                    <span title={portalUser ? "This contact has logged into their portal" : "This contact hasn't set up their portal login yet"}
                      style={{ color: portalUser ? T.success : T.textLight }}>
                      · {portalUser ? "● Portal active" : "○ Not logged in"}
                    </span>
                    {portalUser && (
                      <span title={portalUser.google_calendar_connected ? "This contact has connected their Google Calendar" : "This contact hasn't connected Google Calendar"}
                        style={{ color: portalUser.google_calendar_connected ? T.success : T.textLight }}>
                        · {portalUser.google_calendar_connected ? "🗓 GCal on" : "🗓 GCal off"}
                      </span>
                    )}
                  </>
                );
              })()}
              {(s.type === "secondary" || s.type === "group") && (
                (s.payer_ids || []).length > 0
                  ? (s.payer_ids || []).map(pid => {
                      const p = data.students.find(st => st.id === pid);
                      return p ? (
                        <span key={pid}>· <button onClick={e => { e.stopPropagation(); setFilterType("all"); setExpanded(pid); setScrollToId(pid); }}
                          style={{ background: "none", border: "none", padding: 0, color: T.accent, fontSize: "10px", cursor: "pointer", fontFamily: T.font, textDecoration: "underline" }}>
                          {p.name}
                        </button></span>
                      ) : null;
                    })
                  : <span>· {s.type === "secondary" ? "no account linked" : "no company linked"}</span>
              )}
            </div>
          </div>
        </div>
    
        {/* Expanded detail panel */}
        {isExpanded && (
          <div style={{ borderTop: `1px solid ${T.border}`, padding: "12px 14px", background: T.surfaceAlt, display: "flex", flexDirection: "column", gap: "12px" }}>
    
            {/* No-linked-students reminder for account holders */}
            {s.type === "payer" && dependentBreakdown.length === 0 && (
              <div style={{ background: T.amberLight, border: `1px solid ${T.amber}44`, borderRadius: T.radius, padding: "10px 12px", fontSize: "12px", color: T.amber, lineHeight: 1.5 }}>
                <strong>No linked students yet.</strong> You can link a Linked student to this account, or bill sessions directly to this account without naming attendees — useful when you work with different family members each time.
              </div>
            )}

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
                  const attendees = (l.student_ids || []).map(id => data.students.find(st => st.id === id)?.name).filter(Boolean);
                  return (
                    <div key={l.id} style={{ fontSize: "12px", padding: "4px 0", borderBottom: `1px solid ${T.border}`, display: "flex", justifyContent: "space-between", gap: "8px" }}>
                      <span style={{ color: T.text }}>{l.title || l.type}{attendees.length > 1 ? ` · ${attendees.join(", ")}` : ""}</span>
                      <span style={{ color: T.textMuted, flexShrink: 0 }}>{fmt(l.date)} {fmtTime(l.time) || "TBD"}</span>
                    </div>
                  );
                })}
                {upcomingLessons.length > 3 && <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "4px" }}>+{upcomingLessons.length - 3} more</div>}
              </div>
            )}
    
            {/* Past lessons */}
            {pastLessons.length > 0 && (
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "5px" }}>
                  <div style={{ fontSize: "11px", fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px" }}>Past</div>
                  {pastLessons.length > 3 && (
                    <button onClick={e => { e.stopPropagation(); setShowAllPastFor(showAllPastFor === s.id ? null : s.id); }}
                      style={{ background: "none", border: "none", color: T.accent, fontSize: "11px", cursor: "pointer", fontFamily: T.font, padding: 0 }}>
                      {showAllPastFor === s.id ? "Show less" : `Show all ${pastLessons.length}`}
                    </button>
                  )}
                </div>
                {(showAllPastFor === s.id ? pastLessons : pastLessons.slice(0, 3)).map(l => {
                  const attendees = (l.student_ids || []).map(id => data.students.find(st => st.id === id)?.name).filter(Boolean);
                  return (
                    <div key={l.id} style={{ fontSize: "12px", padding: "4px 0", borderBottom: `1px solid ${T.border}`, display: "flex", justifyContent: "space-between", gap: "8px" }}>
                      <span style={{ color: T.textMuted }}>{l.title || l.type}{attendees.length > 1 ? ` · ${attendees.join(", ")}` : ""}</span>
                      <span style={{ color: T.textLight, flexShrink: 0 }}>{fmt(l.date)}</span>
                    </div>
                  );
                })}
              </div>
            )}
    
            {upcomingLessons.length === 0 && pastLessons.length === 0 && (
              <div style={{ fontSize: "12px", color: T.textMuted }}>No sessions recorded yet.</div>
            )}

            {/* Payment history */}
            {isPayingType(s.type) && (() => {
              const payments = [...data.purchases].filter(p => p.student_id === s.id).sort((a, b) => (b.date || "").localeCompare(a.date || ""));
              if (payments.length === 0) return <div style={{ fontSize: "12px", color: T.textMuted }}>No payments recorded yet.</div>;
              const showAll = showAllPastFor === `pay_${s.id}`;
              return (
                <div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "5px" }}>
                    <div style={{ fontSize: "11px", fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px" }}>Payments</div>
                    {payments.length > 5 && (
                      <button onClick={e => { e.stopPropagation(); setShowAllPastFor(showAll ? null : `pay_${s.id}`); }}
                        style={{ background: "none", border: "none", color: T.accent, fontSize: "11px", cursor: "pointer", fontFamily: T.font, padding: 0 }}>
                        {showAll ? "Show less" : `Show all ${payments.length}`}
                      </button>
                    )}
                  </div>
                  {(showAll ? payments : payments.slice(0, 5)).map(p => (
                    <div key={p.id} style={{ fontSize: "12px", padding: "4px 0", borderBottom: `1px solid ${T.border}`, display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                      <span style={{ color: T.text }}>{p.package_name} · {fmtHours(p.hours || p.sessions)} · {p.method}</span>
                      <span style={{ flexShrink: 0 }}>
                        <span style={{ fontWeight: 600, color: T.accent }}>{currency(p.paid)}</span>
                        {p.discount > 0 && <span style={{ color: T.textMuted }}> (-{currency(p.discount)})</span>}
                        <span style={{ color: T.textMuted }}> · {fmt(p.date)}</span>
                      </span>
                    </div>
                  ))}
                </div>
              );
            })()}

            {/* Location — prefer structured location (has coordinates), fall back to plain address */}
            {(() => {
              let loc = null; try { loc = s.location ? JSON.parse(s.location) : null; } catch {}
              if (loc?.type === "online") return (
                <div style={{ display: "flex", alignItems: "center", gap: "10px", padding: "8px 10px", background: "#EFF6FF", border: `1px solid #BFDBFE`, borderRadius: T.radius, marginBottom: "8px" }}>
                  <span style={{ fontSize: "14px" }}>🌐</span>
                  <div style={{ fontSize: "12px", color: T.text, fontWeight: 500 }}>Online sessions</div>
                </div>
              );
              if (loc?.type === "place") return (
                <div style={{ display: "flex", alignItems: "center", gap: "10px", padding: "8px 10px", background: T.accentLight, borderRadius: T.radius, marginBottom: "8px" }}>
                  <span style={{ fontSize: "14px" }}>📍</span>
                  <div style={{ flex: 1, minWidth: 0, fontSize: "12px", color: T.text }}>{loc.label}</div>
                  <button onClick={e => { e.stopPropagation(); setNavStudent({ ...s, _navTarget: { label: loc.label, lat: loc.lat, lng: loc.lng } }); }}
                    style={{ ...styles.btnPrimary, fontSize: "12px", padding: "5px 14px", flexShrink: 0 }}>
                    Go
                  </button>
                </div>
              );
              if (s.address) return (
                <div style={{ display: "flex", alignItems: "center", gap: "10px", padding: "8px 10px", background: T.accentLight, borderRadius: T.radius, marginBottom: "8px" }}>
                  <span style={{ fontSize: "14px" }}>📍</span>
                  <div style={{ flex: 1, minWidth: 0, fontSize: "12px", color: T.text }}>{s.address}</div>
                  <button onClick={e => { e.stopPropagation(); setNavStudent({ ...s, _navTarget: { label: s.address } }); }}
                    style={{ ...styles.btnPrimary, fontSize: "12px", padding: "5px 14px", flexShrink: 0 }}>
                    Go
                  </button>
                </div>
              );
              return null;
            })()}

            {/* Actions */}
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <button onClick={e => { e.stopPropagation(); openEdit(s); }}
                style={{ ...styles.btnSecondary, fontSize: "12px", padding: "6px 12px" }}>
                <Icon d={Icons.edit} size={13} /> Edit contact
              </button>
              {s.type !== "company" && s.type !== "group" && (
                <button onClick={e => {
                  e.stopPropagation();
                  if (!user?.invite_code) {
                    alert("No invite code found. Go to Settings to generate your invite code first.");
                    return;
                  }
                  const url = `${window.location.origin}/?invite=${user.invite_code}`;
                  navigator.clipboard.writeText(url).then(() => alert(`Invite link copied!\n\n${url}`));
                }} style={{ ...styles.btnGhost, fontSize: "12px", padding: "6px 12px", border: `1px solid ${T.border}` }}>
                  🔗 Copy invite link
                </button>
              )}
              {s.email && s.type !== "company" && (
                <button onClick={e => { e.stopPropagation(); setResetPwStudent(s); setResetPwValue(""); setResetPwDone(""); }}
                  style={{ ...styles.btnGhost, fontSize: "12px", padding: "6px 12px", border: `1px solid ${T.border}` }}>
                  🔑 Reset password
                </button>
              )}
              {s.email && s.type !== "company" && s.type !== "group" && (
                <button onClick={e => { e.stopPropagation(); setPreviewStudent(s); }}
                  style={{ ...styles.btnGhost, fontSize: "12px", padding: "6px 12px", border: `1px solid ${T.accent}44`, color: T.accent }}>
                  👁 Preview portal
                </button>
              )}
              {s.leave_requested && (<>
                <button onClick={async e => { e.stopPropagation(); await archiveStudent(s); await api.post(`/students/${s.id}/dismiss-leave`, {}).catch(() => {}); }}
                  style={{ ...styles.btnGhost, fontSize: "12px", padding: "6px 12px", border: `1px solid ${T.warn}`, color: T.warn }}>
                  ✓ Approve removal
                </button>
                <button onClick={async e => { e.stopPropagation(); try { await api.post(`/students/${s.id}/dismiss-leave`, {}); await save({ ...data }); } catch(err) { alert(err.message); } }}
                  style={{ ...styles.btnGhost, fontSize: "12px", padding: "6px 12px", border: `1px solid ${T.border}`, color: T.textMuted }}>
                  Dismiss
                </button>
              </>)}
              <button onClick={e => { e.stopPropagation(); archiveStudent(s); }}
                style={{ ...styles.btnGhost, fontSize: "12px", padding: "6px 12px", border: `1px solid ${T.border}`, color: T.textMuted }}>
                Archive
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div style={{ animation: "fadeIn 0.2s ease" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px", gap: "8px", flexWrap: "wrap" }}>
        <h2 style={{ fontSize: "22px", fontWeight: 700, margin: 0, fontFamily: T.font }}>People</h2>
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
        : (() => {
          const renderedIds = new Set();
          const groups = [];
          // Payers and their dependents
          filtered.filter(s => isPayingType(s.type)).forEach(payer => {
            const deps = data.students.filter(s =>
              (s.type === "secondary" || s.type === "group") && (s.payer_ids || []).includes(payer.id) &&
              filtered.some(f => f.id === s.id)
            );
            groups.push({ type: "payer", payer, deps });
            renderedIds.add(payer.id);
            deps.forEach(d => renderedIds.add(d.id));
          });
          // Unlinked secondaries/groups
          filtered.filter(s => (s.type === "secondary" || s.type === "group") && !renderedIds.has(s.id)).forEach(s => {
            groups.push({ type: "orphan", payer: null, deps: [s] });
            renderedIds.add(s.id);
          });
          // Catch-all: any contact not yet rendered (unknown/missing type)
          filtered.filter(s => !renderedIds.has(s.id)).forEach(s => {
            groups.push({ type: "orphan", payer: null, deps: [s] });
            renderedIds.add(s.id);
          });
          return groups.map((group, gi) => (
            <div key={gi} style={{ marginBottom: "6px" }}>
              {group.type === "payer" && renderCard(group.payer)}
              {group.type === "payer" && group.deps.length > 0 && (
                <div style={{ paddingLeft: "28px", borderLeft: `2px solid ${T.border}`, marginLeft: "19px", paddingTop: "4px" }}>
                  {group.deps.map(d => renderCard(d))}
                </div>
              )}
              {group.type === "orphan" && group.deps.map(d => renderCard(d))}
            </div>
          ));
        })()
      }

      {/* Photo popup */}
      <Modal open={!!photoPopup} onClose={() => setPhotoPopup(null)} title={photoPopup?.name || ""}>
        {photoPopup?.photo && (
          <div style={{ display: "flex", justifyContent: "center" }}>
            <img src={photoPopup.photo} alt={photoPopup.name} style={{ maxWidth: "100%", maxHeight: "60vh", borderRadius: T.radius, objectFit: "contain" }} />
          </div>
        )}
      </Modal>

      {/* Contact type info modal */}
      <Modal open={showTypeInfo} onClose={() => setShowTypeInfo(false)} title="Contact types">
        {CONTACT_TYPES.map(ct => (
          <div key={ct.value} style={{ display: "flex", gap: "12px", padding: "10px 0", borderBottom: `1px solid ${T.border}` }}>
            <div style={{ minWidth: "150px", fontWeight: 600, fontSize: "13px", color: T.text }}>{ct.label}</div>
            <div style={{ fontSize: "13px", color: T.textMuted }}>{ct.desc}</div>
          </div>
        ))}
      </Modal>

      {/* Archived students section */}
      {archivedStudents.length > 0 && (
        <div style={{ marginTop: "24px", borderTop: `1px solid ${T.border}`, paddingTop: "16px" }}>
          <button onClick={() => setShowArchivedStudents(v => !v)}
            style={{ ...baseBtn, color: T.textMuted, fontSize: "13px", fontWeight: 500, marginBottom: "8px" }}>
            {showArchivedStudents ? "▾" : "▸"} Archived ({archivedStudents.length})
          </button>
          {showArchivedStudents && archivedStudents.map(s => (
            <div key={s.id} style={{ display: "flex", alignItems: "center", gap: "10px", padding: "10px 14px", background: T.surfaceAlt, borderRadius: T.radius, marginBottom: "6px", opacity: 0.65 }}>
              <Avatar name={s.name} colorId={s.avatar_color} size={32} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: "13px", color: T.text }}>{s.name}</div>
                {s.email && <div style={{ fontSize: "11px", color: T.textMuted }}>{s.email}</div>}
              </div>
              <button onClick={() => restoreStudent(s)} style={{ ...styles.btnSecondary, fontSize: "12px", padding: "6px 12px", flexShrink: 0 }}>Restore</button>
              <button onClick={() => setConfirmDeleteStudent(s)} style={{ ...styles.btnGhost, fontSize: "12px", padding: "6px 12px", color: T.warn, border: `1px solid ${T.warn}44`, flexShrink: 0 }}>Delete</button>
            </div>
          ))}
        </div>
      )}

      {/* Confirm delete student modal */}
      <Modal open={!!confirmDeleteStudent} onClose={() => setConfirmDeleteStudent(null)} title="Delete Contact Permanently">
        {confirmDeleteStudent && (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "16px", padding: "10px 12px", background: T.surfaceAlt, borderRadius: T.radius }}>
              <Avatar name={confirmDeleteStudent.name} colorId={confirmDeleteStudent.avatar_color} size={32} />
              <div>
                <div style={{ fontWeight: 600, fontSize: "13px" }}>{confirmDeleteStudent.name}</div>
                {confirmDeleteStudent.email && <div style={{ fontSize: "11px", color: T.textMuted }}>{confirmDeleteStudent.email}</div>}
              </div>
            </div>
            <div style={{ fontSize: "13px", color: T.text, marginBottom: "16px", lineHeight: 1.5 }}>
              This will permanently delete <strong>{confirmDeleteStudent.name}</strong> and their purchase records. Past session history will be preserved. This cannot be undone.
            </div>
            <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
              <button onClick={() => setConfirmDeleteStudent(null)} style={styles.btnSecondary}>Cancel</button>
              <button onClick={deleteStudentConfirmed} style={{ ...styles.btnPrimary, background: T.warn }}>Delete permanently</button>
            </div>
          </>
        )}
      </Modal>

      {/* Reset password modal */}
      <Modal open={!!resetPwStudent} onClose={() => { setResetPwStudent(null); setResetPwValue(""); setResetPwDone(""); }} title="Reset Password">
        {resetPwStudent && (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "16px", padding: "10px 12px", background: T.surfaceAlt, borderRadius: T.radius }}>
              <Avatar name={resetPwStudent.name} colorId={resetPwStudent.avatar_color} size={32} />
              <div>
                <div style={{ fontWeight: 600, fontSize: "13px" }}>{resetPwStudent.name}</div>
                <div style={{ fontSize: "11px", color: T.textMuted }}>{resetPwStudent.email}</div>
              </div>
            </div>
            <Field label="New password">
              <Input type="password" value={resetPwValue} onChange={e => setResetPwValue(e.target.value)}
                placeholder="Min. 4 characters" autoFocus
                onKeyDown={e => e.key === "Enter" && doResetPassword()} />
            </Field>
            {resetPwDone && <div style={{ color: T.success, fontSize: "13px", fontWeight: 600, marginBottom: "12px" }}>{resetPwDone}</div>}
            <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
              <button onClick={() => { setResetPwStudent(null); setResetPwValue(""); }} style={styles.btnSecondary}>Cancel</button>
              <button onClick={doResetPassword} disabled={resetPwBusy || !resetPwValue}
                style={{ ...styles.btnPrimary, opacity: !resetPwValue ? 0.5 : 1 }}>
                {resetPwBusy ? "Saving…" : "Set password"}
              </button>
            </div>
          </>
        )}
      </Modal>

      {/* Credit adjustment modal */}
      <Modal open={!!adjustingStudent} onClose={() => setAdjustingStudent(null)} title="Adjust Credit Balance">
        {adjustingStudent && (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "16px", padding: "10px 12px", background: T.surfaceAlt, borderRadius: T.radius }}>
              <Avatar name={adjustingStudent.name} colorId={adjustingStudent.avatar_color || "cobalt"} size={32} />
              <div>
                <div style={{ fontWeight: 600, fontSize: "13px" }}>{adjustingStudent.name}</div>
                <div style={{ fontSize: "11px", color: T.textMuted }}>
                  Current balance: <strong>{fmtHours(getDisplayCredits(adjustingStudent))}</strong>
                </div>
              </div>
            </div>
            <div style={{ fontSize: "12px", color: T.textMuted, background: T.surfaceAlt, borderRadius: T.radius, padding: "10px 12px", marginBottom: "14px", lineHeight: 1.5 }}>
              Use a <strong>positive</strong> number to add hours (e.g. a goodwill credit), or a <strong>negative</strong> number to deduct them. This adjustment is added on top of purchased hours. Set to <strong>0</strong> to remove any existing adjustment.
            </div>
            <Field label="Adjustment (hours)">
              <input type="number" step="0.25" value={adjustForm.hours}
                onChange={e => setAdjustForm({ ...adjustForm, hours: e.target.value })}
                placeholder="e.g. 1, -0.5, 2.5"
                style={{ ...styles.input, width: "100%", boxSizing: "border-box" }} />
            </Field>
            <Field label="Internal note (optional)">
              <input type="text" value={adjustForm.note}
                onChange={e => setAdjustForm({ ...adjustForm, note: e.target.value })}
                placeholder="e.g. Missed session due to technical issue"
                style={{ ...styles.input, width: "100%", boxSizing: "border-box" }} />
            </Field>
            <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
              <button onClick={() => setAdjustingStudent(null)} style={styles.btnSecondary}>Cancel</button>
              <button onClick={saveAdjust} disabled={adjustSaving || adjustForm.hours === ""}
                style={{ ...styles.btnPrimary, opacity: adjustSaving || adjustForm.hours === "" ? 0.5 : 1 }}>
                {adjustSaving ? "Saving…" : "Save adjustment"}
              </button>
            </div>
          </>
        )}
      </Modal>

      <Modal open={showAdd} onClose={() => { setShowAdd(false); setEditing(null); setForm(emptyForm); setTypeChangeNote(""); }} title={editing ? "Edit Contact" : "Add Contact"}>
        <Field label="Contact Type" onInfo={() => setShowTypeInfo(true)}>
          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            {CONTACT_TYPES.map(ct => (
              <label key={ct.value} style={{ display: "flex", alignItems: "flex-start", gap: "10px", padding: "10px 12px", border: `1px solid ${form.type === ct.value ? T.accent : T.border}`, borderRadius: T.radius, cursor: "pointer", background: form.type === ct.value ? T.accentLight : T.surface }}>
                <input type="radio" name="contactType" value={ct.value} checked={form.type === ct.value} onChange={() => handleTypeChange(ct.value)} style={{ marginTop: "2px", accentColor: T.accent }} />
                <div>
                  <div style={{ fontSize: "13px", fontWeight: 600, color: T.text }}>{ct.label}</div>
                  <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "1px" }}>{ct.desc}</div>
                </div>
              </label>
            ))}
          </div>
        </Field>

        {typeChangeNote && editing && (
          <div style={{ background: T.amberLight, border: `1px solid ${T.amber}66`, borderRadius: T.radius, padding: "10px 14px", marginBottom: "14px", fontSize: "12px", color: T.amber, lineHeight: 1.5, fontWeight: 500 }}>
            ℹ️ {typeChangeNote}
          </div>
        )}

        {(form.type === "company" || form.type === "group") ? (
          <Field label="Logo / photo — optional">
            <div style={{ display: "flex", alignItems: "center", gap: "16px", marginBottom: "4px" }}>
              <PhotoUpload name={form.name || "?"} colorId="cobalt" photo={form.photo} size={56}
                onPhoto={p => setForm({ ...form, photo: p })} />
              <div style={{ flex: 1 }}>
                {form.photo
                  ? <button onClick={() => setForm({ ...form, photo: null })} style={{ ...styles.btnGhost, fontSize: "11px", color: T.warn, padding: "4px 0" }}>✕ Remove photo</button>
                  : <div style={{ fontSize: "11px", color: T.textMuted }}>Click to upload a logo or photo. Shows instead of the icon.</div>
                }
              </div>
            </div>
          </Field>
        ) : (
          <Field label="Photo & colour">
            <div style={{ display: "flex", alignItems: "center", gap: "16px", marginBottom: "4px" }}>
              <PhotoUpload name={form.name || "?"} colorId={form.avatar_color} photo={form.photo} size={56}
                onPhoto={p => setForm({ ...form, photo: p })} />
              <div style={{ flex: 1 }}>
                <AvatarPicker value={form.avatar_color} onChange={c => setForm({ ...form, avatar_color: c })} />
                {form.photo && <button onClick={() => setForm({ ...form, photo: null })} style={{ ...styles.btnGhost, fontSize: "11px", color: T.warn, padding: "4px 0", marginTop: "6px" }}>✕ Remove photo</button>}
                <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "4px" }}>Click photo to upload. Colour shows if no photo.</div>
              </div>
            </div>
          </Field>
        )}

        <Field label={form.type === "company" ? "Company / School Name" : form.type === "group" ? "Group Name" : "Full Name"}>
          <Input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder={form.type === "company" ? "e.g. Greenfield Academy" : form.type === "group" ? "e.g. Year 9 – Tuesday" : "Jane Smith"} autoFocus />
        </Field>

        {form.type === "company" ? <>
          <Field label="Contact person — optional"><Input value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} placeholder="e.g. Sarah Jones" /></Field>
          <Field label="Billing email — optional"><Input value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} placeholder="billing@school.com" /></Field>
        </> : form.type === "group" ? null : form.type !== "secondary" ? <>
          <Field label="Email (login) — optional"><Input value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} placeholder="jane@example.com" /></Field>
          {form.email && <Field label={editing ? "New Password (blank = keep)" : "Password"}><Input type="password" value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} placeholder={editing ? "••••••••" : "welcome123"} /></Field>}
          {!form.email && !editing && <div style={{ fontSize: "12px", color: T.textMuted, marginBottom: "14px" }}>No email = no portal login for this contact.</div>}
          <Field label="Phone"><Input value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} placeholder="+971 …" /></Field>
          <Field label="Home address — optional"><Input value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} placeholder="e.g. 12 Al Wasl Road, Dubai" /></Field>
        </> : null}

        {form.type === "secondary" && (
          <Field label="Linked Primary Account(s)">
            {payers.length === 0
              ? <div style={{ fontSize: "13px", color: T.textMuted }}>No account holders yet — add an Account holder contact first.</div>
              : <>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "6px" }}>
                  {payers.map(p => {
                    const selected = form.payer_ids.includes(p.id);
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
                {form.payer_ids.length === 0 && (
                  <div style={{ fontSize: "11px", color: T.warn }}>⚠ Tap a primary account to link them — none selected yet.</div>
                )}
              </>
            }
          </Field>
        )}

        {form.type === "group" && (
          <Field label="Parent Company / School">
            {companies.length === 0
              ? <div style={{ fontSize: "13px", color: T.textMuted }}>No company/school contacts yet — add one first.</div>
              : <>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "6px" }}>
                  {companies.map(p => {
                    const selected = form.payer_ids.includes(p.id);
                    return (
                      <button key={p.id} onClick={() => togglePayerId(p.id)}
                        style={{ ...baseBtn, fontSize: "12px", padding: "6px 12px",
                          background: selected ? "#4338CA" : T.surface,
                          color: selected ? "#fff" : T.textMuted,
                          border: `2px solid ${selected ? "#4338CA" : T.border}`,
                          fontWeight: selected ? 600 : 400,
                        }}>
                        {selected ? "✓ " : ""}{p.name}
                      </button>
                    );
                  })}
                </div>
                {form.payer_ids.length === 0 && (
                  <div style={{ fontSize: "11px", color: T.warn }}>⚠ Select a parent company to link this group.</div>
                )}
              </>
            }
          </Field>
        )}

        {form.type !== "secondary" && (
          <div style={{ marginBottom: "14px" }}>
            <button onClick={() => setShowBilling(b => !b)} style={{ ...styles.btnGhost, fontSize: "12px", color: T.accent, padding: "0", fontWeight: 600 }}>
              {showBilling ? "▾ Hide billing details" : "▸ Billing details (for invoicing)"}
            </button>
            {showBilling && (
              <div style={{ marginTop: "12px", display: "flex", flexDirection: "column", gap: "0" }}>
                <Field label="Company / billing name — optional">
                  <Input value={form.company_name} onChange={e => setForm({ ...form, company_name: e.target.value })} placeholder="e.g. Acme Corp" />
                </Field>
                <Field label="Tax / VAT number — optional">
                  <Input value={form.client_tax_number} onChange={e => setForm({ ...form, client_tax_number: e.target.value })} placeholder="e.g. TRN 123456789" />
                </Field>
                <Field label="Billing address — optional">
                  <Input value={form.billing_address} onChange={e => setForm({ ...form, billing_address: e.target.value })} placeholder="e.g. PO Box 1234, Dubai" />
                </Field>
                <label style={{ display: "flex", alignItems: "center", gap: "10px", fontSize: "13px", color: T.text, cursor: "pointer", marginBottom: "14px" }}>
                  <input type="checkbox" checked={form.vat_applicable} onChange={e => setForm({ ...form, vat_applicable: e.target.checked })} style={{ accentColor: T.accent, width: "15px", height: "15px" }} />
                  <div>
                    <div style={{ fontWeight: 600 }}>VAT applicable</div>
                    <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "1px" }}>Invoices for this contact will include a tax line. Enter amounts inclusive of VAT.</div>
                  </div>
                </label>
              </div>
            )}
          </div>
        )}
        <Field label="Notes"><Input value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} placeholder="Any notes…" /></Field>
        <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", marginTop: "8px" }}>
          <button onClick={() => { setShowAdd(false); setEditing(null); setForm(emptyForm); setShowBilling(false); setTypeChangeNote(""); }} style={styles.btnSecondary}>Cancel</button>
          <button onClick={saveStudent}
            disabled={!form.name}
            style={{ ...styles.btnPrimary, opacity: !form.name ? 0.5 : 1 }}>
            {editing ? "Update" : "Add"}
          </button>
        </div>
      </Modal>

      {/* Navigate dialog */}
      <Modal open={!!navStudent} onClose={() => setNavStudent(null)} title={`Navigate to ${navStudent?.name}`}>
        {(() => {
          const target = navStudent?._navTarget || (navStudent?.address ? { label: navStudent.address } : null);
          if (!target) return <div style={{ fontSize: "13px", color: T.textMuted }}>No address or location on file.</div>;
          const mapsUrl = target.lat
            ? `https://www.google.com/maps/dir/?api=1&destination=${target.lat},${target.lng}`
            : `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(target.label || "")}`;
          const wazeUrl = target.lat
            ? `https://waze.com/ul?ll=${target.lat},${target.lng}&navigate=yes`
            : `https://waze.com/ul?q=${encodeURIComponent(target.label || "")}&navigate=yes`;
          return (
            <>
              <div style={{ fontSize: "13px", color: T.textMuted, marginBottom: "16px", padding: "8px 10px", background: T.surfaceAlt, borderRadius: T.radius, lineHeight: 1.5 }}>
                📍 {target.label}
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                <button onClick={() => { window.open(mapsUrl, "_blank"); setNavStudent(null); }}
                  style={{ ...styles.btnPrimary, justifyContent: "center", padding: "12px", fontSize: "14px", gap: "8px" }}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 1 0 18 0 9 9 0 0 0-18 0M12 8v4l3 3"/></svg>
                  Open in Google Maps
                </button>
                <button onClick={() => { window.open(wazeUrl, "_blank"); setNavStudent(null); }}
                  style={{ ...styles.btnSecondary, justifyContent: "center", padding: "12px", fontSize: "14px", gap: "8px", background: "#00AEEF", color: "#fff", borderColor: "#00AEEF" }}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5c-1.38 0-2.5-1.12-2.5-2.5s1.12-2.5 2.5-2.5 2.5 1.12 2.5 2.5-1.12 2.5-2.5 2.5z"/></svg>
                  Open in Waze
                </button>
                <button onClick={() => setNavStudent(null)} style={{ ...styles.btnGhost, justifyContent: "center", padding: "10px", fontSize: "13px" }}>Cancel</button>
              </div>
            </>
          );
        })()}
      </Modal>

      {/* ── Client portal preview overlay ── */}
      {previewStudent && (() => {
        const previewData = {
          ...data,
          teachers: [{ id: user.id, name: data.settings?.business_name || user.name || "Your Teacher" }],
          invoices: (data.invoices || []).filter(inv => inv.student_id === previewStudent.id && inv.sent_to_client),
          settingsByTeacher: { [user.id]: data.settings },
        };
        const fakeUser = {
          id: previewStudent.id,
          name: previewStudent.name,
          role: "client",
          avatar_color: previewStudent.avatar_color || "cobalt",
          photo: previewStudent.photo || null,
          email: previewStudent.email || "",
        };
        return (
          <div style={{ position: "fixed", inset: 0, zIndex: 200, overflowY: "auto", background: T.bg }}>
            {/* Preview banner — stays pinned at top */}
            <div style={{ position: "sticky", top: 0, zIndex: 300, background: "#1C1917", color: "#fff", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 16px", height: "44px", gap: "12px", boxShadow: "0 2px 8px rgba(0,0,0,0.4)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", overflow: "hidden" }}>
                <span style={{ fontSize: "16px", flexShrink: 0 }}>👁</span>
                <span style={{ color: "rgba(255,255,255,0.6)", flexShrink: 0 }}>Preview:</span>
                <span style={{ fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{previewStudent.name}'s portal</span>
                <span style={{ color: "rgba(255,255,255,0.45)", fontSize: "11px", flexShrink: 0, display: "flex", alignItems: "center", gap: "4px" }}>
                  — this is exactly what they see
                </span>
              </div>
              <button onClick={() => setPreviewStudent(null)}
                style={{ background: "rgba(255,255,255,0.12)", border: "1px solid rgba(255,255,255,0.25)", borderRadius: "8px", color: "#fff", cursor: "pointer", fontFamily: T.font, fontSize: "12px", padding: "5px 12px", flexShrink: 0, display: "flex", alignItems: "center", gap: "5px" }}>
                ✕ Close preview
              </button>
            </div>
            <ClientDashboard
              data={previewData}
              save={() => {}}
              reload={() => {}}
              user={fakeUser}
              onLogout={() => setPreviewStudent(null)}
              onUserUpdate={() => {}}
              previewMode={true}
            />
          </div>
        );
      })()}
    </div>
  );
}

// ─── Admin: Lessons ───
function AdminLessons({ data, save, plannerPrefill, setPlannerPrefill }) {
  const [showAdd, setShowAdd] = useState(false);
  const emptyForm = { title: "", type: "private", date: today(), time: "", duration: 60, student_ids: [], credit_source: {}, notes: "", status: "scheduled", repeat: "none", repeatCount: 4, repeatInterval: 1, repeatUnit: "weeks", bill_to: "", attendee_count: "" };
  const [form, setForm] = useState(emptyForm);
  const [editing, setEditing] = useState(null);
  const [filter, setFilter] = useState("all");
  const [filterContact, setFilterContact] = useState("");
  const [filterStatus, setFilterStatus] = useState("");
  const [filterMonth, setFilterMonth] = useState("");
  const mobile = useIsMobile(640);

  useEffect(() => {
    if (plannerPrefill) {
      setEditing(null);
      setForm({ ...emptyForm, ...plannerPrefill });
      setShowAdd(true);
      setPlannerPrefill?.(null);
    }
  }, [plannerPrefill]);

  // Credit balance per payer (past/completed sessions only — excludes future)
  const payerBalanceMap = useMemo(() => {
    const map = {};
    data.students.filter(s => isPayingType(s.type)).forEach(st => {
      const bought = data.purchases.filter(p => p.student_id === st.id).reduce((a, p) => a + (p.hours || p.sessions || 0), 0);
      const used = data.lessons.filter(l => {
        if (!countsForCredits(l)) return false;
        const hasCredit = l.credit_source && Object.keys(l.credit_source).length > 0;
        if (hasCredit) return Object.values(l.credit_source).includes(st.id);
        if (l.bill_to === st.id && !l.student_ids?.length) return true;
        return l.student_ids?.includes(st.id);
      }).reduce((a, l) => a + (l.duration ? l.duration / 60 : 1), 0);
      map[st.id] = Math.round((bought - used + (st.credit_adjustment || 0)) * 100) / 100;
    });
    return map;
  }, [data.students, data.purchases, data.lessons]);

  // Build list of all attendable people (solo, payer-student, secondary)
  const attendees = data.students.filter(s => canAttend(s.type) && s.active !== false);

  // For a given attendee, who can pay? (their payers, or themselves if solo/payer-student)

  const lessons = useMemo(() => {
    let ls = [...data.lessons];
    if (filter === "upcoming") ls = ls.filter(l => l.date >= today());
    else if (filter === "past") ls = ls.filter(l => l.date < today());
    if (filterContact) ls = ls.filter(l =>
      (l.student_ids || []).includes(filterContact) ||
      l.bill_to === filterContact ||
      Object.values(l.credit_source || {}).includes(filterContact)
    );
    if (filterStatus) ls = ls.filter(l => effectiveStatus(l) === filterStatus);
    if (filterMonth) ls = ls.filter(l => (l.date || "").startsWith(filterMonth));
    if (filter === "past") return ls.sort((a, b) => b.date.localeCompare(a.date));
    const up = ls.filter(l => l.date >= today()).sort((a, b) => a.date.localeCompare(b.date));
    const past = ls.filter(l => l.date < today()).sort((a, b) => b.date.localeCompare(a.date));
    return filter === "upcoming" ? up : [...up, ...past];
  }, [data.lessons, filter, filterContact, filterStatus, filterMonth]);

  const addDays = (dateStr, days) => {
    const d = new Date(dateStr);
    d.setDate(d.getDate() + days);
    return d.toISOString().slice(0, 10);
  };

  const saveLesson = async () => {
    if (form.student_ids.length === 0 && !form.bill_to) {
      alert("Please select at least one attendee, or set a billing account for an anonymous session.");
      return;
    }
    const cleanForm = (f) => ({ ...f, bill_to: f.bill_to || null, attendee_count: f.attendee_count !== "" && f.attendee_count != null ? Number(f.attendee_count) : null });
    try {
      if (editing) {
        const { repeat, repeatCount, repeatInterval, repeatUnit, ...lessonData } = cleanForm(form);
        await api.patch(`/lessons/${editing.id}`, lessonData);
      } else {
        const { repeat, repeatCount, repeatInterval, repeatUnit, ...baseLesson } = cleanForm(form);
        const is_trial = form.type === "trial";
        const intervalDays = repeat === "weekly" ? 7 : repeat === "fortnightly" ? 14
          : repeat === "custom" ? (repeatUnit === "days" ? (repeatInterval || 1) : (repeatInterval || 1) * 7)
          : 7;
        const count = (repeat === "none") ? 1 : (repeatCount || 4);
        for (let i = 0; i < count; i++) {
          await api.post("/lessons", {
            ...baseLesson,
            date: i === 0 ? baseLesson.date : addDays(baseLesson.date, intervalDays * i),
            is_trial,
          });
        }
        await api.post("/audit", {
          action: "lesson_created",
          detail: `${count > 1 ? `${count} recurring sessions` : "Session"} — ${form.title || form.type} on ${form.date}`,
        });
      }
      await save({...data}).catch(() => reload()); // reload failure shouldn't block UI
    } catch(e) {
      // If the lesson was created but reload failed, close the modal anyway
      if (e.message === "Invalid response from server") {
        await reload().catch(() => {});
      } else {
        alert("Error saving session: " + e.message);
      }
    }
    setShowAdd(false); setEditing(null); setForm(emptyForm);
  };

  const openEdit = (l) => {
    setEditing(l);
    setForm({ title: l.title || "", type: l.type, date: l.date, time: l.time || "", duration: l.duration || 60, student_ids: l.student_ids || [], credit_source: l.credit_source || {}, notes: l.notes || "", status: l.status || "scheduled", repeat: "none", repeatCount: 4, repeatInterval: 1, repeatUnit: "weeks", bill_to: l.bill_to || "", attendee_count: l.attendee_count || "" });
    setShowAdd(true);
  };


  const toggleStudent = (id) => {
    setForm(f => {
      const included = f.student_ids.includes(id);
      const newIds = included ? f.student_ids.filter(x => x !== id) : [...f.student_ids, id];
      const newCredit = { ...f.credit_source };
      if (included) {
        delete newCredit[id];
      } else {
        const s = data.students.find(st => st.id === id);
        const payers = getPossiblePayers(s, data.students);
        if (payers.length === 1) newCredit[id] = payers[0].id;
      }
      return { ...f, student_ids: newIds, credit_source: newCredit, bill_to: deriveBillTo(newCredit, f.bill_to) };
    });
  };

  const setCreditSource = (attendeeId, payerId) => {
    setForm(f => {
      const newCredit = { ...f.credit_source, [attendeeId]: payerId };
      return { ...f, credit_source: newCredit, bill_to: deriveBillTo(newCredit, f.bill_to) };
    });
  };

  // Auto-select all attendees for a payer and set creditSource
  const selectPayerGroup = (payerId) => {
    if (!payerId) return;
    const payer = data.students.find(s => s.id === payerId);
    if (!payer) return;
    setForm(f => {
      const newIds = [...f.student_ids];
      const newCredit = { ...f.credit_source };
      // Add the payer themselves if they can attend
      if (canAttend(payer.type) && !newIds.includes(payerId)) {
        newIds.push(payerId);
        newCredit[payerId] = payerId;
      }
      // Add all their dependents
      const dependents = data.students.filter(s => (s.type === "secondary" || s.type === "group") && (s.payer_ids || []).includes(payerId));
      dependents.forEach(d => {
        if (!newIds.includes(d.id)) newIds.push(d.id);
        newCredit[d.id] = payerId;
      });
      return { ...f, student_ids: newIds, credit_source: newCredit, bill_to: payerId };
    });
  };

  // All payers (for the quick-add selector)
  const payers = data.students.filter(s => isPayingType(s.type) && s.active !== false);

  const [confirmDelete, setConfirmDelete] = useState(null);

  const deleteLesson = async (id) => {
    const l = data.lessons.find(l => l.id === id);
    try {
      await api.del(`/lessons/${id}`);
      await api.post("/audit", { action: "lesson_deleted", detail: `${l?.title || l?.type || "Session"} on ${l?.date || "unknown date"}` });
      await save({...data});
    } catch(e) { alert("Error deleting session: " + e.message); }
    setConfirmDelete(null);
  };

  const duplicateLesson = (l) => {
    setEditing(null);
    setForm({ title: l.title || "", type: l.type, date: today(), time: l.time || "", duration: l.duration || 60, student_ids: l.student_ids || [], credit_source: l.credit_source || {}, notes: l.notes || "", status: l.status || "scheduled", repeat: "none", repeatCount: 4, repeatInterval: 1, repeatUnit: "weeks", bill_to: l.bill_to || "", attendee_count: l.attendee_count || "" });
    setShowAdd(true);
  };

  const statusColors = { scheduled: [T.accent, T.accentLight], completed: ["#6B7280", "#F3F4F6"], cancelled: [T.warn, T.warnLight] };

  return (
    <div style={{ animation: "fadeIn 0.2s ease" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px", gap: "8px", flexWrap: "wrap" }}>
        <h2 style={{ fontSize: "22px", fontWeight: 700, margin: 0, fontFamily: T.font }}>Sessions</h2>
        <button onClick={() => { setEditing(null); setForm(emptyForm); setShowAdd(true); }} style={styles.btnPrimary}><Icon d={Icons.plus} size={15} /> Add</button>
      </div>
      <div style={{ display: "flex", gap: "4px", marginBottom: "10px" }}>
        {["all", "upcoming", "past"].map(f => (
          <button key={f} onClick={() => setFilter(f)} style={{ ...baseBtn, background: filter === f ? T.accentLight : "transparent", color: filter === f ? T.accent : T.textMuted, fontSize: "13px", textTransform: "capitalize", padding: "6px 12px" }}>{f}</button>
        ))}
      </div>

      {(() => {
        const allContacts = [...new Map(
          [
            ...data.lessons.flatMap(l => l.student_ids || []),
            ...data.lessons.map(l => l.bill_to).filter(Boolean),
            ...data.lessons.flatMap(l => Object.values(l.credit_source || {})),
          ]
            .map(id => [id, data.students.find(s => s.id === id)])
            .filter(([, s]) => s)
        ).values()].sort((a, b) => a.name.localeCompare(b.name));
        const months = [...new Set(data.lessons.map(l => (l.date || "").slice(0, 7)).filter(Boolean))].sort((a, b) => b.localeCompare(a));
        const hasFilter = filterContact || filterStatus || filterMonth;
        return (
          <div style={{ display: "flex", gap: "8px", marginBottom: "12px", flexWrap: "wrap", alignItems: "center" }}>
            <Select value={filterContact} onChange={e => setFilterContact(e.target.value)} style={{ flex: "1 1 150px", minWidth: 0 }}>
              <option value="">All contacts</option>
              {allContacts.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
            <Select value={filterStatus} onChange={e => setFilterStatus(e.target.value)} style={{ flex: "1 1 130px", minWidth: 0 }}>
              <option value="">All statuses</option>
              <option value="scheduled">Scheduled</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
              <option value="trial">Trial</option>
            </Select>
            <Select value={filterMonth} onChange={e => setFilterMonth(e.target.value)} style={{ flex: "1 1 140px", minWidth: 0 }}>
              <option value="">All months</option>
              {months.map(m => <option key={m} value={m}>{new Date(m + "-01").toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</option>)}
            </Select>
            {hasFilter && (
              <button onClick={() => { setFilterContact(""); setFilterStatus(""); setFilterMonth(""); }} style={{ ...styles.btnGhost, fontSize: "12px", padding: "6px 10px", flexShrink: 0 }}>Clear</button>
            )}
            {hasFilter && (
              <div style={{ fontSize: "13px", color: T.textMuted, flexShrink: 0 }}>
                {lessons.length} session{lessons.length !== 1 ? "s" : ""}
              </div>
            )}
          </div>
        );
      })()}

      {lessons.length === 0
        ? <EmptyState icon={Icons.calendar} message="No sessions found." />
        : lessons.map(l => {
            const namedAttendees = (l.student_ids || []).map(id => data.students.find(s => s.id === id)?.name).filter(Boolean);
            const billToName = l.bill_to ? data.students.find(s => s.id === l.bill_to)?.name : null;
            const names = namedAttendees.length > 0
              ? namedAttendees.join(", ") + (billToName && !namedAttendees.includes(billToName) ? ` · billed to ${billToName}` : "")
              : billToName
                ? `→ ${billToName}${l.attendee_count ? ` · ${l.attendee_count} attendees` : ""}`
                : "No students";
            const creditPayerIds = [...new Set(Object.values(l.credit_source || {}).filter(Boolean))];
            const primaryPayerId = l.bill_to || (creditPayerIds.length === 1 ? creditPayerIds[0] : null);
            const balance = primaryPayerId != null ? payerBalanceMap[primaryPayerId] : undefined;
            const balanceColor = balance == null ? null : balance > 0 ? T.success : balance < 0 ? T.warn : T.amber;
            const [sc, sbg] = statusColors[effectiveStatus(l)] || statusColors.scheduled;
            const fmtDur = (m) => { if (!m) return ""; const h = Math.floor(m/60), mn = m%60; return h > 0 ? (mn > 0 ? `${h}h ${mn}m` : `${h}h`) : `${m}m`; };
            // Attendees: show first 2, then "+N more" pill
            const MAX_SHOWN = 2;
            const shownAttendees = namedAttendees.slice(0, MAX_SHOWN);
            const overflow = namedAttendees.length - MAX_SHOWN;
            // Billing line — only if bill_to is set and different from sole attendee
            const showBilling = billToName && !namedAttendees.includes(billToName);
            const anonSession = namedAttendees.length === 0 && billToName;
            return (
              <div key={l.id} style={{ ...styles.card, padding: "7px 12px", marginBottom: "3px" }}>
                <div style={{ display: "flex", alignItems: "flex-start", gap: "8px" }}>
                  <div onClick={() => openEdit(l)} style={{ flex: 1, minWidth: 0, cursor: "pointer" }}>
                    {/* Row 1: title + badges | date/time */}
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "5px", flexWrap: "wrap", minWidth: 0 }}>
                        <span style={{ fontWeight: 600, fontSize: "13px" }}>{l.title || l.type}</span>
                        <span style={styles.badge(sc, sbg)}>{effectiveStatus(l)}</span>
                        {l.is_trial && <span style={styles.badge("#7C3AED", "#EDE9FE")}>Trial</span>}
                      </div>
                      <span style={{ fontSize: "11px", color: T.textMuted, flexShrink: 0 }}>
                        {fmt(l.date)}{l.time ? ` · ${fmtTime(l.time)}` : ""}{l.duration ? ` · ${fmtDur(l.duration)}` : ""}
                      </span>
                    </div>
                    {/* Row 2: attendees + billing + balance + notes */}
                    <div style={{ display: "flex", alignItems: "center", gap: "5px", flexWrap: "wrap", marginTop: "2px" }}>
                      {anonSession ? (
                        <span style={{ fontSize: "11px", color: T.textMuted }}>→ {billToName}{l.attendee_count ? ` · ${l.attendee_count} attendees` : ""}</span>
                      ) : namedAttendees.length > 0 ? (
                        <>
                          <span style={{ fontSize: "11px", color: T.text }}>{shownAttendees.join(", ")}</span>
                          {overflow > 0 && (
                            <span title={namedAttendees.slice(MAX_SHOWN).join(", ")}
                              style={{ fontSize: "10px", fontWeight: 600, color: T.accent, background: T.accentLight, borderRadius: "10px", padding: "1px 6px", cursor: "default" }}>
                              +{overflow}
                            </span>
                          )}
                          {showBilling && <span style={{ fontSize: "11px", color: T.textMuted }}>· billed to {billToName}</span>}
                        </>
                      ) : (
                        <span style={{ fontSize: "11px", color: T.textMuted }}>No contacts</span>
                      )}
                      {balance != null && (
                        <span style={{ fontSize: "10px", fontWeight: 600, color: balanceColor, background: balanceColor + "18", borderRadius: "10px", padding: "1px 6px", flexShrink: 0 }}>
                          {balance < 0 ? "−" : ""}{fmtHours(Math.abs(balance))}{balance < 0 ? " owed" : " left"}
                        </span>
                      )}
                      {l.notes && <span style={{ fontSize: "11px", color: T.textMuted, fontStyle: "italic" }}>· 📝 {l.notes}</span>}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: "2px", flexShrink: 0 }}>
                    <button onClick={() => openEdit(l)} style={{ ...baseBtn, padding: "4px 6px", color: T.textMuted, fontSize: "11px" }} title="Edit"><Icon d={Icons.edit} size={13} /></button>
                    <button onClick={() => duplicateLesson(l)} style={{ ...baseBtn, padding: "4px 6px", color: T.textMuted, fontSize: "11px" }} title="Duplicate">⧉</button>
                    <button onClick={() => setConfirmDelete(l.id)} style={{ ...baseBtn, padding: "4px 6px", color: T.warn, fontSize: "11px" }} title="Delete"><Icon d={Icons.trash} size={13} /></button>
                  </div>
                </div>
              </div>
            );
          })}



      {/* Delete confirmation */}
      <Modal open={!!confirmDelete} onClose={() => setConfirmDelete(null)} title="Delete session?">
        <p style={{ fontSize: "13px", color: T.textMuted, margin: "0 0 16px" }}>
          This permanently removes the session record. Credits used for this session will be returned to the contact's balance.
        </p>
        <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
          <button onClick={() => setConfirmDelete(null)} style={styles.btnSecondary}>Cancel</button>
          <button onClick={() => deleteLesson(confirmDelete)} style={{ ...styles.btnPrimary, background: T.warn }}>Delete</button>
        </div>
      </Modal>

      <Modal open={showAdd} onClose={() => { setShowAdd(false); setEditing(null); setForm(emptyForm); }} title={editing ? "Edit Session" : "Add Session"}>
        <FormGrid>
          <Field label="Title"><Input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="e.g. Math, Guitar, Spanish…" autoFocus /></Field>
          <Field label="Type">
            <Select value={form.type} onChange={e => setForm({ ...form, type: e.target.value })}>
              <option value="private">Private</option>
              <option value="group">Group</option>
              <option value="trial">Trial (no charge)</option>
            </Select>
          </Field>
          <Field label="Date"><Input type="date" value={form.date} onChange={e => {
            const d = e.target.value;
            const autoStatus = (!form.status || form.status === "scheduled" || form.status === "past" || form.status === "completed")
              ? (d && d < today() ? "completed" : "scheduled")
              : form.status;
            setForm({ ...form, date: d, status: autoStatus });
          }} style={{ maxWidth: "200px" }} /></Field>
          <Field label="Time"><TimePicker value={form.time} onChange={e => setForm({ ...form, time: e.target.value })} style={{ maxWidth: "220px" }} /></Field>
          <Field label="Duration">
            <Select value={form.duration} onChange={e => setForm({ ...form, duration: Number(e.target.value) })}>
              {[15,30,45,60,75,90,105,120,135,150,165,180,210,240,270,300,360,420,480,540,600,660,720].map(m => {
                const h = Math.floor(m/60), mins = m%60;
                const label = h > 0 ? (mins > 0 ? `${h}h ${mins}min` : `${h}h`) : `${m}min`;
                return <option key={m} value={m}>{label}</option>;
              })}
            </Select>
          </Field>
          <Field label="Status">
            <Select value={form.status} onChange={e => setForm({ ...form, status: e.target.value })}>
              <option value="scheduled">Scheduled</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
            </Select>
          </Field>
          <Field label="Repeat">
            <Select value={form.repeat || "none"} onChange={e => setForm({ ...form, repeat: e.target.value })}>
              <option value="none">No repeat</option>
              <option value="weekly">Weekly</option>
              <option value="fortnightly">Fortnightly</option>
              <option value="custom">Custom…</option>
            </Select>
          </Field>
          {form.repeat === "custom" && (
            <Field label="Repeat every">
              <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                <Input type="number" min="1" max="365" value={form.repeatInterval || 1}
                  onChange={e => setForm({ ...form, repeatInterval: Number(e.target.value) })}
                  style={{ flex: "0 0 70px", minWidth: 0 }} />
                <Select value={form.repeatUnit || "weeks"} onChange={e => setForm({ ...form, repeatUnit: e.target.value })}
                  style={{ flex: 1 }}>
                  <option value="days">days</option>
                  <option value="weeks">weeks</option>
                </Select>
              </div>
            </Field>
          )}
          {(form.repeat === "weekly" || form.repeat === "fortnightly" || form.repeat === "custom") && (
            <Field label="End after (occurrences)">
              <Input type="number" min="2" max="104" value={form.repeatCount || 4}
                onChange={e => setForm({ ...form, repeatCount: Number(e.target.value) })} />
            </Field>
          )}
        </FormGrid>

        <Field label="Attendees">
          <div style={{ display: "flex", flexDirection: "column", gap: "5px", marginBottom: "8px", maxHeight: "260px", overflowY: "auto", padding: "2px" }}>
            {attendees.length === 0 && <span style={{ fontSize: "13px", color: T.textMuted }}>Add contacts first</span>}
            {(() => {
              const shownIds = new Set();
              const pillBtn = (s) => {
                const [tc, tbg] = typeBadgeColor(s.type);
                const selected = form.student_ids.includes(s.id);
                return (
                  <button key={s.id} onClick={() => toggleStudent(s.id)}
                    style={{ ...baseBtn, fontSize: "12px", padding: "4px 9px", background: selected ? T.accent : "#fff", color: selected ? "#fff" : T.text, border: `1px solid ${selected ? T.accent : T.border}` }}>
                    {selected ? "✓ " : ""}{s.name}
                    <span style={{ ...styles.badge(selected ? "rgba(255,255,255,0.8)" : tc, selected ? "rgba(255,255,255,0.15)" : tbg), fontSize: "10px", padding: "1px 5px" }}>
                      {typeLabel(s.type).split(" ")[0]}
                    </span>
                  </button>
                );
              };
              const cards = [];
              [...payers.filter(p => p.type !== "company")]
                .sort((a, b) => a.name.localeCompare(b.name))
                .forEach(p => {
                  if (shownIds.has(p.id)) return;
                  const payerCanAttend = canAttend(p.type);
                  const deps = data.students.filter(s => (s.type === "secondary" || s.type === "group") && (s.payer_ids || []).includes(p.id) && s.active !== false && !shownIds.has(s.id));
                  if (!payerCanAttend && deps.length === 0) return;
                  const members = [...(payerCanAttend ? [p] : []), ...deps];
                  members.forEach(s => shownIds.add(s.id));
                  const allSelected = members.every(s => form.student_ids.includes(s.id));
                  cards.push(
                    <div key={p.id} style={{ background: T.surfaceAlt, borderRadius: T.radius, padding: "7px 10px", display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                      {!payerCanAttend && (
                        <button onClick={() => selectPayerGroup(p.id)} style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontSize: "12px", fontWeight: 600, color: allSelected ? T.accent : T.text, flexShrink: 0, fontFamily: T.font }}>
                          {p.name}
                        </button>
                      )}
                      {members.map(s => pillBtn(s))}
                    </div>
                  );
                });
              return cards;
            })()}
          </div>

          {/* Credit source selectors for selected attendees that need one */}
          {form.student_ids.length > 0 && (
            <div style={{ borderTop: `1px solid ${T.border}`, paddingTop: "10px", marginTop: "4px" }}>
              <div style={{ fontSize: "11px", fontWeight: 600, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "8px" }}>Bill credits to</div>
              {form.student_ids.map(sid => {
                const s = data.students.find(st => st.id === sid);
                if (!s) return null;
                const possiblePayers = getPossiblePayers(s, data.students);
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
                    <Select value={form.credit_source[sid] || ""} onChange={e => setCreditSource(sid, e.target.value)} style={{ fontSize: "12px", padding: "5px 8px" }}>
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

        {/* Bill to / anonymous headcount — for account holder or company billing */}
        <div style={{ borderTop: `1px solid ${T.border}`, paddingTop: "14px", marginTop: "4px" }}>
          <div style={{ fontSize: "11px", fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "10px" }}>Bill to account</div>
          <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
            <div style={{ flex: 2, minWidth: "160px" }}>
              <Field label="Bill to">
                <Select value={form.bill_to} onChange={e => setForm({ ...form, bill_to: e.target.value })}>
                  <option value="">— none —</option>
                  {payers.filter(p => !p.type || p.type === "solo").length > 0 && (
                    <optgroup label="Individuals">
                      {payers.filter(p => !p.type || p.type === "solo").map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </optgroup>
                  )}
                  {payers.filter(p => p.type === "payer" || p.type === "payer-student" || p.type === "primary").length > 0 && (
                    <optgroup label="Account holders">
                      {payers.filter(p => p.type === "payer" || p.type === "payer-student" || p.type === "primary").map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </optgroup>
                  )}
                  {payers.filter(p => p.type === "company").length > 0 && (
                    <optgroup label="Companies / Schools">
                      {payers.filter(p => p.type === "company").map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </optgroup>
                  )}
                </Select>
              </Field>
            </div>
            <div style={{ flex: 1, minWidth: "100px" }}>
              <Field label="Attendee count">
                <Input type="text" inputMode="decimal" value={form.attendee_count} onChange={e => setForm({ ...form, attendee_count: e.target.value ? Number(e.target.value) : "" })} placeholder="e.g. 12" />
              </Field>
            </div>
          </div>
          {form.bill_to && (
            <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "-6px" }}>
              Credits will be drawn from this account's balance. Leave attendees blank for a fully anonymous session.
            </div>
          )}
        </div>

        <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", marginTop: "8px" }}>
          <button onClick={() => { setShowAdd(false); setEditing(null); setForm(emptyForm); }} style={styles.btnSecondary}>Cancel</button>
          <button onClick={saveLesson} style={styles.btnPrimary}>{editing ? "Update" : "Add Session"}</button>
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
  const [form, setForm] = useState({ name: "", type: "single", lesson_type: "private", hours: 1, price: 0, currency: "AED", invoice_notes: "" });
  const [dragIdx, setDragIdx] = useState(null);
  const [dragOver, setDragOver] = useState(null);

  const orderedItems = useMemo(() => {
    const po = data.settings?.package_order;
    const parsed = typeof po === "string" ? JSON.parse(po) : po;
    const base = Array.isArray(parsed) && parsed.length ? parsed : data.packages.map(p => ({ kind: "package", id: p.id }));
    // Append any active packages not already in the order so they're never lost
    const orderedIds = new Set(base.filter(i => i.kind === "package").map(i => i.id));
    const missing = data.packages.filter(p => p.active && !orderedIds.has(p.id)).map(p => ({ kind: "package", id: p.id }));
    return [...base, ...missing];
  }, [data.settings?.package_order, data.packages]);

  // Check if a package has any purchases linked to it
  const hasLinkedPurchases = (pkgId) => data.purchases?.some(p => p.package_id === pkgId);

  const savePackage = async () => {
    try {
      if (editing) {
        // Retiring old version + creating new: swap old id for new id in the order
        await api.patch(`/packages/${editing.id}`, { active: false });
        const newPkg = await api.post("/packages", { ...form, hours: form.hours || 1, sessions: form.hours || 1, active: true, previous_version_id: editing.id });
        const newId = Array.isArray(newPkg) ? newPkg[0]?.id : newPkg?.id;
        if (newId) {
          const updatedOrder = orderedItems.map(item => item.id === editing.id ? { kind: "package", id: newId } : item);
          await api.patch(`/settings/package_order`, { package_order: updatedOrder });
        }
      } else {
        const newPkg = await api.post("/packages", { ...form, hours: form.hours || 1, sessions: form.hours || 1, active: true });
        const newId = Array.isArray(newPkg) ? newPkg[0]?.id : newPkg?.id;
        if (newId) {
          const updatedOrder = [...orderedItems, { kind: "package", id: newId }];
          await api.patch(`/settings/package_order`, { package_order: updatedOrder });
        }
      }
      await save({...data});
    } catch(e) { alert("Error saving package: " + e.message); }
    setShowAdd(false); setEditing(null); setForm({ name: "", type: "single", lesson_type: "private", hours: 1, price: 0, currency: "AED", invoice_notes: "" });
  };

  const saveSection = async () => {
    if (!sectionLabel.trim()) return;
    try {
      if (editingSection) {
        await api.patch(`/settings/package_order`, { package_order: orderedItems.map(item => item.id === editingSection ? { ...item, label: sectionLabel.trim() } : item) });
      } else {
        const newSection = { kind: "section", id: uid(), label: sectionLabel.trim() };
        await api.patch(`/settings/package_order`, { package_order: [...orderedItems, newSection] });
      }
      await save({...data});
    } catch(e) { alert("Error saving section: " + e.message); }
    setShowSection(false); setEditingSection(null); setSectionLabel("");
  };

  const deleteSection = async (id) => {
    try {
      await api.patch(`/settings/package_order`, { package_order: orderedItems.filter(item => item.id !== id) });
      await save({...data});
    } catch(e) { alert("Error deleting section: " + e.message); }
  };

  const retirePackage = async (pkg) => {
    try { await api.patch(`/packages/${pkg.id}`, { active: false }); await save({...data}); } catch(e) { alert(e.message); }
  };

  const restorePackage = async (pkg) => {
    try { await api.patch(`/packages/${pkg.id}`, { active: true }); await save({...data}); } catch(e) { alert(e.message); }
  };

  const deletePackage = async (pkg) => {
    if (hasLinkedPurchases(pkg.id)) return;
    try { await api.del(`/packages/${pkg.id}`); await save({...data}); } catch(e) { alert(e.message); }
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
    try { await api.patch(`/settings/package_order`, { package_order: reordered }); await save({...data}); } catch(e) { alert(e.message); }
  };
  const onDropEnd = async (e) => {
    e.preventDefault();
    if (!dragIdx) { setDragIdx(null); setDragOver(null); return; }
    const from = orderedItems.findIndex(i => i.id === dragIdx);
    if (from === -1) { setDragIdx(null); setDragOver(null); return; }
    const reordered = [...orderedItems];
    const [moved] = reordered.splice(from, 1);
    reordered.push(moved);
    setDragIdx(null); setDragOver(null);
    try { await api.patch(`/settings/package_order`, { package_order: reordered }); await save({...data}); } catch(e) { alert(e.message); }
  };
  const onDragEnd = () => { setDragIdx(null); setDragOver(null); };

  const retiredPackages = data.packages.filter(p => !p.active);

  return (
    <div style={{ animation: "fadeIn 0.2s ease" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px", gap: "8px", flexWrap: "wrap" }}>
        <h2 style={{ fontSize: "22px", fontWeight: 700, margin: 0, fontFamily: T.font }}>Packages</h2>
        {pkgTab === "active" && (
          <div style={{ display: "flex", gap: "6px" }}>
            <button onClick={() => { setEditingSection(null); setSectionLabel(""); setShowSection(true); }} style={styles.btnSecondary}>+ Section</button>
            <button onClick={() => { setEditing(null); setForm({ name: "", type: "single", lesson_type: "private", hours: 1, price: 0, currency: "AED", invoice_notes: "" }); setShowAdd(true); }} style={styles.btnPrimary}><Icon d={Icons.plus} size={15} /> Package</button>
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
                      <button onClick={e => { e.stopPropagation(); setEditing(p); setForm({ name: p.name, type: p.type, lesson_type: p.lesson_type, hours: p.hours || p.sessions || 1, price: p.price, currency: p.currency || "AED", invoice_notes: p.invoice_notes || "" }); setShowAdd(true); }} style={styles.btnGhost}><Icon d={Icons.edit} size={14} /></button>
                      <button onClick={e => { e.stopPropagation(); retirePackage(p); }} style={{ ...styles.btnGhost, fontSize: "12px", color: T.textMuted }}>Archive</button>
                    </div>
                  </div>
                  <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "4px", paddingLeft: "24px" }}>{p.type} · {p.lesson_type} · {p.sessions} sessions · {currency(p.price)}</div>
                </div>
              </div>
            );
          })}
          <div
            onDragOver={e => { e.preventDefault(); setDragOver("__end__"); }}
            onDragLeave={() => setDragOver(v => v === "__end__" ? null : v)}
            onDrop={onDropEnd}
            style={{ height: "36px", borderRadius: T.radius, border: `2px dashed ${dragIdx ? T.accent : "transparent"}`, marginTop: "4px", display: "flex", alignItems: "center", justifyContent: "center", transition: "border-color 0.15s", background: dragOver === "__end__" ? T.accentLight : "transparent" }}>
            {dragIdx && <span style={{ fontSize: "11px", color: T.accent, pointerEvents: "none" }}>Drop here to place at bottom</span>}
          </div>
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
                    <div style={{ fontSize: "12px", color: T.textMuted }}>{p.type} · {p.lesson_type} · {fmtHours(p.hours || p.sessions)} · {currency(p.price)}</div>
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
      <Modal open={showAdd} onClose={() => { setShowAdd(false); setEditing(null); setForm({ name: "", type: "single", lesson_type: "private", hours: 1, price: 0, currency: "AED", invoice_notes: "" }); }} title={editing ? "Edit Package (new version)" : "New Package"}>
        <Field label="Package Name"><Input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="10 Private Sessions" autoFocus /></Field>
        <FormGrid>
          <Field label="Type">
            <Select value={form.type} onChange={e => setForm({ ...form, type: e.target.value })}>
              <option value="single">Single</option><option value="block">Block</option><option value="subscription">Subscription</option><option value="other">Other</option>
            </Select>
          </Field>
          <Field label="Session Type">
            <Select value={form.lesson_type} onChange={e => setForm({ ...form, lesson_type: e.target.value })}>
              <option value="private">Private</option><option value="group">Group</option><option value="any">Any</option>
            </Select>
          </Field>
          <Field label="Hours"><Input type="number" min="0.25" step="0.25" value={form.hours} onChange={e => setForm({ ...form, hours: Number(e.target.value) })} /></Field>
          <Field label="Price (AED)"><Input type="number" min="0" value={form.price} onChange={e => setForm({ ...form, price: Number(e.target.value) })} /></Field>
        </FormGrid>
        <Field label="Invoice notes — optional">
          <Input value={form.invoice_notes} onChange={e => setForm({ ...form, invoice_notes: e.target.value })} placeholder="e.g. Arabic Intensive Programme — 10 sessions" />
          <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "4px" }}>This text can appear on generated invoices below the package name.</div>
        </Field>
        <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", marginTop: "8px" }}>
          <button onClick={() => { setShowAdd(false); setEditing(null); setForm({ name: "", type: "single", lesson_type: "private", hours: 1, price: 0, currency: "AED", invoice_notes: "" }); }} style={styles.btnSecondary}>Cancel</button>
          <button onClick={savePackage} disabled={!form.name} style={{ ...styles.btnPrimary, opacity: !form.name ? 0.5 : 1 }}>{editing ? "Save New Version" : "Create"}</button>
        </div>
      </Modal>

      {/* Section inline form */}
      {showSection && (
        <div style={{ ...styles.card, display: "flex", gap: "8px", alignItems: "center", marginTop: "12px", padding: "12px 14px" }}>
          <Input value={sectionLabel} onChange={e => setSectionLabel(e.target.value)} placeholder="Section name, e.g. Group Intensives…" autoFocus style={{ flex: 1 }} />
          <button onClick={() => { setShowSection(false); setEditingSection(null); setSectionLabel(""); }} style={styles.btnSecondary}>Cancel</button>
          <button onClick={saveSection} disabled={!sectionLabel.trim()} style={{ ...styles.btnPrimary, opacity: !sectionLabel.trim() ? 0.5 : 1 }}>{editingSection ? "Rename" : "Add"}</button>
        </div>
      )}
    </div>
  );
}
// ─── Admin: Payments ───
const emptyPaymentForm = () => ({ student_id: "", package_id: "", hours: 1, paid: 0, method: "cash", discount: 0, notes: "", date: today() });

function AdminPayments({ data, save }) {
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [form, setForm] = useState(emptyPaymentForm);
  const [showQuickPkg, setShowQuickPkg] = useState(false);
  const [quickPkg, setQuickPkg] = useState({ name: "", hours: 1, price: 0 });
  const [savingQuickPkg, setSavingQuickPkg] = useState(false);
  const activePackages = data.packages.filter(p => p.active);

  const saveQuickPkg = async () => {
    if (!quickPkg.name.trim()) return;
    setSavingQuickPkg(true);
    try {
      const newPkg = await api.post("/packages", { name: quickPkg.name.trim(), type: "single", lesson_type: "any", hours: Number(quickPkg.hours) || 1, sessions: Number(quickPkg.hours) || 1, price: Number(quickPkg.price) || 0, active: true });
      const newId = Array.isArray(newPkg) ? newPkg[0]?.id : newPkg?.id;
      await save({...data});
      if (newId) {
        const hrs = Number(quickPkg.hours) || 1;
        const price = Number(quickPkg.price) || 0;
        setForm(f => ({ ...f, package_id: newId, hours: hrs, paid: Math.max(0, price - (f.discount || 0)) }));
      }
      setShowQuickPkg(false);
      setQuickPkg({ name: "", hours: 1, price: 0 });
    } catch(e) { alert("Error creating package: " + e.message); }
    setSavingQuickPkg(false);
  };

  const selectedPkg = data.packages.find(p => p.id === form.package_id);

  const recalcPaid = (pkg, hours, discount) => {
    if (!pkg) return 0;
    const pkgHours = pkg.hours || pkg.sessions || 1;
    return Math.max(0, (pkg.price / pkgHours) * hours - discount);
  };

  const handlePkgChange = (pkgId) => {
    const pkg = data.packages.find(p => p.id === pkgId);
    const hrs = pkg?.hours || pkg?.sessions || 1;
    setForm(f => ({ ...f, package_id: pkgId, hours: hrs, paid: pkg ? pkg.price - f.discount : f.paid }));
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
      student_id: purchase.student_id,
      package_id: purchase.package_id,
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
      student_id: form.student_id, package_id: form.package_id,
      package_name: pkg?.name || "Custom",
      hours: hrs, price: Math.round(pricePerHour * hrs),
      sessions: hrs,
      discount: form.discount, paid: form.paid, method: form.method,
      notes: form.notes, date: form.date,
    };
    try {
      if (editing) {
        await api.patch(`/purchases/${editing.id}`, record);
        await api.post("/audit", { action: "payment_edited", detail: `${record.package_name} — ${currency(record.paid)} for ${data.students.find(s => s.id === record.student_id)?.name || "unknown"}` });
      } else {
        await api.post("/purchases", record);
        await api.post("/audit", { action: "payment_created", detail: `${record.package_name} — ${currency(record.paid)} for ${data.students.find(s => s.id === record.student_id)?.name || "unknown"}` });
      }
      await save({...data}).catch(() => reload());
    } catch(e) {
      if (e.message === "Invalid response from server") {
        await reload().catch(() => {});
      } else {
        alert("Error saving payment: " + e.message);
      }
    }
    setShowAdd(false); setEditing(null); setForm(emptyPaymentForm());
  };

  const duplicatePurchase = (p) => {
    setEditing(null);
    setForm({
      student_id: p.student_id,
      package_id: p.package_id,
      hours: p.hours || p.sessions || 1,
      paid: p.paid,
      method: p.method,
      discount: p.discount || 0,
      notes: p.notes || "",
      date: new Date().toISOString().slice(0, 10),
    });
    setShowAdd(true);
  };

  const deletePurchase = async (id) => {
    const p = data.purchases.find(pu => pu.id === id);
    try {
      await api.del(`/purchases/${id}`);
      await api.post("/audit", { action: "payment_deleted", detail: `${p?.package_name || "Payment"} — ${currency(p?.paid || 0)} for ${data.students.find(s => s.id === p?.student_id)?.name || "unknown"}` });
      await save({...data});
    } catch(e) { alert("Error deleting payment: " + e.message); }
    setConfirmDelete(null);
  };

  const [filterPayer, setFilterPayer] = useState("");
  const [filterMonth, setFilterMonth] = useState("");

  const all = [...data.purchases].sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  const filtered = all.filter(p =>
    (!filterPayer || p.student_id === filterPayer) &&
    (!filterMonth || (p.date || "").startsWith(filterMonth))
  );
  const filteredTotal = filtered.reduce((s, p) => s + (p.paid || 0), 0);

  const months = [...new Set(all.map(p => (p.date || "").slice(0, 7)).filter(Boolean))].sort((a, b) => b.localeCompare(a));
  const payers = data.students.filter(s => isPayingType(s.type) && s.active !== false);

  return (
    <div style={{ animation: "fadeIn 0.2s ease" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px", gap: "8px", flexWrap: "wrap" }}>
        <h2 style={{ fontSize: "22px", fontWeight: 700, margin: 0, fontFamily: T.font }}>Payments</h2>
        <button onClick={() => { setEditing(null); setForm(emptyPaymentForm()); setShowAdd(true); }} style={styles.btnPrimary}><Icon d={Icons.plus} size={15} /> Payment</button>
      </div>

      {all.length > 0 && (
        <div style={{ display: "flex", gap: "8px", marginBottom: "12px", flexWrap: "wrap", alignItems: "center" }}>
          <Select value={filterPayer} onChange={e => setFilterPayer(e.target.value)} style={{ flex: "1 1 160px", minWidth: 0 }}>
            <option value="">All payers</option>
            {payers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
          <Select value={filterMonth} onChange={e => setFilterMonth(e.target.value)} style={{ flex: "1 1 140px", minWidth: 0 }}>
            <option value="">All months</option>
            {months.map(m => <option key={m} value={m}>{new Date(m + "-01").toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</option>)}
          </Select>
          {(filterPayer || filterMonth) && (
            <button onClick={() => { setFilterPayer(""); setFilterMonth(""); }} style={{ ...styles.btnGhost, fontSize: "12px", padding: "6px 10px", flexShrink: 0 }}>Clear</button>
          )}
          {(filterPayer || filterMonth) && (
            <div style={{ fontSize: "13px", color: T.textMuted, flexShrink: 0 }}>
              {filtered.length} payment{filtered.length !== 1 ? "s" : ""} · <span style={{ fontWeight: 700, color: T.accent }}>{currency(filteredTotal)}</span>
            </div>
          )}
        </div>
      )}

      {filtered.length === 0
        ? <EmptyState icon={Icons.dollar} message={all.length === 0 ? "No payments recorded yet." : "No payments match these filters."} />
        : filtered.map(p => (
          <ListCard key={p.id}>
            <Row
              left={data.students.find(s => s.id === p.student_id)?.name || "Unknown"}
              right={<span style={{ fontWeight: 600, color: T.accent }}>{currency(p.paid)}</span>}
              bold
            />
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "12px", color: T.textMuted, marginTop: "3px", gap: "8px", flexWrap: "wrap" }}>
              <span>{p.package_name} · {fmtHours(p.hours || p.sessions)} · {p.method}</span>
              <span>{fmt(p.date)}{p.discount > 0 ? ` · -${currency(p.discount)}` : ""}</span>
            </div>
            <div style={{ display: "flex", gap: "6px", marginTop: "8px", paddingTop: "8px", borderTop: `1px solid ${T.border}` }}>
              <button onClick={() => openEdit(p)} style={{ ...styles.btnGhost, fontSize: "12px", padding: "4px 8px" }}><Icon d={Icons.edit} size={13} /> Edit</button>
              <button onClick={() => duplicatePurchase(p)} style={{ ...styles.btnGhost, fontSize: "12px", padding: "4px 8px" }}>Duplicate</button>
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
      <Modal open={showAdd} onClose={() => { setShowAdd(false); setEditing(null); setForm(emptyPaymentForm()); }} title={editing ? "Edit Payment" : "Record Payment"}>
        {editing && (
          <div style={{ fontSize: "12px", color: T.textMuted, marginBottom: "12px", padding: "8px 10px", background: T.surfaceAlt, borderRadius: T.radius }}>
            Editing updates the record in place. Sessions and credits will recalculate automatically.
          </div>
        )}
        <FormGrid>
          <Field label="Payer">
            <Select value={form.student_id} onChange={e => setForm({ ...form, student_id: e.target.value })}>
              <option value="">Select…</option>
              {data.students.filter(s => isPayingType(s.type) && s.active !== false).map(s => <option key={s.id} value={s.id}>{s.name} ({typeLabel(s.type)})</option>)}
            </Select>
          </Field>
          <Field label="Package">
            <Select value={form.package_id} onChange={e => handlePkgChange(e.target.value)}>
              <option value="">Select…</option>
              {activePackages.map(p => <option key={p.id} value={p.id}>{p.name} — {currency(p.price)}</option>)}
            </Select>
            <button onClick={() => setShowQuickPkg(v => !v)}
              style={{ background: "none", border: "none", color: T.accent, fontSize: "12px", cursor: "pointer", padding: "4px 0 0", fontFamily: T.font, textDecoration: "underline" }}>
              {showQuickPkg ? "Cancel" : "+ Create a new package"}
            </button>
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
          <Field label="Date"><Input type="date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} style={{ maxWidth: "200px" }} /></Field>
          <Field label="Method">
            <Select value={form.method} onChange={e => setForm({ ...form, method: e.target.value })}>
              <option value="cash">Cash</option><option value="transfer">Transfer</option><option value="card">Card</option><option value="other">Other</option>
            </Select>
          </Field>
          <Field label="Discount (AED)"><Input type="number" min="0" value={form.discount} onChange={e => handleDiscountChange(Number(e.target.value))} /></Field>
          <Field label="Paid (AED)"><Input type="number" min="0" value={form.paid} onChange={e => setForm({ ...form, paid: Number(e.target.value) })} /></Field>
        </FormGrid>
        {showQuickPkg && (
          <div style={{ background: T.surfaceAlt, border: `1px solid ${T.border}`, borderRadius: T.radius, padding: "12px 14px", marginTop: "4px", marginBottom: "8px" }}>
            <div style={{ fontSize: "12px", fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "10px" }}>New package</div>
            <FormGrid>
              <Field label="Package name">
                <Input value={quickPkg.name} onChange={e => setQuickPkg(q => ({ ...q, name: e.target.value }))} placeholder="e.g. Custom rate — May" autoFocus />
              </Field>
              <Field label="Hours">
                <Input type="number" min="0.25" step="0.25" value={quickPkg.hours} onChange={e => setQuickPkg(q => ({ ...q, hours: e.target.value }))} />
              </Field>
              <Field label="Price">
                <Input type="number" min="0" value={quickPkg.price} onChange={e => setQuickPkg(q => ({ ...q, price: e.target.value }))} />
              </Field>
            </FormGrid>
            <button onClick={saveQuickPkg} disabled={savingQuickPkg || !quickPkg.name.trim()} style={{ ...styles.btnPrimary, fontSize: "12px", opacity: !quickPkg.name.trim() ? 0.5 : 1 }}>
              {savingQuickPkg ? "Creating…" : "Create & select"}
            </button>
          </div>
        )}
        <Field label="Notes"><Input value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} placeholder="Optional…" /></Field>
        <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", marginTop: "8px" }}>
          <button onClick={() => { setShowAdd(false); setEditing(null); setForm(emptyPaymentForm()); setShowQuickPkg(false); }} style={styles.btnSecondary}>Cancel</button>
          <button onClick={savePurchase} disabled={!form.student_id || !form.package_id} style={{ ...styles.btnPrimary, opacity: (!form.student_id || !form.package_id) ? 0.5 : 1 }}>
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

// ─── Cancellation Policy Panel ───
function CancellationPolicyPanel({ data, save }) {
  const [policy, setPolicy] = useState(data.settings?.cancellation_policy || "");
  const [saved, setSaved] = useState(false);

  const dirty = policy !== (data.settings?.cancellation_policy || "");

  const savePolicy = async () => {
    try { await api.patch("/settings", { cancellation_policy: policy }); await save({...data}); } catch(e) { alert(e.message); return; }
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    <div style={{ ...styles.card, marginTop: "12px" }}>
      <h3 style={{ fontSize: "14px", fontWeight: 600, margin: "0 0 4px" }}>Cancellation Policy</h3>
      <p style={{ fontSize: "12px", color: T.textMuted, margin: "0 0 12px" }}>
        This text is shown to clients on their dashboard. Write your cancellation terms here.
      </p>
      <textarea
        value={policy}
        onChange={e => setPolicy(e.target.value)}
        placeholder="e.g. Cancellations must be made at least 24 hours in advance. Late cancellations or no-shows will be charged in full."
        style={{ ...styles.input, height: "100px", resize: "vertical", fontFamily: T.font, fontSize: "13px", lineHeight: 1.6 }}
      />
      <div style={{ display: "flex", alignItems: "center", gap: "12px", marginTop: "10px" }}>
        <button onClick={savePolicy} disabled={!dirty} style={{ ...styles.btnPrimary, opacity: !dirty ? 0.4 : 1 }}>Save policy</button>
        {saved && <span style={{ fontSize: "13px", color: T.success, fontWeight: 600 }}>✓ Saved</span>}
      </div>
    </div>
  );
}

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
    setImportError("Data import is not available with the cloud database. To restore data, use the Supabase dashboard directly.");
  };

  const exportPaymentsCSV = () => {
    const rows = data.purchases.map(p => {
      const student = data.students.find(s => s.id === p.student_id);
      return {
        Date: p.date || "",
        Contact: student?.name || "Unknown",
        Package: p.package_name || "",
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
      const bought = data.purchases.filter(p => p.student_id === s.id).reduce((a, p) => a + (p.hours || p.sessions || 0), 0);
      const used = data.lessons.filter(l =>
        countsForCredits(l) && (
          (l.credit_source && Object.values(l.credit_source).includes(s.id)) ||
          (!l.credit_source && l.student_ids?.includes(s.id))
        )
      ).reduce((a, l) => a + (l.duration ? l.duration / 60 : 1), 0);
      const sponsors = (s.payer_ids || []).map(pid => data.students.find(st => st.id === pid)?.name).filter(Boolean).join("; ");
      return {
        Name: s.name || "",
        Type: typeLabel(s.type),
        Email: s.email || "",
        Phone: s.phone || "",
        "Account holder": sponsors,
        "Hours purchased": bought,
        "Hours used": Math.round(used * 100) / 100,
        "Hours remaining": Math.round((bought - used + (s.credit_adjustment || 0)) * 100) / 100,
        Notes: s.notes || "",
      };
    });
    const csv = toCSV(rows, ["Name","Type","Email","Phone","Account holder","Hours purchased","Hours used","Hours remaining","Notes"]);
    const result = downloadCSV(`contacts-${today()}.csv`, csv);
    if (result) setCsvMsg("contacts");
  };

  const exportLessonsCSV = () => {
    const rows = data.lessons.map(l => {
      const names = (l.student_ids || []).map(id => data.students.find(s => s.id === id)?.name).filter(Boolean).join("; ");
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
        <ExportGroup label="People" hint="All people with hour balances" onExport={exportContactsCSV} />
        <ExportGroup label="Sessions" hint="Full session history" onExport={exportLessonsCSV} />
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
            style={{ ...styles.input, fontFamily: T.fontCode, fontSize: "11px", height: "160px", resize: "vertical" }} />
        </div>
      )}

      {showImport && (
        <div style={{ marginTop: "12px" }}>
          <div style={{ fontSize: "12px", color: T.textMuted, marginBottom: "6px" }}>Paste your backup JSON here:</div>
          <textarea value={importText} onChange={e => setImportText(e.target.value)}
            placeholder='{"users":[...],"students":[...],...}'
            style={{ ...styles.input, fontFamily: T.fontCode, fontSize: "11px", height: "120px", resize: "vertical" }} />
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

// ═══════════════════════════════════════════════
// ADMIN: NOTES
// ═══════════════════════════════════════════════
function AdminNotes({ data }) {
  const [filterStudent, setFilterStudent] = React.useState("all");

  const lessonsWithNotes = React.useMemo(() => {
    return [...data.lessons]
      .filter(l => l.notes && l.notes.trim())
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [data.lessons]);

  const students = React.useMemo(() => {
    const ids = new Set(lessonsWithNotes.flatMap(l => l.student_ids || []));
    return data.students.filter(s => ids.has(s.id)).sort((a, b) => a.name.localeCompare(b.name));
  }, [lessonsWithNotes, data.students]);

  const filtered = filterStudent === "all" ? lessonsWithNotes
    : lessonsWithNotes.filter(l => (l.student_ids || []).includes(filterStudent));

  const grouped = React.useMemo(() => {
    if (filterStudent !== "all") return null;
    const groups = {};
    filtered.forEach(l => {
      const ids = l.student_ids?.length ? l.student_ids : ["__none__"];
      const key = ids.sort().join(",");
      if (!groups[key]) groups[key] = { ids, lessons: [] };
      groups[key].lessons.push(l);
    });
    return Object.values(groups).sort((a, b) => {
      const nameA = a.ids.map(id => data.students.find(s => s.id === id)?.name || "").join(",");
      const nameB = b.ids.map(id => data.students.find(s => s.id === id)?.name || "").join(",");
      return nameA.localeCompare(nameB);
    });
  }, [filtered, filterStudent, data.students]);

  return (
    <div style={{ animation: "fadeIn 0.2s ease", maxWidth: "700px" }}>
      <h2 style={{ fontSize: "22px", fontWeight: 700, margin: "0 0 6px", fontFamily: T.font }}>Session Notes</h2>
      <p style={{ fontSize: "13px", color: T.textMuted, margin: "0 0 16px", lineHeight: 1.5 }}>
        All notes from your sessions, organised by student. Filter to a specific person or scroll through everything.
      </p>

      {lessonsWithNotes.length === 0 ? (
        <EmptyState icon={Icons.notes} message="No session notes yet. Add notes when creating or editing a session." />
      ) : (
        <>
          <div style={{ marginBottom: "16px" }}>
            <Select value={filterStudent} onChange={e => setFilterStudent(e.target.value)} style={{ maxWidth: "260px" }}>
              <option value="all">All students</option>
              {students.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </div>

          {filterStudent !== "all" ? (
            <div style={styles.card}>
              {filtered.length === 0 ? (
                <p style={{ fontSize: "13px", color: T.textMuted }}>No notes for this student.</p>
              ) : filtered.map((l, i) => (
                <div key={l.id} style={{ padding: "12px 0", borderBottom: i < filtered.length - 1 ? `1px solid ${T.border}` : "none" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "8px", marginBottom: "4px" }}>
                    <span style={{ fontSize: "12px", fontWeight: 600, color: T.text }}>{l.title || l.type || "Session"}</span>
                    <span style={{ fontSize: "11px", color: T.textLight, flexShrink: 0 }}>{fmt(l.date)}</span>
                  </div>
                  <p style={{ fontSize: "13px", color: T.textMuted, lineHeight: 1.55, whiteSpace: "pre-wrap" }}>{l.notes}</p>
                </div>
              ))}
            </div>
          ) : (
            grouped.map((group, gi) => {
              const names = group.ids.map(id => data.students.find(s => s.id === id)?.name).filter(Boolean);
              if (!names.length) return null;
              return (
                <div key={gi} style={{ marginBottom: "16px" }}>
                  <div style={{ fontSize: "13px", fontWeight: 700, color: T.text, marginBottom: "6px", display: "flex", alignItems: "center", gap: "8px" }}>
                    {names.map((name, ni) => (
                      <span key={ni} style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                        <Avatar name={name} size={22} />
                        {name}
                      </span>
                    ))}
                  </div>
                  <div style={styles.card}>
                    {group.lessons.map((l, i) => (
                      <div key={l.id} style={{ padding: "10px 0", borderBottom: i < group.lessons.length - 1 ? `1px solid ${T.border}` : "none" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "8px", marginBottom: "4px" }}>
                          <span style={{ fontSize: "12px", fontWeight: 600, color: T.text }}>{l.title || l.type || "Session"}</span>
                          <span style={{ fontSize: "11px", color: T.textLight, flexShrink: 0 }}>{fmt(l.date)}</span>
                        </div>
                        <p style={{ fontSize: "13px", color: T.textMuted, lineHeight: 1.55, whiteSpace: "pre-wrap" }}>{l.notes}</p>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })
          )}
        </>
      )}
    </div>
  );
}

function AdminAudit({ data }) {
  const entries = [...(data.audit || [])].sort((a, b) => (b.at || "").localeCompare(a.at || ""));
  const actionLabel = {
    lesson_created: "Session created",
    lesson_deleted: "Session deleted",
    payment_created: "Payment recorded",
    payment_edited: "Payment edited",
    payment_deleted: "Payment deleted",
    contact_changed: "Contact updated",
    login: "Sign-in",
    student_registered: "Student registered",
    student_linked: "Student linked",
  };
  const actionColor = {
    lesson_created: T.accent,
    lesson_deleted: T.warn,
    payment_created: T.success,
    payment_edited: T.amber,
    payment_deleted: T.warn,
    contact_changed: T.accentB,
    login: T.textMuted,
    student_registered: T.accentB,
    student_linked: T.accentB,
  };

  return (
    <div style={{ animation: "fadeIn 0.2s ease", maxWidth: "700px" }}>
      <h2 style={{ fontSize: "22px", fontWeight: 700, margin: "0 0 6px", fontFamily: T.font }}>Activity log</h2>
      <p style={{ fontSize: "13px", color: T.textMuted, margin: "0 0 16px", lineHeight: 1.5 }}>
        A running record of actions taken in your account — sessions created or deleted, payments recorded or edited, and contact updates.
        Use this to review recent changes or spot anything unexpected.
      </p>
      {entries.length === 0
        ? <EmptyState icon={Icons.audit} message="No activity recorded yet. Actions will appear here as you use the app." />
        : (
          <div style={styles.card}>
            {entries.slice(0, 100).map((e, i) => (
              <div key={e.id} style={{ display: "flex", gap: "12px", padding: "10px 0", borderBottom: i < entries.length - 1 ? `1px solid ${T.border}` : "none", alignItems: "flex-start" }}>
                <div style={{ width: "8px", height: "8px", borderRadius: "50%", background: actionColor[e.action] || T.textMuted, flexShrink: 0, marginTop: "5px" }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: "13px", fontWeight: 600, color: actionColor[e.action] || T.text }}>
                    {actionLabel[e.action] || e.action}
                  </div>
                  <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "2px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.detail}</div>
                  {e.teacher_id && (() => { const owner = (data.users || []).find(u => u.id === e.teacher_id); return owner ? <div style={{ fontSize: "11px", color: T.textLight, marginTop: "2px" }}>by {owner.name}</div> : null; })()}
                </div>
                <div style={{ fontSize: "11px", color: T.textLight, flexShrink: 0, textAlign: "right" }}>
                  <div>{new Date(e.at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</div>
                  <div>{new Date(e.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</div>
                </div>
              </div>
            ))}
            {entries.length > 100 && <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "8px" }}>Showing most recent 100 entries.</div>}
          </div>
        )
      }
    </div>
  );
}

// ─── Admin: Platform ───
function AdminPlatform({ user }) {
  const [teachers, setTeachers] = React.useState([]);
  const [loading, setLoading] = React.useState(true);
  const [drillData, setDrillData] = React.useState(null);   // null | { type, rows }
  const [drillLoading, setDrillLoading] = React.useState(false);
  const [editing, setEditing] = React.useState(null);
  const [form, setForm] = React.useState({});
  const [busy, setBusy] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(null);
  const [showArchived, setShowArchived] = React.useState(false);
  const [error, setError] = React.useState("");
  const [logs, setLogs] = React.useState([]);
  const [logsOpen, setLogsOpen] = React.useState(false);
  const [logsLoading, setLogsLoading] = React.useState(false);
  const [logsError, setLogsError] = React.useState("");
  const logsRef = React.useRef(null);
  const [studentEditing, setStudentEditing] = React.useState(null);
  const [studentForm, setStudentForm] = React.useState({});

  const load = async () => {
    setLoading(true);
    try { setTeachers(await api.get("/platform/teachers")); }
    catch (e) { setError(e.message); }
    setLoading(false);
  };

  const loadLogs = async () => {
    if (logsOpen) { setLogsOpen(false); return; }
    setDrillData(null);
    setLogsOpen(true);
    setLogsLoading(true);
    setLogsError("");
    try { setLogs(await api.get("/platform/audit")); }
    catch (e) { setLogsError(e.message); }
    setLogsLoading(false);
  };

  React.useEffect(() => { load(); }, []);

  const openDrill = async (type) => {
    setLogsOpen(false);
    if (drillData?.type === type) { setDrillData(null); return; } // toggle off
    // teachers + revenue use already-loaded data — no fetch needed
    if (type === "teachers") { setDrillData(null); return; }
    if (type === "revenue") { setDrillData({ type: "revenue", rows: [] }); return; }
    setDrillLoading(true); setDrillData({ type, rows: [] });
    try {
      const rows = await api.get(`/platform/${type}`);
      setDrillData({ type, rows });
    } catch (e) { setError(e.message); setDrillData(null); }
    setDrillLoading(false);
  };

  const openEdit = (t) => { setEditing(t); setForm({ name: t.name, email: t.email, role: t.role, password: "" }); setError(""); };

  const saveEdit = async () => {
    setBusy(true); setError("");
    try {
      const patch = { name: form.name, email: form.email, role: form.role };
      if (form.password) patch.password = form.password;
      await api.patch(`/platform/teachers/${editing.id}`, patch);
      setEditing(null); await load();
    } catch (e) { setError(e.message); }
    setBusy(false);
  };

  const doArchive = async (t) => {
    setBusy(true);
    try { await api.post(`/platform/teachers/${t.id}/archive`, {}); await load(); }
    catch (e) { setError(e.message); }
    setBusy(false);
  };

  const doRestore = async (t) => {
    setBusy(true);
    try { await api.post(`/platform/teachers/${t.id}/restore`, {}); await load(); }
    catch (e) { setError(e.message); }
    setBusy(false);
  };

  const doDelete = async (id) => {
    setBusy(true);
    try { await api.del(`/platform/teachers/${id}`); setConfirmDelete(null); await load(); }
    catch (e) { setError(e.message); }
    setBusy(false);
  };

  const openStudentEdit = (s) => { setStudentEditing(s); setStudentForm({ name: s.name, email: s.email || "", password: "" }); setError(""); };

  const saveStudentEdit = async () => {
    setBusy(true); setError("");
    try {
      const patch = { name: studentForm.name, email: studentForm.email };
      if (studentForm.password) patch.password = studentForm.password;
      await api.patch(`/platform/students/${studentEditing.id}`, patch);
      setStudentEditing(null);
      // Refresh student drill-down
      setDrillLoading(true);
      try { setDrillData({ type: "students", rows: await api.get("/platform/students") }); } catch {}
      setDrillLoading(false);
    } catch (e) { setError(e.message); }
    setBusy(false);
  };

  const roleColor = (r) => r === "admin" ? "#7C3AED" : r === "teacher" ? T.accentB : T.textMuted;
  const roleBg   = (r) => r === "admin" ? "#EDE9FE" : r === "teacher" ? T.accentBLight : T.bg;
  const roleLabel = (r) => r === "admin" ? "Admin" : r === "teacher" ? "Teacher" : "Student";

  const activeTeachers   = teachers.filter(t => !t.archived);
  const archivedTeachers = teachers.filter(t => t.archived);

  const totalStudents = activeTeachers.reduce((s, t) => s + (t.student_count || 0), 0);
  const totalLessons  = activeTeachers.reduce((s, t) => s + (t.lesson_count || 0), 0);
  const totalRevenue  = activeTeachers.reduce((s, t) => s + (t.total_revenue || 0), 0);
  const currencies    = [...new Set(activeTeachers.map(t => t.currency).filter(Boolean))];
  const mixedCurrency = currencies.length > 1;
  const revenueDisplay = mixedCurrency ? "Mixed" : currency(totalRevenue);

  const stats = [
    { key: "teachers", label: "Teachers",  value: activeTeachers.length, icon: Icons.shield,   color: "#7C3AED", bg: "#EDE9FE" },
    { key: "students", label: "Students",  value: totalStudents,     icon: Icons.users,    color: T.accent,  bg: T.accentLight },
    { key: "lessons",  label: "Sessions",   value: totalLessons,      icon: Icons.calendar, color: T.accentB, bg: T.accentBLight },
    { key: "revenue",  label: "Revenue",   value: revenueDisplay,    icon: Icons.revenue,  color: T.success, bg: T.successLight },
    { key: "logs",     label: "Logs",      value: "Activity",        icon: Icons.audit,    color: "#6B7280", bg: T.surface },
  ];

  return (
    <div>
      <div style={{ marginBottom: "24px" }}>
        <h2 style={{ fontSize: "22px", fontWeight: 800, color: T.text, margin: "0 0 4px", letterSpacing: "-0.4px" }}>Platform</h2>
        <div style={{ color: T.textMuted, fontSize: "14px" }}>Manage all teacher accounts across Bridging21 Studio. Click a card to drill in.</div>
      </div>

      {/* Clickable stat cards */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "16px", marginBottom: "28px" }}>
        {stats.map(s => {
          const active = (s.key === "logs" ? logsOpen : drillData?.type === s.key) || (s.key === "teachers" && !drillData && !logsOpen);
          return (
            <div key={s.key} onClick={() => s.key === "logs" ? loadLogs() : openDrill(s.key)} style={{
              ...styles.card, padding: "16px 20px", display: "flex", alignItems: "center", gap: "14px",
              cursor: "pointer", border: `1.5px solid ${active ? s.color : T.border}`,
              boxShadow: active ? `0 0 0 3px ${s.bg}` : T.shadowSm,
              transition: "all 0.15s",
            }}>
              <div style={{ width: "38px", height: "38px", borderRadius: "10px", background: s.bg, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={s.color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={s.icon} /></svg>
              </div>
              <div style={{ minWidth: 0, overflow: "hidden" }}>
                <div style={{ fontSize: "14px", fontWeight: 800, color: T.text, letterSpacing: "-0.2px", lineHeight: 1.2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{loading ? "—" : s.value}</div>
                <div style={{ fontSize: "11px", color: active ? s.color : T.textMuted, fontWeight: 700, marginTop: "2px" }}>{s.label}</div>
              </div>
            </div>
          );
        })}
      </div>

      {error && <div style={{ color: T.warn, fontSize: "13px", marginBottom: "12px" }}>{error}</div>}

      {/* Pending teacher approvals */}
      {!drillData && !logsOpen && (() => {
        const pending = teachers.filter(t => t.approved === false);
        if (!pending.length) return null;
        return (
          <div style={{ ...styles.card, marginBottom: "20px", borderLeft: `4px solid ${T.amber}` }}>
            <div style={{ fontSize: "12px", fontWeight: 700, color: T.amber, textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
              {pending.length} pending approval{pending.length !== 1 ? "s" : ""}
            </div>
            {pending.map(t => (
              <div key={t.id} style={{ display: "flex", alignItems: "center", gap: "12px", padding: "10px 0", borderBottom: `1px solid ${T.border}`, flexWrap: "wrap" }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: "13px", fontWeight: 600, color: T.text }}>{t.name}</div>
                  <div style={{ fontSize: "12px", color: T.textMuted }}>{t.email}</div>
                </div>
                <div style={{ display: "flex", gap: "6px" }}>
                  <button onClick={async () => {
                    try {
                      await api.request("POST", `/platform/teachers/${t.id}/approve`);
                      setTeachers(prev => prev.map(x => x.id === t.id ? { ...x, approved: true } : x));
                    } catch(e) { alert(e.message); }
                  }} style={{ ...styles.btnPrimary, fontSize: "12px", padding: "5px 12px" }}>
                    Approve
                  </button>
                  <button onClick={async () => {
                    if (!confirm(`Reject and delete ${t.name}'s account?`)) return;
                    try {
                      await api.request("POST", `/platform/teachers/${t.id}/reject`);
                      setTeachers(prev => prev.filter(x => x.id !== t.id));
                    } catch(e) { alert(e.message); }
                  }} style={{ ...styles.btnGhost, fontSize: "12px", padding: "5px 10px", color: T.warn }}>
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        );
      })()}

      {/* Teachers table (default view) */}
      {!drillData && !logsOpen && (
        loading ? <div style={{ color: T.textMuted, fontSize: "14px" }}>Loading…</div> : (
          <>
            <div style={styles.card}>
              {activeTeachers.map((t, i) => (
                <div key={t.id} style={{ display: "flex", alignItems: "center", gap: "12px", padding: "12px 16px", borderBottom: i < activeTeachers.length - 1 ? `1px solid ${T.border}` : "none", flexWrap: "wrap" }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                      <span style={{ fontWeight: 600, color: T.text, fontSize: "14px" }}>{t.name}</span>
                      {t.id === user.userId && <span style={{ fontSize: "10px", color: T.textMuted }}>(you)</span>}
                      <span style={{ fontSize: "11px", fontWeight: 700, padding: "1px 7px", borderRadius: "20px", background: roleBg(t.role), color: roleColor(t.role) }}>{roleLabel(t.role)}</span>
                      {t.approved === false && <span style={{ fontSize: "11px", fontWeight: 700, padding: "1px 7px", borderRadius: "20px", background: T.amberLight, color: T.amber }}>Pending</span>}
                    </div>
                    <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "2px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.email}</div>
                    <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "3px" }}>
                      <span>{t.student_count} student{t.student_count !== 1 ? "s" : ""}</span>
                      <span style={{ margin: "0 6px", opacity: 0.4 }}>·</span>
                      <span>{t.lesson_count} session{t.lesson_count !== 1 ? "s" : ""}</span>
                      <span style={{ margin: "0 6px", opacity: 0.4 }}>·</span>
                      <span style={{ color: T.success, fontWeight: 600 }}>{currency(t.total_revenue || 0)}</span>
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: "6px", flexShrink: 0 }}>
                    <button onClick={() => openEdit(t)} style={{ ...styles.btnGhost, fontSize: "12px", padding: "5px 12px" }}>
                      <Icon d={Icons.edit} size={13} /> Edit
                    </button>
                    {t.id !== user.userId && (
                      <button onClick={() => doArchive(t)} disabled={busy}
                        style={{ ...styles.btnGhost, fontSize: "12px", padding: "5px 10px", color: T.textMuted }}>
                        Archive
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {activeTeachers.length === 0 && (
                <div style={{ padding: "20px 16px", color: T.textMuted, fontSize: "13px" }}>No active teachers.</div>
              )}
            </div>

            {/* Archived teachers */}
            {archivedTeachers.length > 0 && (
              <div style={{ marginTop: "20px" }}>
                <button onClick={() => setShowArchived(v => !v)}
                  style={{ ...styles.btnGhost, fontSize: "13px", color: T.textMuted, marginBottom: "10px", padding: "4px 0" }}>
                  {showArchived ? "▾" : "▸"} {archivedTeachers.length} archived teacher{archivedTeachers.length !== 1 ? "s" : ""}
                </button>
                {showArchived && (
                  <div style={{ ...styles.card, opacity: 0.85, borderLeft: `3px solid ${T.border}` }}>
                    {archivedTeachers.map((t, i) => (
                      <div key={t.id} style={{ display: "flex", alignItems: "center", gap: "12px", padding: "12px 16px", borderBottom: i < archivedTeachers.length - 1 ? `1px solid ${T.border}` : "none", flexWrap: "wrap" }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                            <span style={{ fontWeight: 600, color: T.textMuted, fontSize: "14px" }}>{t.name}</span>
                            <span style={{ fontSize: "11px", fontWeight: 700, padding: "1px 7px", borderRadius: "20px", background: T.surfaceAlt, color: T.textMuted }}>Archived</span>
                          </div>
                          <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "2px" }}>{t.email}</div>
                          <div style={{ fontSize: "11px", color: T.textLight, marginTop: "3px" }}>
                            {t.student_count} student{t.student_count !== 1 ? "s" : ""} · {t.lesson_count} session{t.lesson_count !== 1 ? "s" : ""}
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: "6px", flexShrink: 0 }}>
                          <button onClick={() => doRestore(t)} disabled={busy}
                            style={{ ...styles.btnGhost, fontSize: "12px", padding: "5px 12px", color: T.success }}>
                            Restore
                          </button>
                          <button onClick={() => setConfirmDelete(t)}
                            style={{ ...styles.btnGhost, fontSize: "12px", padding: "5px 10px", color: T.warn }}>
                            <Icon d={Icons.trash} size={13} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )
      )}

      {/* Drill-down: Students */}
      {drillData?.type === "students" && (
        <div style={styles.card}>
          <div style={{ padding: "10px 16px", borderBottom: `1px solid ${T.border}`, fontWeight: 700, color: T.text, fontSize: "13px" }}>
            All Students {!drillLoading && `(${drillData.rows.length})`}
          </div>
          {drillLoading ? <div style={{ padding: "20px", color: T.textMuted, fontSize: "13px", minHeight: "220px", display: "flex", alignItems: "center" }}>Loading…</div> : (
            drillData.rows.map((s, i) => (
              <div key={s.id} style={{ display: "flex", alignItems: "center", gap: "10px", padding: "10px 16px", borderBottom: i < drillData.rows.length - 1 ? `1px solid ${T.border}` : "none", flexWrap: "wrap" }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <span style={{ fontWeight: 600, color: T.text, fontSize: "13px" }}>{s.name}</span>
                    <span style={{ fontSize: "11px", fontWeight: 700, color: s.active !== false ? T.success : T.textLight }}>{s.active !== false ? "Active" : "Inactive"}</span>
                  </div>
                  <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "2px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.email || "No email"}</div>
                  <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "2px" }}>
                    {s.type && <span style={{ marginRight: "8px" }}>{s.type}</span>}
                    <span style={{ fontWeight: 600, color: T.accentB }}>{s.teacher_name}</span>
                  </div>
                </div>
                <button onClick={() => openStudentEdit(s)} style={{ ...styles.btnGhost, fontSize: "12px", padding: "5px 12px", flexShrink: 0 }}>
                  <Icon d={Icons.edit} size={13} /> Edit
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {/* Drill-down: Sessions */}
      {drillData?.type === "lessons" && (
        <div style={styles.card}>
          <div style={{ padding: "10px 16px", borderBottom: `1px solid ${T.border}`, fontWeight: 700, color: T.text, fontSize: "13px" }}>
            All Sessions {!drillLoading && `(${drillData.rows.length})`}
          </div>
          {drillLoading ? <div style={{ padding: "20px", color: T.textMuted, fontSize: "13px", minHeight: "220px", display: "flex", alignItems: "center" }}>Loading…</div> : (
            drillData.rows.map((l, i) => (
              <div key={l.id} style={{ display: "flex", alignItems: "center", gap: "10px", padding: "10px 16px", borderBottom: i < drillData.rows.length - 1 ? `1px solid ${T.border}` : "none", flexWrap: "wrap" }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <span style={{ fontWeight: 600, color: T.text, fontSize: "13px" }}>{l.title || l.type || "Session"}</span>
                    <span style={{ fontSize: "11px", fontWeight: 700, padding: "1px 7px", borderRadius: "20px",
                      background: effectiveStatus(l) === "completed" ? T.successLight : effectiveStatus(l) === "cancelled" ? "#FEE2E2" : effectiveStatus(l) === "past" ? "#FEF3C7" : T.accentLight,
                      color: effectiveStatus(l) === "completed" ? T.success : effectiveStatus(l) === "cancelled" ? T.warn : effectiveStatus(l) === "past" ? "#D97706" : T.accent }}>
                      {effectiveStatus(l)}
                    </span>
                  </div>
                  <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "2px" }}>
                    <span>{l.date || "No date"}</span>
                    <span style={{ margin: "0 6px", opacity: 0.4 }}>·</span>
                    <span style={{ fontWeight: 600, color: T.accentB }}>{l.teacher_name}</span>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Drill-down: Revenue */}
      {drillData?.type === "revenue" && (
        <div style={styles.card}>
          <div style={{ padding: "10px 16px", borderBottom: `1px solid ${T.border}`, fontWeight: 700, color: T.text, fontSize: "13px", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span>Revenue by Teacher</span>
            {mixedCurrency && <span style={{ fontSize: "11px", fontWeight: 400, color: T.textMuted }}>Multiple currencies — totals not combined</span>}
          </div>
          {[...teachers].sort((a, b) => (b.total_revenue || 0) - (a.total_revenue || 0)).map((t, i) => {
            const sym = CURRENCIES.find(c => c.code === t.currency)?.symbol || t.currency || "$";
            const revenueStr = `${sym} ${(t.total_revenue || 0).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
            return (
              <div key={t.id} style={{ display: "flex", alignItems: "center", gap: "10px", padding: "10px 16px", borderBottom: i < teachers.length - 1 ? `1px solid ${T.border}` : "none" }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, color: T.text, fontSize: "13px" }}>
                    {t.name}{t.id === user.userId && <span style={{ marginLeft: "6px", fontSize: "10px", color: T.textMuted }}>(you)</span>}
                  </div>
                  <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "2px" }}>
                    {t.student_count} student{t.student_count !== 1 ? "s" : ""}
                    <span style={{ margin: "0 6px", opacity: 0.4 }}>·</span>
                    {t.lesson_count} session{t.lesson_count !== 1 ? "s" : ""}
                    {t.currency && <><span style={{ margin: "0 6px", opacity: 0.4 }}>·</span><span style={{ color: T.textMuted }}>{t.currency}</span></>}
                  </div>
                </div>
                <div style={{ fontWeight: 700, color: T.success, fontSize: "14px", flexShrink: 0 }}>{revenueStr}</div>
              </div>
            );
          })}
        </div>
      )}

      {/* Platform activity log */}
      {logsOpen && (
        <div ref={logsRef} style={{ ...styles.card, marginTop: "8px" }}>
          <div style={{ fontSize: "13px", fontWeight: 700, color: T.text, marginBottom: "14px" }}>Platform Activity Log</div>
          {logsLoading ? (
            <div style={{ display: "flex", alignItems: "center", gap: "10px", color: T.textMuted, fontSize: "13px" }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={T.textMuted} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ animation: "spin 1s linear infinite" }}><path d="M21 12a9 9 0 1 1-6.219-8.56" /></svg>
              Loading activity log…
            </div>
          ) : logsError ? (
            <div style={{ color: T.warn, fontSize: "13px" }}>Failed to load logs: {logsError}</div>
          ) : logs.length === 0 ? (
            <div style={{ color: T.textMuted, fontSize: "13px" }}>No activity recorded yet. Logins and registrations will appear here going forward.</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "1px" }}>
              {logs.map((l, i) => {
                const actionColor = l.action?.includes("approved") ? T.success
                  : l.action?.includes("rejected") ? T.warn
                  : l.action?.includes("registered") ? T.accentB
                  : T.textMuted;
                const actionIcon = l.action?.includes("approved") ? "✓"
                  : l.action?.includes("rejected") ? "✕"
                  : l.action?.includes("registered") ? "★"
                  : l.action?.includes("login") ? "→"
                  : "·";
                return (
                  <div key={l.id || i} style={{ display: "flex", alignItems: "flex-start", gap: "10px", padding: "8px 0", borderBottom: i < logs.length - 1 ? `1px solid ${T.border}` : "none" }}>
                    <span style={{ fontSize: "12px", fontWeight: 700, color: actionColor, width: "14px", flexShrink: 0, marginTop: "1px" }}>{actionIcon}</span>
                    <div style={{ flex: 1, minWidth: 0, fontSize: "13px", color: T.text }}>
                      {l.detail}
                      {(() => {
                        if (l.actor_name) {
                          const isStudent = l.actor_role === "client";
                          const teacherOwner = isStudent ? teachers.find(t => t.id === l.teacher_id) : null;
                          const label = isStudent && teacherOwner
                            ? `by ${l.actor_name} — ${teacherOwner.name}'s student`
                            : `by ${l.actor_name}`;
                          return <span style={{ fontSize: "11px", color: T.textLight, marginLeft: "6px" }}>{label}</span>;
                        }
                        return null;
                      })()}
                    </div>
                    <span style={{ fontSize: "11px", color: T.textMuted, whiteSpace: "nowrap", flexShrink: 0 }}>
                      {l.at ? new Date(l.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) : "—"}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Edit modal */}
      <Modal open={!!editing} onClose={() => setEditing(null)} title={`Edit — ${editing?.name}`}>
        <Field label="Name"><Input value={form.name || ""} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} /></Field>
        <Field label="Email"><Input value={form.email || ""} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} /></Field>
        <Field label="Role">
          <select value={form.role || "teacher"} onChange={e => setForm(f => ({ ...f, role: e.target.value }))} style={{ ...styles.input, cursor: "pointer" }}>
            <option value="teacher">Teacher</option>
            <option value="admin">Admin</option>
          </select>
        </Field>
        <Field label="New password (leave blank to keep current)">
          <Input type="password" value={form.password || ""} onChange={e => setForm(f => ({ ...f, password: e.target.value }))} placeholder="••••••••" />
        </Field>
        {error && <div style={{ color: T.warn, fontSize: "13px", marginBottom: "12px" }}>{error}</div>}
        <div style={{ display: "flex", gap: "10px", justifyContent: "flex-end" }}>
          <button onClick={() => setEditing(null)} style={styles.btnSecondary}>Cancel</button>
          <button onClick={saveEdit} disabled={busy} style={styles.btnPrimary}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </Modal>

      {/* Student edit modal */}
      <Modal open={!!studentEditing} onClose={() => setStudentEditing(null)} title={`Edit student — ${studentEditing?.name}`}>
        <Field label="Name"><Input value={studentForm.name || ""} onChange={e => setStudentForm(f => ({ ...f, name: e.target.value }))} /></Field>
        <Field label="Email"><Input value={studentForm.email || ""} onChange={e => setStudentForm(f => ({ ...f, email: e.target.value }))} /></Field>
        <Field label="New password (leave blank to keep current)">
          <Input type="password" value={studentForm.password || ""} onChange={e => setStudentForm(f => ({ ...f, password: e.target.value }))} placeholder="••••••••" />
        </Field>
        <div style={{ fontSize: "12px", color: T.textMuted, marginBottom: "12px" }}>
          Teacher: <strong>{studentEditing?.teacher_name}</strong>
        </div>
        {error && <div style={{ color: T.warn, fontSize: "13px", marginBottom: "12px" }}>{error}</div>}
        <div style={{ display: "flex", gap: "10px", justifyContent: "flex-end" }}>
          <button onClick={() => setStudentEditing(null)} style={styles.btnSecondary}>Cancel</button>
          <button onClick={saveStudentEdit} disabled={busy} style={styles.btnPrimary}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </Modal>

      {/* Delete confirm modal */}
      <Modal open={!!confirmDelete} onClose={() => setConfirmDelete(null)} title="Permanently delete teacher?">
        <div style={{ color: T.text, fontSize: "14px", lineHeight: 1.6, marginBottom: "20px" }}>
          This will permanently delete <strong>{confirmDelete?.name}</strong> and all their data — students, sessions, packages, and payments. This cannot be undone. Restore them instead if you're not sure.
        </div>
        <div style={{ display: "flex", gap: "10px", justifyContent: "flex-end" }}>
          <button onClick={() => { doRestore(confirmDelete); setConfirmDelete(null); }} style={styles.btnSecondary}>Restore instead</button>
          <button onClick={() => doDelete(confirmDelete.id)} disabled={busy} style={{ ...styles.btnPrimary, background: T.warn, boxShadow: "none" }}>
            {busy ? "Deleting…" : "Delete permanently"}
          </button>
        </div>
      </Modal>
    </div>
  );
}

// ═══════════════════════════════════════════════
// ADMIN: INVOICES
// ═══════════════════════════════════════════════

function generateInvoiceHTML({ invoice, student, lineItems, sessionLog, settings }) {
  const businessName = settings.invoice_business_name || settings.teacher_name || "Bridging21 Studio";
  const businessAddress = settings.invoice_business_address || "";
  const taxNumber = settings.invoice_tax_number || "";
  const bankDetails = settings.invoice_bank_details || "";
  const footerNotes = settings.invoice_footer_notes || "";
  const accent = settings.invoice_accent_colour || "#0EA5E9";
  const logo = settings.invoice_logo || null;
  const taxRate = parseFloat(settings.invoice_tax_rate || "0");
  const taxInclusive = settings.invoice_tax_inclusive === "true";
  const vatApplicable = student?.vat_applicable && taxRate > 0;

  const fmtAmt = (n) => `${_currencySymbol} ${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const fmtD = (d) => d ? new Date(d + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : "—";

  const lineItemsHTML = lineItems.map(li => `
    <tr>
      <td style="padding:10px 12px;border-bottom:1px solid #eee;">
        <div style="font-weight:500;font-size:14px;">${escHtml(li.description)}</div>
        ${li.invoiceNotes ? `<div style="font-size:12px;color:#888;margin-top:2px;">${escHtml(li.invoiceNotes)}</div>` : ""}
      </td>
      <td style="padding:10px 12px;border-bottom:1px solid #eee;text-align:right;font-size:14px;white-space:nowrap;">${fmtAmt(li.amount)}</td>
    </tr>`).join("");

  const taxHTML = vatApplicable ? `
    <tr>
      <td style="padding:8px 12px;text-align:right;font-size:13px;color:#666;">Subtotal</td>
      <td style="padding:8px 12px;text-align:right;font-size:13px;color:#666;white-space:nowrap;">${fmtAmt(invoice.subtotal)}</td>
    </tr>
    <tr>
      <td style="padding:8px 12px;text-align:right;font-size:13px;color:#666;">${taxInclusive ? "VAT included" : `VAT (${taxRate}%)`}</td>
      <td style="padding:8px 12px;text-align:right;font-size:13px;color:#666;white-space:nowrap;">${fmtAmt(invoice.tax_amount)}</td>
    </tr>` : "";

  const sessionLogHTML = sessionLog && sessionLog.length > 0 ? `
    <div style="margin-top:32px;">
      <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;color:#888;margin-bottom:8px;">Sessions completed — for reference only</div>
      <table style="width:100%;border-collapse:collapse;border:1px solid #eee;">
        <thead><tr style="background:#f8f8f8;">
          <th style="padding:8px 12px;text-align:left;font-size:12px;color:#666;font-weight:600;">Date</th>
          <th style="padding:8px 12px;text-align:left;font-size:12px;color:#666;font-weight:600;">Session</th>
          <th style="padding:8px 12px;text-align:right;font-size:12px;color:#666;font-weight:600;">Duration</th>
        </tr></thead>
        <tbody>${sessionLog.map(l => `<tr>
          <td style="padding:8px 12px;border-bottom:1px solid #eee;font-size:13px;">${escHtml(fmtD(l.date))}</td>
          <td style="padding:8px 12px;border-bottom:1px solid #eee;font-size:13px;">${escHtml(l.title || l.type || "Session")}</td>
          <td style="padding:8px 12px;border-bottom:1px solid #eee;font-size:13px;text-align:right;">${escHtml(fmtHours(l.duration ? l.duration / 60 : (l.hours || 0)))}</td>
        </tr>`).join("")}</tbody>
      </table>
    </div>` : "";

  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Invoice ${escHtml(invoice.invoice_number)}</title>
<style>*{box-sizing:border-box;margin:0;padding:0}body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#111;background:#fff}
@media print{.no-print{display:none!important}@page{margin:20mm}body{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
.page{max-width:800px;margin:0 auto;padding:40px;position:relative}
.btn{display:inline-block;padding:10px 20px;background:${accent};color:#fff;border:none;border-radius:6px;font-size:14px;cursor:pointer;font-family:inherit}
</style></head><body>
<div class="page">
  <div class="no-print" style="margin-bottom:24px;display:flex;gap:10px;">
    <button class="btn" onclick="window.print()">Print / Save as PDF</button>
    <button onclick="window.close()" style="padding:10px 20px;background:#f4f4f4;border:1px solid #ddd;border-radius:6px;font-size:14px;cursor:pointer;font-family:inherit;">Close</button>
  </div>
  ${invoice.status === "paid" ? `<div style="position:fixed;top:50%;left:50%;transform:translate(-50%,-50%) rotate(-35deg);font-size:80px;font-weight:900;color:rgba(0,180,0,0.1);pointer-events:none;font-family:Arial;letter-spacing:8px;">PAID</div>` : ""}
  <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:32px;">
    <div>
      ${logo ? `<img src="${logo}" alt="Logo" style="max-height:64px;max-width:180px;object-fit:contain;margin-bottom:8px;display:block;">` : ""}
      <div style="font-size:20px;font-weight:700;">${escHtml(businessName)}</div>
      ${businessAddress ? `<div style="font-size:13px;color:#666;margin-top:4px;white-space:pre-wrap;">${escHtml(businessAddress)}</div>` : ""}
      ${taxNumber ? `<div style="font-size:12px;color:#888;margin-top:4px;">Tax/VAT No: ${escHtml(taxNumber)}</div>` : ""}
    </div>
    <div style="text-align:right;">
      <div style="font-size:28px;font-weight:800;color:${accent};letter-spacing:-0.5px;">INVOICE</div>
      <div style="font-size:16px;font-weight:600;margin-top:4px;">${escHtml(invoice.invoice_number)}</div>
      <div style="margin-top:8px;">
        ${(invoice.paid || invoice.status === "paid")
          ? `<span style="display:inline-block;background:#dcfce7;color:#166534;font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;padding:4px 12px;border-radius:999px;border:1.5px solid #86efac;">Paid</span>`
          : `<span style="display:inline-block;background:#fff7ed;color:#9a3412;font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;padding:4px 12px;border-radius:999px;border:1.5px solid #fdba74;">Outstanding</span>`
        }
      </div>
    </div>
  </div>
  <div style="height:3px;background:${accent};border-radius:2px;margin-bottom:24px;"></div>
  <div style="display:flex;gap:32px;margin-bottom:32px;flex-wrap:wrap;">
    <div>
      <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;color:#888;margin-bottom:4px;">Bill to</div>
      <div style="font-weight:600;font-size:14px;">${escHtml(student?.name || "")}</div>
      ${student?.company_name ? `<div style="font-size:13px;color:#555;">${escHtml(student.company_name)}</div>` : ""}
      ${student?.client_tax_number ? `<div style="font-size:12px;color:#888;">Tax No: ${escHtml(student.client_tax_number)}</div>` : ""}
      ${student?.billing_address ? `<div style="font-size:12px;color:#666;margin-top:2px;white-space:pre-wrap;">${escHtml(student.billing_address)}</div>` : ""}
    </div>
    <div style="margin-left:auto;text-align:right;">
      <table style="border-collapse:collapse;font-size:13px;">
        <tr><td style="padding:3px 12px 3px 0;color:#888;">Invoice date</td><td style="padding:3px 0;font-weight:500;">${fmtD(invoice.issued_at)}</td></tr>
        ${invoice.due_date ? `<tr><td style="padding:3px 12px 3px 0;color:#888;">Due date</td><td style="padding:3px 0;font-weight:500;">${fmtD(invoice.due_date)}</td></tr>` : ""}
        <tr><td style="padding:3px 12px 3px 0;color:#888;">Period</td><td style="padding:3px 0;font-weight:500;">${fmtD(invoice.period_start)} – ${fmtD(invoice.period_end)}</td></tr>
      </table>
    </div>
  </div>
  <table style="width:100%;border-collapse:collapse;border:1px solid #eee;">
    <thead><tr style="background:${accent};color:#fff;">
      <th style="padding:10px 12px;text-align:left;font-size:13px;font-weight:600;">Description</th>
      <th style="padding:10px 12px;text-align:right;font-size:13px;font-weight:600;">Amount</th>
    </tr></thead>
    <tbody>${lineItemsHTML}</tbody>
    <tfoot>
      ${taxHTML}
      <tr>
        <td style="padding:12px;text-align:right;font-size:15px;font-weight:700;border-top:2px solid ${accent};">Total</td>
        <td style="padding:12px;text-align:right;font-size:15px;font-weight:700;border-top:2px solid ${accent};white-space:nowrap;color:${accent};">${fmtAmt(invoice.total)}</td>
      </tr>
    </tfoot>
  </table>
  ${bankDetails ? `<div style="margin-top:24px;padding:16px;background:#f8f8f8;border-radius:6px;"><div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.05em;color:#888;margin-bottom:8px;">Payment details</div><div style="font-size:13px;color:#444;white-space:pre-wrap;">${escHtml(bankDetails)}</div></div>` : ""}
  ${invoice.notes ? `<div style="margin-top:16px;font-size:13px;color:#666;font-style:italic;">${escHtml(invoice.notes)}</div>` : ""}
  ${sessionLogHTML}
  ${footerNotes ? `<div style="margin-top:32px;padding-top:16px;border-top:1px solid #eee;font-size:12px;color:#888;text-align:center;">${escHtml(footerNotes)}</div>` : ""}
</div></body></html>`;
}

function AdminInvoices({ data, save }) {
  const settings = data.settings || {};
  const invoices = data.invoices || [];
  const taxRate = parseFloat(settings.invoice_tax_rate || "0");
  const taxInclusive = settings.invoice_tax_inclusive === "true";
  const prefix = settings.invoice_prefix || "INV";
  const nextNum = parseInt(settings.invoice_next_number || "1", 10);

  const [showGen, setShowGen] = useState(false);
  const [editingInvoice, setEditingInvoice] = useState(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const emptyGen = { studentId: "", periodType: "month", periodMonth: new Date().toISOString().slice(0, 7), periodStart: "", periodEnd: "", dueDate: "", includeSessionLog: false, notes: "", status: "issued", paid: true };
  const [gen, setGen] = useState(emptyGen);
  const upd = (k, v) => setGen(g => ({ ...g, [k]: v }));

  const closeModal = () => { setShowGen(false); setEditingInvoice(null); setGen(emptyGen); };

  const openEdit = (inv) => {
    const [y, m] = inv.period_start.split("-").map(Number);
    const lastDay = new Date(y, m, 0).toISOString().slice(0, 10);
    const isMonth = inv.period_start === `${inv.period_start.slice(0, 7)}-01` && inv.period_end === lastDay;
    setGen({
      studentId: inv.student_id,
      periodType: isMonth ? "month" : "custom",
      periodMonth: isMonth ? inv.period_start.slice(0, 7) : new Date().toISOString().slice(0, 7),
      periodStart: isMonth ? "" : inv.period_start,
      periodEnd: isMonth ? "" : inv.period_end,
      dueDate: inv.due_date || "",
      includeSessionLog: inv.include_session_log || false,
      notes: inv.notes || "",
      status: (inv.status === "paid" ? "issued" : inv.status) || "draft",
      paid: inv.paid || inv.status === "paid" || false,
    });
    setEditingInvoice(inv);
    setShowGen(true);
  };

  const student = data.students.find(s => s.id === gen.studentId) || null;
  const vatApplicable = !!(student?.vat_applicable && taxRate > 0);

  const getPeriodBounds = () => {
    if (gen.periodType === "month" && gen.periodMonth) {
      const [y, m] = gen.periodMonth.split("-").map(Number);
      return { start: `${gen.periodMonth}-01`, end: new Date(y, m, 0).toISOString().slice(0, 10) };
    }
    return { start: gen.periodStart, end: gen.periodEnd };
  };

  const getLineItems = () => {
    if (!gen.studentId) return [];
    const { start, end } = getPeriodBounds();
    if (!start || !end) return [];
    return data.purchases
      .filter(p => p.student_id === gen.studentId && (p.date || "") >= start && (p.date || "") <= end)
      .map(p => {
        const pkg = data.packages.find(pk => pk.id === p.package_id);
        return { ...p, description: p.package_name || pkg?.name || "Package", invoiceNotes: pkg?.invoice_notes || "", amount: p.paid || 0 };
      });
  };

  const calcTotals = (items) => {
    const gross = items.reduce((s, li) => s + li.amount, 0);
    if (!vatApplicable) return { subtotal: gross, taxAmount: 0, total: gross };
    if (taxInclusive) {
      const tax = Math.round((gross - gross / (1 + taxRate / 100)) * 100) / 100;
      return { subtotal: Math.round((gross - tax) * 100) / 100, taxAmount: tax, total: gross };
    }
    const tax = Math.round(gross * (taxRate / 100) * 100) / 100;
    return { subtotal: gross, taxAmount: tax, total: Math.round((gross + tax) * 100) / 100 };
  };

  const getSessionLog = (studentId, start, end) => {
    if (!studentId || !start || !end) return [];
    return data.lessons.filter(l => {
      const d = (l.date || "").slice(0, 10);
      if (d < start || d > end) return false;
      const st = effectiveStatus(l);
      if (st !== "completed" && st !== "past") return false;
      return (l.student_ids || []).includes(studentId) || l.bill_to === studentId;
    });
  };

  const lineItems = getLineItems();
  const { subtotal, taxAmount, total } = calcTotals(lineItems);
  const { start: pStart, end: pEnd } = getPeriodBounds();
  const sessionLog = gen.includeSessionLog ? getSessionLog(gen.studentId, pStart, pEnd) : [];

  const openPrintWindow = (invoice, student, lineItems, sessionLog) => {
    const html = generateInvoiceHTML({ invoice, student, lineItems, sessionLog, settings });
    const win = window.open("", "_blank");
    if (!win) return alert("Please allow pop-ups to open the invoice PDF.");
    win.document.write(html);
    win.document.close();
    setTimeout(() => win.print(), 400);
  };

  const downloadEditPDF = () => {
    const { start, end } = getPeriodBounds();
    openPrintWindow({ ...editingInvoice, student_id: gen.studentId, period_start: start, period_end: end, due_date: gen.dueDate || null, notes: gen.notes || null, subtotal, tax_amount: taxAmount, total }, student, lineItems, sessionLog);
  };

  const createInvoice = async (withPDF = false) => {
    if (!gen.studentId) return alert("Please select a client.");
    const { start, end } = getPeriodBounds();
    if (!start || !end) return alert("Please select a period.");
    if (lineItems.length === 0) return alert("No payments found in this period for the selected client.");
    setSaving(true);
    try {
      const invoice = await api.post("/invoices", {
        student_id: gen.studentId,
        issued_at: today(),
        due_date: gen.dueDate || null,
        period_start: start,
        period_end: end,
        subtotal,
        tax_amount: taxAmount,
        total,
        status: gen.status,
        paid: gen.paid,
        include_session_log: gen.includeSessionLog,
        notes: gen.notes || null,
      });
      await save({ ...data });
      closeModal();
      if (withPDF) {
        const previewInv = { ...invoice, invoice_number: invoice.invoice_number || `${prefix}-${String(nextNum).padStart(4, "0")}` };
        openPrintWindow(previewInv, student, lineItems, sessionLog);
      }
    } catch (e) { alert(e.message); }
    setSaving(false);
  };

  const saveEdit = async () => {
    if (!gen.studentId) return alert("Please select a client.");
    const { start, end } = getPeriodBounds();
    if (!start || !end) return alert("Please select a period.");
    if (lineItems.length === 0) return alert("No payments found in this period for the selected client.");
    setSaving(true);
    try {
      await api.patch(`/invoices/${editingInvoice.id}`, {
        student_id: gen.studentId,
        due_date: gen.dueDate || null,
        period_start: start,
        period_end: end,
        subtotal,
        tax_amount: taxAmount,
        total,
        status: gen.status,
        paid: gen.paid,
        include_session_log: gen.includeSessionLog,
        notes: gen.notes || null,
      });
      await save({ ...data });
      closeModal();
    } catch (e) { alert(e.message); }
    setSaving(false);
  };

  const deleteInvoice = async (id) => {
    try {
      await api.del(`/invoices/${id}`);
      await save({ ...data });
      setConfirmDelete(null);
    } catch (e) { alert(e.message); }
  };

  const viewPDF = (inv) => {
    const s = data.students.find(st => st.id === inv.student_id) || null;
    const li = data.purchases
      .filter(p => p.student_id === inv.student_id && (p.date || "") >= inv.period_start && (p.date || "") <= inv.period_end)
      .map(p => {
        const pkg = data.packages.find(pk => pk.id === p.package_id);
        return { ...p, description: p.package_name || pkg?.name || "Package", invoiceNotes: pkg?.invoice_notes || "", amount: p.paid || 0 };
      });
    const sl = inv.include_session_log ? getSessionLog(inv.student_id, inv.period_start, inv.period_end) : [];
    openPrintWindow(inv, s, li, sl);
  };

  const updateStatus = async (inv, status, sentToClient) => {
    try {
      const patch = {};
      if (status !== undefined) patch.status = status;
      if (sentToClient !== undefined) patch.sent_to_client = sentToClient;
      await api.patch(`/invoices/${inv.id}`, patch);
      await save({ ...data });
    } catch (e) { alert(e.message); }
  };

  const statusBadge = (inv) => {
    const status = inv.status === "paid" ? "issued" : (inv.status || "draft"); // backward compat
    const isPaid = inv.paid || inv.status === "paid";
    const statusMap = { draft: [T.textMuted, T.surfaceAlt], issued: [T.accent, T.accentLight || "#E0F2FE"] };
    const [color, bg] = statusMap[status] || statusMap.draft;
    return (
      <span style={{ display: "inline-flex", gap: "4px", alignItems: "center" }}>
        <span style={{ ...styles.badge(color, bg), textTransform: "capitalize" }}>{status}</span>
        {isPaid && <span style={{ ...styles.badge(T.success, T.successLight) }}>Paid</span>}
      </span>
    );
  };

  const payers = data.students.filter(s => isPayingType(s.type) && s.active !== false);
  const hasProfile = !!(settings.invoice_business_name || settings.invoice_business_address);

  return (
    <div style={{ animation: "fadeIn 0.2s ease" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px", gap: "8px", flexWrap: "wrap" }}>
        <h2 style={{ fontSize: "22px", fontWeight: 700, margin: 0, fontFamily: T.font }}>Invoices</h2>
        <button onClick={() => setShowGen(true)} style={styles.btnPrimary}><Icon d={Icons.plus} size={15} /> New Invoice</button>
      </div>

      {!hasProfile && (
        <div style={{ background: "#FFF9EC", border: "1px solid #F5C842", borderRadius: T.radius, padding: "10px 14px", fontSize: "13px", color: "#7A5C00", marginBottom: "12px" }}>
          Tip: Add your business name and address in <strong>Settings → Invoice Profile</strong> so they appear on your invoices.
        </div>
      )}

      {invoices.length === 0
        ? <EmptyState icon={Icons.receipt} message="No invoices yet. Click + New Invoice to generate your first one." />
        : invoices.map(inv => {
          const clientName = data.students.find(s => s.id === inv.student_id)?.name || "Unknown";
          const periodLabel = `${fmt(inv.period_start)} – ${fmt(inv.period_end)}`;
          return (
            <ListCard key={inv.id}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "8px" }}>
                <div>
                  <div style={{ fontWeight: 700, fontSize: "15px" }}>{inv.invoice_number}</div>
                  <div style={{ fontSize: "13px", color: T.textMuted, marginTop: "2px" }}>{clientName} · {periodLabel}</div>
                </div>
                <div style={{ textAlign: "right", flexShrink: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: "15px", color: T.accent }}>{currency(inv.total)}</div>
                  <div style={{ marginTop: "4px" }}>{statusBadge(inv)}</div>
                </div>
              </div>
              <div style={{ display: "flex", gap: "6px", marginTop: "8px", paddingTop: "8px", borderTop: `1px solid ${T.border}`, flexWrap: "wrap" }}>
                <button onClick={() => viewPDF(inv)} style={{ ...styles.btnGhost, fontSize: "12px", padding: "4px 8px" }}>View PDF</button>
                <button onClick={() => openEdit(inv)} style={{ ...styles.btnGhost, fontSize: "12px", padding: "4px 8px" }}>Edit</button>
                <button onClick={() => updateStatus(inv, undefined, !inv.sent_to_client)}
                  style={{ ...styles.btnGhost, fontSize: "12px", padding: "4px 8px", color: inv.sent_to_client ? T.success : T.textMuted }}>
                  {inv.sent_to_client ? "✓ Sent to client" : "Send to client"}
                </button>
                <button onClick={() => setConfirmDelete(inv.id)} style={{ ...styles.btnGhost, fontSize: "12px", padding: "4px 8px", color: T.warn }}>Delete</button>
              </div>
            </ListCard>
          );
        })
      }

      {/* Delete confirm */}
      <Modal open={!!confirmDelete} onClose={() => setConfirmDelete(null)} title="Delete invoice?">
        <p style={{ fontSize: "13px", color: T.textMuted, margin: "0 0 16px" }}>This will permanently remove the invoice record. The underlying payment data is not affected.</p>
        <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
          <button onClick={() => setConfirmDelete(null)} style={styles.btnSecondary}>Cancel</button>
          <button onClick={() => deleteInvoice(confirmDelete)} style={{ ...styles.btnPrimary, background: T.warn }}>Delete</button>
        </div>
      </Modal>

      {/* Invoice generator / editor */}
      <Modal open={showGen} onClose={closeModal} title={editingInvoice ? `Edit ${editingInvoice.invoice_number}` : "New Invoice"}>
        <FormGrid>
          <Field label="Client">
            <Select value={gen.studentId} onChange={e => upd("studentId", e.target.value)}>
              <option value="">Select client…</option>
              {payers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
          <Field label="Period">
            <div style={{ display: "flex", gap: "8px", marginBottom: "6px" }}>
              {["month", "custom"].map(t => (
                <label key={t} style={{ display: "flex", alignItems: "center", gap: "5px", fontSize: "13px", cursor: "pointer" }}>
                  <input type="radio" name="periodType" value={t} checked={gen.periodType === t} onChange={() => upd("periodType", t)} style={{ accentColor: T.accent }} />
                  {t === "month" ? "Month" : "Custom range"}
                </label>
              ))}
            </div>
            {gen.periodType === "month"
              ? <Input type="month" value={gen.periodMonth} onChange={e => upd("periodMonth", e.target.value)} style={{ maxWidth: "200px" }} />
              : <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                  <Input type="date" value={gen.periodStart} onChange={e => upd("periodStart", e.target.value)} />
                  <span style={{ color: T.textMuted, fontSize: "13px" }}>to</span>
                  <Input type="date" value={gen.periodEnd} onChange={e => upd("periodEnd", e.target.value)} />
                </div>
            }
          </Field>
          <Field label="Due date (optional)">
            <Input type="date" value={gen.dueDate} onChange={e => upd("dueDate", e.target.value)} style={{ maxWidth: "200px" }} />
          </Field>
          <Field label="Notes (optional)">
            <textarea value={gen.notes} onChange={e => upd("notes", e.target.value)}
              placeholder="e.g. Thank you for your business"
              style={{ width: "100%", padding: "9px 12px", borderRadius: T.radius, border: `1px solid ${T.border}`, fontSize: "13px", fontFamily: T.font, resize: "vertical", minHeight: "60px", background: T.surface, color: T.text }} />
          </Field>
          <Field label="Status">
            <div style={{ display: "flex", gap: "16px", flexWrap: "wrap", marginBottom: "8px" }}>
              {[["draft","Draft"],["issued","Issued"]].map(([val, label]) => (
                <label key={val} style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "13px", cursor: "pointer" }}>
                  <input type="radio" name="invStatus" value={val} checked={gen.status === val} onChange={() => upd("status", val)} style={{ accentColor: T.accent }} />
                  {label}
                </label>
              ))}
            </div>
            <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", cursor: "pointer" }}>
              <input type="checkbox" checked={gen.paid} onChange={e => upd("paid", e.target.checked)} style={{ accentColor: T.success, width: "15px", height: "15px" }} />
              <span style={{ color: gen.paid ? T.success : T.text, fontWeight: gen.paid ? 600 : 400 }}>Paid</span>
            </label>
            {lineItems.length > 0 && gen.paid && (
              <div style={{ fontSize: "11px", color: T.success, marginTop: "5px" }}>
                ✓ All line items are received payments — marked as Paid
              </div>
            )}
          </Field>
          <Field label="">
            <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", cursor: "pointer" }}>
              <input type="checkbox" checked={gen.includeSessionLog} onChange={e => upd("includeSessionLog", e.target.checked)} style={{ accentColor: T.accent, width: "15px", height: "15px" }} />
              Include session log
            </label>
          </Field>
        </FormGrid>

        {/* Live preview */}
        {gen.studentId && pStart && pEnd && (
          <div style={{ marginTop: "4px", marginBottom: "16px", padding: "14px", background: T.surfaceAlt, borderRadius: T.radius, border: `1px solid ${T.border}` }}>
            <div style={{ fontSize: "12px", fontWeight: 600, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.04em", marginBottom: "10px" }}>Preview</div>
            {lineItems.length === 0
              ? <div style={{ fontSize: "13px", color: T.textMuted }}>No payments found in this period.</div>
              : <>
                {lineItems.map((li, i) => (
                  <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: "13px", padding: "4px 0", borderBottom: `1px solid ${T.border}` }}>
                    <span>{li.description}</span>
                    <span style={{ fontWeight: 600 }}>{currency(li.amount)}</span>
                  </div>
                ))}
                {vatApplicable && (
                  <>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", color: T.textMuted, padding: "4px 0" }}>
                      <span>Subtotal</span><span>{currency(subtotal)}</span>
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", color: T.textMuted, padding: "4px 0" }}>
                      <span>{taxInclusive ? "VAT included" : `VAT (${taxRate}%)`}</span><span>{currency(taxAmount)}</span>
                    </div>
                  </>
                )}
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "14px", fontWeight: 700, padding: "6px 0 0", borderTop: `2px solid ${T.accent}`, marginTop: "4px", color: T.accent }}>
                  <span>Total</span><span>{currency(total)}</span>
                </div>
                {gen.includeSessionLog && sessionLog.length > 0 && (
                  <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "8px" }}>{sessionLog.length} session{sessionLog.length !== 1 ? "s" : ""} will be included in the log.</div>
                )}
              </>
            }
          </div>
        )}

        <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", flexWrap: "wrap" }}>
          <button onClick={closeModal} style={styles.btnSecondary}>Cancel</button>
          {editingInvoice ? (
            <>
              <button onClick={downloadEditPDF} disabled={lineItems.length === 0} style={{ ...styles.btnSecondary, opacity: lineItems.length === 0 ? 0.4 : 1 }}>Download PDF</button>
              <button onClick={saveEdit} disabled={saving || lineItems.length === 0} style={{ ...styles.btnPrimary, opacity: (saving || lineItems.length === 0) ? 0.4 : 1 }}>
                {saving ? "Saving…" : "Save changes"}
              </button>
            </>
          ) : (
            <>
              <button onClick={() => createInvoice(true)} disabled={saving || lineItems.length === 0} style={{ ...styles.btnSecondary, opacity: (saving || lineItems.length === 0) ? 0.4 : 1 }}>
                {saving ? "Saving…" : "Save & Download PDF"}
              </button>
              <button onClick={() => createInvoice(false)} disabled={saving || lineItems.length === 0} style={{ ...styles.btnPrimary, opacity: (saving || lineItems.length === 0) ? 0.4 : 1 }}>
                {saving ? "Saving…" : "Save Invoice"}
              </button>
            </>
          )}
        </div>
      </Modal>
    </div>
  );
}

function AdminSettings({ data, save, user, setUser }) {
  const settings = data.settings || {};
  const [form, setForm] = useState({ currency: settings.currency || "AED", teacherName: settings.teacher_name || "", timeFormat: settings.time_format || "24h", timezone: settings.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone });
  const [saved, setSaved] = useState(false);
  const [profilePhoto, setProfilePhoto] = useState(user?.photo || null);
  const [profileColor, setProfileColor] = useState(user?.avatar_color || "cobalt");
  const [profileSaved, setProfileSaved] = useState(false);

  const [invoiceForm, setInvoiceForm] = useState({
    businessName: settings.invoice_business_name || settings.teacher_name || "",
    businessAddress: settings.invoice_business_address || "",
    taxNumber: settings.invoice_tax_number || "",
    taxRate: settings.invoice_tax_rate || "",
    taxInclusive: settings.invoice_tax_inclusive === "true",
    invoicePrefix: settings.invoice_prefix || "INV",
    invoiceNextNumber: settings.invoice_next_number || "1",
    bankDetails: settings.invoice_bank_details || "",
    footerNotes: settings.invoice_footer_notes || "",
    logo: settings.invoice_logo || null,
    accentColour: settings.invoice_accent_colour || "#0EA5E9",
  });
  const [invoiceDirty, setInvoiceDirty] = useState(false);
  const [invoiceSaved, setInvoiceSaved] = useState(false);

  const updateInvoiceForm = (updater) => {
    setInvoiceForm(updater);
    setInvoiceDirty(true);
    setInvoiceSaved(false);
  };
  const [logoProcessing, setLogoProcessing] = useState(false);
  const logoInputRef = React.useRef();

  const handleLogoUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLogoProcessing(true);
    try {
      const compressed = await compressPhoto(file, 400);
      updateInvoiceForm(f => ({ ...f, logo: compressed }));
    } catch(err) { alert("Logo upload failed: " + err.message); }
    finally { setLogoProcessing(false); if (logoInputRef.current) logoInputRef.current.value = ""; }
  };

  const saveInvoiceProfile = async () => {
    try {
      await api.patch("/settings", {
        invoice_business_name: invoiceForm.businessName,
        invoice_business_address: invoiceForm.businessAddress,
        invoice_tax_number: invoiceForm.taxNumber,
        invoice_tax_rate: invoiceForm.taxRate,
        invoice_tax_inclusive: String(invoiceForm.taxInclusive),
        invoice_prefix: invoiceForm.invoicePrefix || "INV",
        invoice_next_number: invoiceForm.invoiceNextNumber || "1",
        invoice_bank_details: invoiceForm.bankDetails,
        invoice_footer_notes: invoiceForm.footerNotes,
        invoice_logo: invoiceForm.logo || "",
        invoice_accent_colour: invoiceForm.accentColour || "#0EA5E9",
      });
      await save({...data});
      setInvoiceDirty(false);
      setInvoiceSaved(true);
      setTimeout(() => setInvoiceSaved(false), 3000);
    } catch(e) { alert(e.message); }
  };

  const isProfileDirty = profilePhoto !== (user?.photo || null) || profileColor !== (user?.avatar_color || "cobalt");

  const saveProfile = async () => {
    try {
      await api.patch("/auth/profile", { avatar_color: profileColor, photo: profilePhoto });
      setUser(u => ({ ...u, avatar_color: profileColor, photo: profilePhoto }));
      setProfileSaved(true);
      setTimeout(() => setProfileSaved(false), 2000);
    } catch(e) { alert(e.message); }
  };

  // Keep form in sync when data reloads
  React.useEffect(() => {
    setForm({ currency: data.settings?.currency || "AED", teacherName: data.settings?.teacher_name || "", timeFormat: data.settings?.time_format || "24h", timezone: data.settings?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone });
  }, [data.settings?.currency, data.settings?.teacher_name, data.settings?.time_format, data.settings?.timezone]);

  const isDirty = form.currency !== (data.settings?.currency || "AED") || form.teacherName !== (data.settings?.teacher_name || "") || form.timeFormat !== (data.settings?.time_format || "24h") || form.timezone !== (data.settings?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone);

  const saveSettings = async () => {
    setTimeFormat(form.timeFormat);
    try { await api.patch("/settings", { currency: form.currency, teacher_name: form.teacherName, time_format: form.timeFormat, timezone: form.timezone }); await save({...data}); } catch(e) { alert(e.message); }
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    <div style={{ animation: "fadeIn 0.2s ease" }}>
      <h2 style={{ fontSize: "22px", fontWeight: 400, margin: "0 0 20px", fontFamily: T.font }}>Settings</h2>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: "12px" }}>
        <div style={styles.card}>
          <h3 style={{ fontSize: "14px", fontWeight: 600, margin: "0 0 14px" }}>Profile photo</h3>
          <div style={{ display: "flex", alignItems: "center", gap: "16px", marginBottom: "14px" }}>
            <PhotoUpload name={user?.name || "?"} colorId={profileColor} photo={profilePhoto} size={64}
              onPhoto={p => setProfilePhoto(p)} />
            <div style={{ flex: 1 }}>
              <AvatarPicker value={profileColor} onChange={c => setProfileColor(c)} />
              {profilePhoto && <button onClick={() => setProfilePhoto(null)} style={{ ...styles.btnGhost, fontSize: "11px", color: T.warn, padding: "4px 0", marginTop: "6px" }}>✕ Remove photo</button>}
              <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "4px" }}>Click photo to upload. Colour shows if no photo.</div>
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <button onClick={saveProfile} disabled={!isProfileDirty} style={{ ...styles.btnPrimary, opacity: !isProfileDirty ? 0.4 : 1 }}>Save photo</button>
            {profileSaved && <span style={{ fontSize: "13px", color: T.accent }}>✓ Saved</span>}
          </div>
        </div>

        <div style={styles.card}>
          <h3 style={{ fontSize: "14px", fontWeight: 600, margin: "0 0 14px" }}>Teacher / Studio</h3>
          <Field label="Your name or studio name">
            <Input value={form.teacherName} onChange={e => setForm({ ...form, teacherName: e.target.value })} placeholder="e.g. Bonnie · Bridging21" />
          </Field>
        </div>

        <div style={styles.card}>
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

        <div style={styles.card}>
          <h3 style={{ fontSize: "14px", fontWeight: 600, margin: "0 0 4px" }}>Time format</h3>
          <p style={{ fontSize: "12px", color: T.textMuted, margin: "0 0 14px" }}>How session times are shown throughout the app.</p>
          <div style={{ display: "flex", gap: "8px" }}>
            {[{ value: "24h", label: "24-hour", example: "14:30" }, { value: "12h", label: "12-hour", example: "2:30 PM" }].map(opt => (
              <button key={opt.value} onClick={() => setForm({ ...form, timeFormat: opt.value })}
                style={{ ...styles.card, flex: 1, textAlign: "center", padding: "10px 8px", cursor: "pointer", border: `2px solid ${form.timeFormat === opt.value ? T.accent : T.border}`, background: form.timeFormat === opt.value ? T.accentLight : T.surface }}>
                <div style={{ fontWeight: 700, fontSize: "15px", color: form.timeFormat === opt.value ? T.accent : T.text }}>{opt.example}</div>
                <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "2px" }}>{opt.label}</div>
              </button>
            ))}
          </div>
        </div>

        <div style={styles.card}>
          <h3 style={{ fontSize: "14px", fontWeight: 600, margin: "0 0 4px" }}>Timezone</h3>
          <p style={{ fontSize: "12px", color: T.textMuted, margin: "0 0 14px" }}>Used for Google Calendar sync so sessions appear at the right time.</p>
          <Field label="Timezone">
            <Select value={form.timezone} onChange={e => setForm({ ...form, timezone: e.target.value })}>
              {TIMEZONES.map(tz => (
                <option key={tz.value} value={tz.value}>{tz.label}</option>
              ))}
              {!TIMEZONES.find(tz => tz.value === form.timezone) && (
                <option value={form.timezone}>{form.timezone}</option>
              )}
            </Select>
          </Field>
        </div>
      </div>

      <div style={{ marginTop: "16px", display: "flex", alignItems: "center", gap: "12px" }}>
        <button onClick={saveSettings} disabled={!isDirty} style={{ ...styles.btnPrimary, opacity: !isDirty ? 0.4 : 1 }}>Save settings</button>
        {saved && <span style={{ fontSize: "13px", color: T.accent }}>✓ Saved</span>}
      </div>

      {/* ── Invoice Profile ── */}
      <div style={{ marginTop: "28px" }}>
        <h3 style={{ fontSize: "16px", fontWeight: 700, margin: "0 0 4px", color: T.text }}>Invoice Profile</h3>
        <p style={{ fontSize: "13px", color: T.textMuted, margin: "0 0 16px" }}>This information appears on invoices you generate for clients. Fill in what applies to you — everything is optional.</p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: "12px" }}>

          {/* Business details */}
          <div style={styles.card}>
            <h3 style={{ fontSize: "14px", fontWeight: 600, margin: "0 0 14px" }}>Business details</h3>
            <Field label="Business / trading name">
              <Input value={invoiceForm.businessName} onChange={e => updateInvoiceForm(f => ({ ...f, businessName: e.target.value }))} placeholder="e.g. Bonnie's Language Studio" />
            </Field>
            <Field label="Business address">
              <Input value={invoiceForm.businessAddress} onChange={e => updateInvoiceForm(f => ({ ...f, businessAddress: e.target.value }))} placeholder="e.g. Dubai, UAE" />
            </Field>
            <Field label="Tax / VAT registration number">
              <Input value={invoiceForm.taxNumber} onChange={e => updateInvoiceForm(f => ({ ...f, taxNumber: e.target.value }))} placeholder="e.g. TRN 123456789" />
            </Field>
          </div>

          {/* Invoice numbering & tax */}
          <div style={styles.card}>
            <h3 style={{ fontSize: "14px", fontWeight: 600, margin: "0 0 14px" }}>Numbering & tax</h3>
            <Field label="Invoice number prefix">
              <Input value={invoiceForm.invoicePrefix} onChange={e => updateInvoiceForm(f => ({ ...f, invoicePrefix: e.target.value }))} placeholder="INV" />
              <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "4px" }}>e.g. "INV" produces INV-0001, INV-0002…</div>
            </Field>
            <Field label="Next invoice number">
              <Input type="number" min="1" step="1" value={invoiceForm.invoiceNextNumber} onChange={e => updateInvoiceForm(f => ({ ...f, invoiceNextNumber: e.target.value }))} placeholder="1" />
              <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "4px" }}>Auto-increments each time you issue an invoice.</div>
            </Field>
            <Field label="Tax / VAT rate (%)">
              <Input type="number" min="0" step="0.1" value={invoiceForm.taxRate} onChange={e => updateInvoiceForm(f => ({ ...f, taxRate: e.target.value }))} placeholder="e.g. 5" />
            </Field>
            <label style={{ display: "flex", alignItems: "flex-start", gap: "10px", fontSize: "13px", color: T.text, cursor: "pointer", marginBottom: "4px" }}>
              <input type="checkbox" checked={invoiceForm.taxInclusive} onChange={e => updateInvoiceForm(f => ({ ...f, taxInclusive: e.target.checked }))} style={{ accentColor: T.accent, width: "15px", height: "15px", marginTop: "2px", flexShrink: 0 }} />
              <div>
                <div style={{ fontWeight: 600 }}>Prices are tax-inclusive</div>
                <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "2px" }}>Checked: tax is backed out of the payment amount. Unchecked: tax is added on top.</div>
              </div>
            </label>
          </div>

          {/* Logo & Accent colour */}
          <div style={styles.card}>
            <h3 style={{ fontSize: "14px", fontWeight: 600, margin: "0 0 4px" }}>Logo &amp; colour</h3>
            <p style={{ fontSize: "12px", color: T.textMuted, margin: "0 0 14px" }}>Logo and accent colour appear on generated invoices.</p>
            <Field label="Accent colour">
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <input type="color" value={invoiceForm.accentColour} onChange={e => updateInvoiceForm(f => ({ ...f, accentColour: e.target.value }))}
                  style={{ width: "44px", height: "36px", padding: "2px", border: `1px solid ${T.border}`, borderRadius: T.radius, cursor: "pointer", background: "none" }} />
                <Input value={invoiceForm.accentColour} onChange={e => updateInvoiceForm(f => ({ ...f, accentColour: e.target.value }))}
                  placeholder="#0EA5E9" style={{ maxWidth: "110px", fontFamily: "monospace", fontSize: "13px" }} />
                <div style={{ width: "28px", height: "28px", borderRadius: "6px", background: invoiceForm.accentColour, border: `1px solid ${T.border}`, flexShrink: 0 }} />
              </div>
            </Field>
            <input ref={logoInputRef} type="file" accept="image/*" style={{ display: "none" }} onChange={handleLogoUpload} />
            <div onClick={() => logoInputRef.current?.click()} style={{ cursor: "pointer", width: "120px", height: "80px", borderRadius: "10px", border: `2px dashed ${T.border}`, display: "flex", alignItems: "center", justifyContent: "center", background: T.surfaceAlt, overflow: "hidden", marginBottom: "10px" }}>
              {logoProcessing
                ? <div style={{ width: "20px", height: "20px", border: `2px solid ${T.border}`, borderTop: `2px solid ${T.accent}`, borderRadius: "50%", animation: "spin 0.7s linear infinite" }} />
                : invoiceForm.logo
                  ? <img src={invoiceForm.logo} alt="Logo" style={{ width: "100%", height: "100%", objectFit: "contain", padding: "8px" }} />
                  : <div style={{ textAlign: "center", fontSize: "11px", color: T.textMuted, lineHeight: 1.4 }}>Click to<br/>upload logo</div>
              }
            </div>
            {invoiceForm.logo && <button onClick={() => updateInvoiceForm(f => ({ ...f, logo: null }))} style={{ ...styles.btnGhost, fontSize: "11px", color: T.warn, padding: "0" }}>✕ Remove logo</button>}
          </div>

          {/* Bank details */}
          <div style={styles.card}>
            <h3 style={{ fontSize: "14px", fontWeight: 600, margin: "0 0 4px" }}>Bank details</h3>
            <p style={{ fontSize: "12px", color: T.textMuted, margin: "0 0 14px" }}>Shown on invoices when you choose to include them — useful for clients paying by bank transfer.</p>
            <textarea value={invoiceForm.bankDetails} onChange={e => updateInvoiceForm(f => ({ ...f, bankDetails: e.target.value }))}
              placeholder={"Bank name: \nAccount name: \nIBAN: \nSWIFT/BIC: "}
              style={{ width: "100%", minHeight: "96px", fontFamily: T.font, fontSize: "13px", color: T.text, background: T.surfaceAlt, border: `1px solid ${T.border}`, borderRadius: T.radius, padding: "10px 12px", resize: "vertical", lineHeight: 1.6 }} />
          </div>

          {/* Footer notes */}
          <div style={styles.card}>
            <h3 style={{ fontSize: "14px", fontWeight: 600, margin: "0 0 4px" }}>Invoice footer</h3>
            <p style={{ fontSize: "12px", color: T.textMuted, margin: "0 0 14px" }}>Any standing text that appears at the bottom of every invoice, e.g. payment terms or a thank-you note.</p>
            <textarea value={invoiceForm.footerNotes} onChange={e => updateInvoiceForm(f => ({ ...f, footerNotes: e.target.value }))}
              placeholder="e.g. Payment is due within 14 days. Thank you for your business."
              style={{ width: "100%", minHeight: "80px", fontFamily: T.font, fontSize: "13px", color: T.text, background: T.surfaceAlt, border: `1px solid ${T.border}`, borderRadius: T.radius, padding: "10px 12px", resize: "vertical", lineHeight: 1.6 }} />
          </div>

        </div>
        <div style={{ marginTop: "16px", display: "flex", alignItems: "center", gap: "12px" }}>
          <button onClick={saveInvoiceProfile} disabled={!invoiceDirty} style={{ ...styles.btnPrimary, opacity: !invoiceDirty ? 0.4 : 1 }}>Save invoice profile</button>
          {invoiceSaved && <span style={{ fontSize: "13px", color: T.accent }}>✓ Changes saved</span>}
        </div>
      </div>

      {(user?.role === "teacher" || user?.role === "admin") && <InviteCodePanel setUser={setUser} />}
      <GoogleCalendarPanel />
      <CancellationPolicyPanel data={data} save={save} />
      <DataPanel data={data} save={save} />
    </div>
  );
}

function GoogleCalendarPanel() {
  const [status, setStatus] = useState(null);
  const [calendars, setCalendars] = useState(null);
  const [selectedCalId, setSelectedCalId] = useState(null);
  const [calSaving, setCalSaving] = useState(false);
  const [calSaved, setCalSaved] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState(null);
  const [flash, setFlash] = useState(null);

  const load = async () => {
    try {
      const s = await api.get("/auth/google/status");
      setStatus(s);
      setSelectedCalId(s.calendar_id || "primary");
      if (s.connected) {
        try {
          const cals = await api.get("/auth/google/calendars");
          setCalendars(cals);
        } catch { setCalendars([]); }
      }
      return s;
    } catch { setStatus({ connected: false }); return { connected: false }; }
  };

  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const wasConnected = !!params.get("google_connected");
    const wasError = !!params.get("google_error");
    if (wasConnected || wasError) window.history.replaceState({}, "", window.location.pathname);
    load().then(s => {
      if (wasConnected && s.connected) setFlash({ ok: true, msg: "Google Calendar connected! Choose which calendar to sync to below." });
      else if (wasConnected && !s.connected) setFlash({ ok: false, msg: "Connection failed — please try again." });
      else if (wasError) setFlash({ ok: false, msg: "Google Calendar connection failed. Please try again." });
    });
  }, []);

  const connect = () => {
    const token = api.token || localStorage.getItem("session_token") || "";
    window.location.href = `${API}/auth/google/connect?token=${encodeURIComponent(token)}`;
  };

  const disconnect = async () => {
    if (!confirm("Disconnect Google Calendar? Future sessions will no longer sync.")) return;
    setDisconnecting(true);
    try { await api.del("/auth/google/disconnect"); setStatus({ connected: false }); setCalendars(null); }
    catch (e) { alert(e.message); }
    setDisconnecting(false);
  };

  const syncAll = async () => {
    setSyncing(true);
    setSyncResult(null);
    try {
      const r = await api.post("/auth/google/sync-all");
      setSyncResult({ ok: true, msg: `Synced ${r.synced} upcoming session${r.synced === 1 ? "" : "s"} to Google Calendar.` });
    } catch (e) { setSyncResult({ ok: false, msg: e.message }); }
    setSyncing(false);
  };

  const saveCalendar = async () => {
    setCalSaving(true);
    try {
      await api.patch("/auth/google/calendar", { calendar_id: selectedCalId });
      setCalSaved(true);
      setTimeout(() => setCalSaved(false), 2000);
    } catch (e) { alert(e.message); }
    setCalSaving(false);
  };

  return (
    <div style={{ ...styles.card, marginTop: "20px" }}>
      <h3 style={{ fontSize: "14px", fontWeight: 600, margin: "0 0 4px" }}>Google Calendar</h3>
      <p style={{ fontSize: "12px", color: T.textMuted, margin: "0 0 6px" }}>
        Sessions created, edited, or deleted here are automatically sent to Google Calendar.
      </p>
      <p style={{ fontSize: "12px", color: T.textMuted, margin: "0 0 14px" }}>
        <strong>One-way sync only:</strong> changes made in Google Calendar are not reflected here.
      </p>
      {flash && (
        <div style={{ fontSize: "12px", color: flash.ok ? T.accent : T.warn, background: flash.ok ? T.accentLight : "#FEF3C7", border: `1px solid ${flash.ok ? "#99F6E4" : "#FDE68A"}`, borderRadius: "6px", padding: "8px 12px", marginBottom: "12px" }}>
          {flash.msg}
        </div>
      )}
      {status === null ? (
        <div style={{ fontSize: "12px", color: T.textMuted }}>Loading…</div>
      ) : status.connected ? (
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap", marginBottom: "14px" }}>
            <span style={{ fontSize: "13px", color: T.accent, fontWeight: 600 }}>✓ Connected to Google Calendar</span>
            <button onClick={disconnect} disabled={disconnecting} style={{ ...styles.btnGhost, fontSize: "12px", color: T.warn }}>
              {disconnecting ? "Disconnecting…" : "Disconnect"}
            </button>
          </div>
          {calendars === null ? (
            <div style={{ fontSize: "12px", color: T.textMuted }}>Loading calendars…</div>
          ) : calendars.length === 0 ? (
            <div style={{ fontSize: "12px", color: T.textMuted }}>No writable calendars found.</div>
          ) : (
            <div>
              <Field label="Sync sessions to">
                <Select value={selectedCalId || "primary"} onChange={e => setSelectedCalId(e.target.value)}>
                  {calendars.map(cal => (
                    <option key={cal.id} value={cal.id}>{cal.name}{cal.primary ? " (primary)" : ""}</option>
                  ))}
                </Select>
              </Field>
              <div style={{ display: "flex", alignItems: "center", gap: "10px", marginTop: "4px" }}>
                <button onClick={saveCalendar} disabled={calSaving || selectedCalId === status.calendar_id} style={{ ...styles.btnSecondary, fontSize: "12px", opacity: (calSaving || selectedCalId === status.calendar_id) ? 0.4 : 1 }}>
                  {calSaving ? "Saving…" : "Save"}
                </button>
                {calSaved && <span style={{ fontSize: "12px", color: T.accent }}>✓ Saved</span>}
              </div>
              <div style={{ marginTop: "14px", paddingTop: "14px", borderTop: `1px solid ${T.border}` }}>
                <div style={{ fontSize: "12px", color: T.textMuted, marginBottom: "8px" }}>
                  Sessions already in the app won't automatically appear in Google Calendar. Use this to push all upcoming sessions now.
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                  <button onClick={syncAll} disabled={syncing} style={{ ...styles.btnSecondary, fontSize: "12px", opacity: syncing ? 0.4 : 1 }}>
                    {syncing ? "Syncing…" : "Sync upcoming sessions to Google"}
                  </button>
                  {syncResult && <span style={{ fontSize: "12px", color: syncResult.ok ? T.accent : T.warn }}>{syncResult.msg}</span>}
                </div>
              </div>
            </div>
          )}
        </div>
      ) : (
        <button onClick={connect} style={styles.btnPrimary}>Connect Google Calendar</button>
      )}
    </div>
  );
}

function InviteCodePanel({ setUser }) {
  const [code, setCode] = useState(null);
  const [loading, setLoading] = useState(true);
  const [regenerating, setRegenerating] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const me = await api.get("/auth/me");
      setCode(me.invite_code || null);
    } catch {}
    setLoading(false);
  };

  React.useEffect(() => { load(); }, []);

  const generate = async (isRegen) => {
    if (isRegen && !confirm("Generate a new invite code? The old code will stop working immediately.")) return;
    setRegenerating(true);
    try {
      const res = await api.post("/teacher/invite-code/regenerate", {});
      setCode(res.invite_code);
      setUser?.(u => ({ ...u, invite_code: res.invite_code }));
    } catch (e) { alert(e.message); }
    setRegenerating(false);
  };

  const copy = () => {
    if (!code) return;
    navigator.clipboard.writeText(code).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); });
  };

  return (
    <div style={{ ...styles.card, marginTop: "20px" }}>
      <h3 style={{ fontSize: "14px", fontWeight: 600, margin: "0 0 4px" }}>Student Invite Code</h3>
      <p style={{ fontSize: "12px", color: T.textMuted, margin: "0 0 16px", lineHeight: 1.6 }}>
        Share this code with your students so they can register and be linked to your account. You can regenerate it at any time — the old code will stop working immediately.
      </p>
      {loading ? (
        <div style={{ fontSize: "13px", color: T.textMuted }}>Loading…</div>
      ) : code ? (
        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
          <div style={{ fontFamily: "monospace", fontSize: "22px", fontWeight: 700, letterSpacing: "4px", color: T.text, background: T.surface, border: `1.5px solid ${T.border}`, borderRadius: T.radius, padding: "10px 18px", minWidth: "180px", textAlign: "center" }}>
            {code}
          </div>
          <button onClick={copy} style={{ ...styles.btnSecondary, fontSize: "13px" }}>
            {copied ? "✓ Copied!" : "Copy"}
          </button>
          <button onClick={() => generate(true)} disabled={regenerating} style={{ ...styles.btnGhost, fontSize: "13px", color: T.warn }}>
            {regenerating ? "Regenerating…" : "Regenerate"}
          </button>
        </div>
      ) : (
        <button onClick={() => generate(false)} disabled={regenerating} style={{ ...styles.btnPrimary, fontSize: "13px" }}>
          {regenerating ? "Generating…" : "Generate invite code"}
        </button>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════
// TEACHER SETUP WIZARD
// ═══════════════════════════════════════════════
function TeacherSetupWizard({ user, onComplete, onLogout }) {
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const [teacherName, setTeacherName] = useState(user.name || "");
  const [currency, setCurrency] = useState("USD");
  const [pkg, setPkg] = useState({ name: "", lesson_type: "private", hours: 1, price: "" });
  const [student, setStudent] = useState({ name: "", email: "" });
  const [availability, setAvailability] = useState([]);

  const wrap = async (fn, next) => {
    setBusy(true); setError("");
    try { await fn(); setStep(next); } catch(e) { setError(e.message); }
    setBusy(false);
  };

  const saveStudio = () => wrap(async () => {
    await api.patch("/settings", { teacher_name: teacherName, currency });
  }, 2);

  const savePackage = () => wrap(async () => {
    if (!pkg.name.trim()) return;
    const newPkg = await api.post("/packages", { ...pkg, hours: pkg.hours || 1, sessions: pkg.hours || 1, price: Number(pkg.price) || 0, type: "single", active: true });
    const newId = Array.isArray(newPkg) ? newPkg[0]?.id : newPkg?.id;
    if (newId) await api.patch("/settings/package_order", { package_order: [{ kind: "package", id: newId }] });
  }, 3);

  const saveStudent = () => wrap(async () => {
    if (!student.name.trim()) return;
    await api.post("/students", { name: student.name, email: student.email, type: "solo", is_secondary: false, has_email: !!student.email, avatar_color: "cobalt" });
  }, 4);

  const saveAvailability = () => wrap(async () => {
    if (availability.length > 0) await api.patch("/settings", { teacher_availability: JSON.stringify(availability) });
  }, 5);

  const finish = () => wrap(onComplete, 5);

  const card = { ...styles.card, width: "100%", maxWidth: "480px", boxShadow: "0 24px 64px rgba(5,74,88,0.25)", border: "none", borderTop: `4px solid ${T.accent}` };
  const stepLabel = (n) => (
    <div style={{ fontSize: "11px", fontWeight: 700, color: T.accent, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: "6px" }}>Step {n} of 4</div>
  );
  const footer = (onSave, saveLabel, canSave, skipTo) => (
    <div>
      {error && <div style={{ color: T.warn, fontSize: "13px", marginBottom: "10px" }}>{error}</div>}
      <div style={{ display: "flex", gap: "8px" }}>
        <button onClick={() => { setError(""); setStep(skipTo); }} style={{ ...styles.btnSecondary, flex: 1 }}>Skip</button>
        <button onClick={onSave} disabled={busy || !canSave} style={{ ...styles.btnPrimary, flex: 2, opacity: (busy || !canSave) ? 0.5 : 1 }}>
          {busy ? "Saving…" : saveLabel}
        </button>
      </div>
    </div>
  );

  return (
    <div style={{ fontFamily: T.font, minHeight: "100vh", background: T.bg, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: "24px" }}>
      <GlobalStyles />
      <img src="/b21-logo.png" alt="" style={{ height: "32px", marginBottom: "20px" }} onError={e => { e.target.style.display = "none"; }} />

      {step > 0 && step < 5 && (
        <div style={{ display: "flex", gap: "6px", marginBottom: "20px" }}>
          {[1,2,3,4].map(i => (
            <div key={i} style={{ width: "32px", height: "4px", borderRadius: "2px", background: i <= step ? T.accent : T.border, transition: "background 0.3s" }} />
          ))}
        </div>
      )}

      <div style={card}>
        {step === 0 && (
          <div style={{ textAlign: "center" }}>
            <h2 style={{ fontSize: "22px", fontWeight: 700, margin: "0 0 10px", color: T.text }}>Welcome to Bridging21 Studio!</h2>
            <p style={{ fontSize: "14px", color: T.textMuted, margin: "0 0 28px", lineHeight: 1.6 }}>
              Let's get your studio set up in a few quick steps.<br />You can skip any step and come back later.
            </p>
            <button onClick={() => setStep(1)} style={{ ...styles.btnPrimary, width: "100%" }}>Let's go →</button>
            <button onClick={onLogout} style={{ ...styles.btnGhost, width: "100%", marginTop: "8px", fontSize: "13px" }}>Sign out</button>
          </div>
        )}

        {step === 1 && (
          <div>
            {stepLabel(1)}
            <h2 style={{ fontSize: "20px", fontWeight: 700, margin: "0 0 4px", color: T.text }}>Your studio</h2>
            <p style={{ fontSize: "13px", color: T.textMuted, margin: "0 0 20px" }}>This appears on invoices and the student portal.</p>
            <Field label="Studio or teacher name">
              <Input value={teacherName} onChange={e => setTeacherName(e.target.value)} placeholder="e.g. Bonnie · Bridging21" autoFocus />
            </Field>
            <Field label="Currency">
              <Select value={currency} onChange={e => setCurrency(e.target.value)}>
                {CURRENCIES.map(c => <option key={c.code} value={c.code}>{c.symbol} — {c.name} ({c.code})</option>)}
              </Select>
            </Field>
            {error && <div style={{ color: T.warn, fontSize: "13px", marginBottom: "10px" }}>{error}</div>}
            <button onClick={saveStudio} disabled={busy || !teacherName.trim()} style={{ ...styles.btnPrimary, width: "100%", opacity: (!teacherName.trim() || busy) ? 0.5 : 1 }}>
              {busy ? "Saving…" : "Save & continue →"}
            </button>
          </div>
        )}

        {step === 2 && (
          <div>
            {stepLabel(2)}
            <h2 style={{ fontSize: "20px", fontWeight: 700, margin: "0 0 4px", color: T.text }}>Create your first package</h2>
            <p style={{ fontSize: "13px", color: T.textMuted, margin: "0 0 20px" }}>Packages are bundles of sessions you sell to students.</p>
            <Field label="Package name">
              <Input value={pkg.name} onChange={e => setPkg({ ...pkg, name: e.target.value })} placeholder="e.g. 10 Private Sessions" autoFocus />
            </Field>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
              <Field label="Sessions">
                <Input type="number" min="1" value={pkg.hours} onChange={e => setPkg({ ...pkg, hours: Number(e.target.value) })} />
              </Field>
              <Field label={`Price (${currency})`}>
                <Input type="number" min="0" value={pkg.price} onChange={e => setPkg({ ...pkg, price: e.target.value })} placeholder="0" />
              </Field>
            </div>
            <Field label="Type">
              <Select value={pkg.lesson_type} onChange={e => setPkg({ ...pkg, lesson_type: e.target.value })}>
                <option value="private">Private</option>
                <option value="group">Group</option>
              </Select>
            </Field>
            {footer(savePackage, "Create & continue →", !!pkg.name.trim(), 3)}
          </div>
        )}

        {step === 3 && (
          <div>
            {stepLabel(3)}
            <h2 style={{ fontSize: "20px", fontWeight: 700, margin: "0 0 4px", color: T.text }}>Add your first student</h2>
            <p style={{ fontSize: "13px", color: T.textMuted, margin: "0 0 20px" }}>You can add more students from the People tab at any time.</p>
            <Field label="Student name">
              <Input value={student.name} onChange={e => setStudent({ ...student, name: e.target.value })} placeholder="e.g. Alex Smith" autoFocus />
            </Field>
            <Field label="Email (optional)">
              <Input type="email" value={student.email} onChange={e => setStudent({ ...student, email: e.target.value })} placeholder="student@example.com" />
            </Field>
            {footer(saveStudent, "Add & continue →", !!student.name.trim(), 4)}
          </div>
        )}

        {step === 4 && (
          <div>
            {stepLabel(4)}
            <h2 style={{ fontSize: "20px", fontWeight: 700, margin: "0 0 4px", color: T.text }}>Your availability</h2>
            <p style={{ fontSize: "13px", color: T.textMuted, margin: "0 0 20px" }}>Set when you're generally available for sessions.</p>
            <AvailabilityEditor value={availability} onChange={setAvailability} />
            {footer(saveAvailability, "Save & continue →", true, 5)}
          </div>
        )}

        {step === 5 && (
          <div style={{ textAlign: "center" }}>
            <h2 style={{ fontSize: "22px", fontWeight: 700, margin: "0 0 10px", color: T.text }}>You're all set!</h2>
            <p style={{ fontSize: "14px", color: T.textMuted, margin: "0 0 20px", lineHeight: 1.6 }}>
              Your studio is ready. Here's your student invite code — share it with students so they can register and link to your studio.
            </p>
            {user.invite_code && (
              <div style={{ background: T.accentLight, border: `1.5px solid ${T.accent}44`, borderRadius: T.radiusLg, padding: "16px 20px", marginBottom: "20px" }}>
                <div style={{ fontSize: "11px", fontWeight: 700, color: T.accent, textTransform: "uppercase", letterSpacing: "1px", marginBottom: "8px" }}>Your invite code</div>
                <div style={{ fontSize: "28px", fontWeight: 800, letterSpacing: "6px", color: T.text, fontFamily: T.fontMono }}>{user.invite_code}</div>
                <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "8px" }}>Students enter this when registering. You can find it again in Settings.</div>
              </div>
            )}
            {error && <div style={{ color: T.warn, fontSize: "13px", marginBottom: "10px" }}>{error}</div>}
            <button onClick={finish} disabled={busy} style={{ ...styles.btnPrimary, width: "100%" }}>
              {busy ? "Loading…" : "Go to my dashboard →"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════
// FIRST LOGIN SETUP
// ═══════════════════════════════════════════════
function FirstLoginSetup({ user, onComplete, onLogout }) {
  const [username, setUsername] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [avatarColor, setAvatarColor] = useState("cobalt");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!username.trim()) { setError("Please choose a username."); return; }
    if (pw && pw.length < 8) { setError("Password must be at least 8 characters."); return; }
    if (pw && pw !== pw2) { setError("Passwords don't match."); return; }
    setBusy(true); setError("");
    try {
      await onComplete(username.trim(), pw || null, avatarColor);
    } catch (e) {
      setError("Setup failed: " + e.message);
      setBusy(false);
    }
  };

  return (
    <div style={{ fontFamily: T.font, minHeight: "100vh", background: "linear-gradient(135deg, #0369A1 0%, #0284C7 60%, #7C3AED 100%)", display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
      <GlobalStyles />
      <div style={{ ...styles.card, width: "400px", maxWidth: "100%", boxShadow: "0 20px 60px rgba(0,0,0,0.3)", border: "none", borderTop: `3px solid ${T.accent}` }}>
        <div style={{ textAlign: "center", marginBottom: "24px" }}>
          <div style={{ width: "52px", height: "52px", borderRadius: "14px", background: "linear-gradient(135deg, #0284C7 0%, #7C3AED 100%)", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 14px" }}>
            <Icon d={Icons.users} size={24} color="#fff" />
          </div>
          <h2 style={{ margin: "0 0 6px", fontSize: "24px" }}>Welcome, {user.name}!</h2>
          <p style={{ margin: 0, fontSize: "13px", color: T.textMuted }}>Set up your account to get started.</p>
        </div>

        <Field label="Choose your avatar colour">
          <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
            <Avatar name={user.name} colorId={avatarColor} photo={null} size={48} />
            <AvatarPicker value={avatarColor} onChange={setAvatarColor} />
          </div>
        </Field>

        <Field label="Choose a username">
          <Input value={username} onChange={e => setUsername(e.target.value)} placeholder="e.g. sarah_k or sarahk123" autoFocus />
          <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "4px" }}>You can use this instead of your email to sign in.</div>
        </Field>
        <Field label="New password (optional)">
          <Input type="password" value={pw} onChange={e => setPw(e.target.value)} placeholder="Leave blank to keep current password" />
        </Field>
        {pw && <Field label="Confirm password">
          <Input type="password" value={pw2} onChange={e => setPw2(e.target.value)} placeholder="••••••••" />
        </Field>}
        {error && <div style={{ color: T.warn, fontSize: "13px", marginBottom: "12px" }}>⚠ {error}</div>}
        <button onClick={submit} disabled={busy || !username.trim()} style={{ ...styles.btnPrimary, width: "100%", justifyContent: "center", padding: "11px", opacity: !username.trim() ? 0.5 : 1 }}>
          {busy ? "Setting up…" : "Get started →"}
        </button>
        <div style={{ textAlign: "center", marginTop: "12px" }}>
          <button onClick={onLogout} style={{ ...styles.btnGhost, fontSize: "12px", color: T.textMuted }}>Sign out</button>
        </div>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════
// CLIENT DASHBOARD
// ═══════════════════════════════════════════════
function AddTeacherModal({ onClose, onSuccess }) {
  const [code, setCode] = useState("");
  const [preview, setPreview] = useState(null);
  const [checking, setChecking] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");

  const checkCode = async (val) => {
    const upper = val.trim().toUpperCase().slice(0, 8);
    setCode(upper);
    setPreview(null);
    setError("");
    if (upper.length === 8) {
      setChecking(true);
      try {
        const res = await api.get(`/auth/invite/${upper}`);
        setPreview(res.teacher_name);
      } catch {
        setError("Invalid invite code.");
      }
      setChecking(false);
    }
  };

  const handleAdd = async () => {
    if (!preview || adding) return;
    setAdding(true);
    try {
      await api.post("/student/add-teacher", { invite_code: code });
      onSuccess();
    } catch (e) {
      setError(e.message);
      setAdding(false);
    }
  };

  return (
    <Modal open onClose={onClose} title="Connect to another teacher">
      <div style={{ fontSize: "13px", color: T.textMuted, marginBottom: "16px" }}>
        Ask your teacher for their 8-character invite code, then enter it below.
      </div>
      <Field label="Invite code">
        <Input value={code} onChange={e => checkCode(e.target.value)}
          placeholder="e.g. AB3X7KPQ"
          style={{ fontFamily: T.fontMono, letterSpacing: "3px", textTransform: "uppercase", fontSize: "16px" }} />
        {checking && <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "4px" }}>Checking…</div>}
        {preview && <div style={{ fontSize: "13px", color: T.success, marginTop: "6px", fontWeight: 600 }}>✓ {preview}</div>}
        {error && <div style={{ fontSize: "12px", color: T.warn, marginTop: "4px" }}>{error}</div>}
      </Field>
      <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", marginTop: "4px" }}>
        <button onClick={onClose} style={styles.btnGhost}>Cancel</button>
        <button onClick={handleAdd} disabled={!preview || adding} style={{ ...styles.btnPrimary, opacity: (!preview || adding) ? 0.5 : 1 }}>
          {adding ? "Connecting…" : preview ? `Connect to ${preview}` : "Connect"}
        </button>
      </div>
    </Modal>
  );
}

function ClientDashboard({ data, save, reload, user, onLogout, onUserUpdate, previewMode = false }) {
  const [clientTab, setClientTab] = useState("dashboard");
  const [activeTeacherId, setActiveTeacherId] = useState(null);
  const [showAddTeacher, setShowAddTeacher] = useState(false);
  const [showAllPastSessions, setShowAllPastSessions] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showPrivacy, setShowPrivacy] = useState(false);
  const mobile = useIsMobile(640);
  const narrow = useIsMobile(960);

  const teachers = data.teachers || [];
  const effectiveTeacherId = (activeTeacherId && teachers.find(t => t.id === activeTeacherId))
    ? activeTeacherId
    : (teachers[0]?.id || data.students.find(s => s.id === user.id)?.teacher_id || "");

  // Find the student record for the active teacher relationship
  const student = data.students.find(s =>
    s.teacher_id === effectiveTeacherId && (s.id === user.id || s.user_id === user.id)
  ) || data.students.find(s => s.id === user.id);
  const studentId = student?.id || user.id;

  const myType = student?.type || "solo";
  const myPurchases = data.purchases.filter(p => p.student_id === studentId);

  const myGroupMembers = (myType === "payer" || myType === "payer-student")
    ? data.students.filter(s => s.type === "secondary" && (s.payer_ids || []).includes(studentId))
    : [];
  const allAttendeeIds = [studentId, ...myGroupMembers.map(s => s.id)];

  const myLessons = data.lessons.filter(l =>
    l.teacher_id === effectiveTeacherId &&
    l.student_ids?.some(sid => allAttendeeIds.includes(sid)) &&
    (
      (l.credit_source && Object.values(l.credit_source).includes(studentId)) ||
      (l.student_ids?.includes(studentId) && !l.credit_source)
    )
  );

  const totalHours = myPurchases.reduce((a, p) => a + (p.hours || p.sessions || 0), 0);
  const usedHours = Math.round(myLessons.filter(l => countsForCredits(l))
    .reduce((a, l) => a + (l.duration ? l.duration / 60 : 1), 0) * 100) / 100;
  const remaining = Math.round((totalHours - usedHours + (student?.credit_adjustment || 0)) * 100) / 100;

  const upcoming = myLessons.filter(l => l.date && l.date >= today() && l.status !== "cancelled")
    .sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  const past = myLessons.filter(l => l.date && l.date < today() && l.status !== "cancelled")
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""));

  const balancePct = totalHours > 0 ? Math.max(0, Math.min(100, (remaining / totalHours) * 100)) : 0;
  const balanceColor = remaining <= 0 ? T.warn : remaining / totalHours < 0.2 ? T.amber : T.success;

  const selectClientTab = (id) => { setClientTab(id); setMenuOpen(false); };

  const clientTabs = [
    { id: "dashboard",    label: "Dashboard",    icon: Icons.home },
    { id: "invoices",     label: "Invoices",     icon: Icons.receipt },
    { id: "availability", label: "Availability", icon: Icons.calendar },
    { id: "faq",          label: "Help",         icon: Icons.help },
    { id: "settings",     label: "Settings",     icon: Icons.settings },
  ];

  return (
    <div style={{ fontFamily: T.font, minHeight: "100vh", background: T.bg, color: T.text }}>
      <GlobalStyles />

      {/* ── Unified hero header ── */}
      <div style={{ position: "sticky", top: previewMode ? 44 : 0, zIndex: 101 }}>
        <div style={{ position: "relative", overflow: "hidden", background: `url(/faces.webp) center 25% / cover no-repeat` }}>
          <div style={{ position: "absolute", inset: 0, background: "linear-gradient(to right, rgba(254,157,46,0.82) 1%, rgba(5,74,88,0.88) 94%)" }} />

          {/* Top row: branding + sign out */}
          <div style={{ position: "relative", zIndex: 1, display: "flex", alignItems: "center", justifyContent: "space-between", padding: mobile ? "10px 14px 6px" : "12px 24px 6px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              {mobile && (
                <button onClick={() => setMenuOpen(!menuOpen)} style={{ background: "none", border: "none", color: "#fff", cursor: "pointer", padding: "2px", display: "flex" }}>
                  <Icon d={Icons.menu} size={20} />
                </button>
              )}
              <div style={{ width: "30px", height: "30px", borderRadius: "7px", overflow: "hidden", flexShrink: 0, boxShadow: "0 1px 6px rgba(0,0,0,0.3)" }}>
                <img src="/b21-logo.png" alt="Bridging21 Studio" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
              </div>
              <div>
                <div style={{ fontSize: "15px", fontWeight: 800, color: "#fff", letterSpacing: "-0.3px", lineHeight: 1.1, textShadow: "0 1px 6px rgba(0,0,0,0.25)" }}>
                  Bridging21 Studio
                </div>
                <div style={{ fontSize: "11px", fontWeight: 500, color: "rgba(255,255,255,0.75)", letterSpacing: "0.2px", marginTop: "2px" }}>
                  {user.name}
                </div>
              </div>
            </div>
            <button onClick={onLogout} style={{ background: "rgba(255,255,255,0.15)", border: "1px solid rgba(255,255,255,0.35)", borderRadius: T.radius, color: "#fff", cursor: "pointer", fontFamily: T.font, fontSize: "12px", padding: "5px 10px", display: "flex", alignItems: "center", gap: "5px" }}>
              <Icon d={Icons.logout} size={13} />{!mobile && " Sign out"}
            </button>
          </div>

          {/* Nav tabs */}
          {!mobile && (
            <div style={{ position: "relative", zIndex: 1, display: "flex", padding: "0 16px" }}>
              {clientTabs.map(t => (
                <button key={t.id} onClick={() => selectClientTab(t.id)} title={narrow ? t.label : undefined} style={{
                  background: "none", border: "none", borderBottom: clientTab === t.id ? "2.5px solid #fff" : "2.5px solid transparent",
                  color: clientTab === t.id ? "#fff" : "rgba(255,255,255,0.6)",
                  cursor: "pointer", fontFamily: T.font, fontSize: "12px", fontWeight: clientTab === t.id ? 700 : 500,
                  padding: narrow ? "8px 10px 10px" : "8px 14px 10px", display: "flex", alignItems: "center", gap: "5px",
                  whiteSpace: "nowrap", transition: "color 0.15s",
                }}>
                  <Icon d={t.icon} size={13} /> {!narrow && t.label}
                </button>
              ))}
            </div>
          )}

          {/* Bridge arc */}
          <div style={{ position: "relative", zIndex: 1, marginBottom: "-1px" }}>
            <svg viewBox="0 0 1440 40" preserveAspectRatio="none" style={{ width: "100%", height: "40px", display: "block" }}>
              <path d="M0,40 C480,0 960,0 1440,40 L1440,40 L0,40 Z" fill={T.bg} />
            </svg>
          </div>
        </div>

        {/* Mobile dropdown menu */}
        {mobile && menuOpen && (
          <>
            <div onClick={() => setMenuOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 98 }} />
            <div style={{ position: "absolute", top: "100%", left: 0, right: 0, background: "#054A58", zIndex: 99, padding: "4px 12px 10px", boxShadow: "0 8px 24px rgba(0,0,0,0.25)" }}>
              {clientTabs.map(t => (
                <button key={t.id} onClick={() => selectClientTab(t.id)} style={{
                  background: clientTab === t.id ? "rgba(255,255,255,0.12)" : "transparent",
                  border: "none", borderRadius: "6px", color: clientTab === t.id ? "#fff" : "rgba(255,255,255,0.55)",
                  cursor: "pointer", fontFamily: T.font, fontSize: "13px", fontWeight: clientTab === t.id ? 700 : 400,
                  padding: "10px 12px", display: "flex", alignItems: "center", gap: "10px",
                  width: "100%", marginBottom: "2px",
                }}>
                  <Icon d={t.icon} size={15} /> {t.label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <main style={{ maxWidth: "680px", margin: "0 auto", padding: mobile ? "16px" : "16px 24px 32px" }}>
        {clientTab === "settings" && <ClientSettings data={data} save={save} user={user} onUserUpdate={onUserUpdate} studentId={studentId} previewMode={previewMode} />}
        {clientTab === "invoices" && <ClientInvoices data={data} studentId={studentId} />}
        {clientTab === "availability" && (
          <div style={{ animation: "fadeIn 0.2s ease" }}>
            <h2 style={{ fontSize: "22px", fontWeight: 700, margin: "0 0 16px", fontFamily: T.font }}>Availability</h2>
            <AvailabilityLocationCard studentId={studentId} data={data} save={save} />
          </div>
        )}
        {clientTab === "faq" && <ClientFAQ onPrivacy={() => setShowPrivacy(true)} />}
        {clientTab === "dashboard" && <>

        {/* Greeting */}
        {(() => {
          const h = new Date().getHours();
          const greet = h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
          const first = (user?.name || "").split(" ")[0] || "there";
          return (
            <div style={{ marginBottom: "20px" }}>
              <div style={{ fontSize: "22px", fontWeight: 800, color: T.text, letterSpacing: "-0.4px" }}>{greet}, {first}!</div>
              <div style={{ fontSize: "13px", color: T.textMuted, marginTop: "3px" }}>Here's your session overview.</div>
            </div>
          );
        })()}

        {/* Teacher context row — always visible */}
        <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "20px", flexWrap: "wrap" }}>
          <span style={{ fontSize: "11px", color: T.textMuted, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.5px", flexShrink: 0 }}>Teacher</span>
          {teachers.length <= 1 ? (
            <span style={{ fontSize: "13px", fontWeight: 600, color: T.text, background: T.surfaceAlt, border: `1.5px solid ${T.border}`, borderRadius: "99px", padding: "4px 14px" }}>
              {teachers[0]?.name || data.settings?.teacher_name || "—"}
            </span>
          ) : (
            teachers.map(t => (
              <button key={t.id} onClick={() => setActiveTeacherId(t.id)}
                style={{ ...baseBtn, fontSize: "13px", padding: "4px 14px",
                  background: effectiveTeacherId === t.id ? T.accent : T.surfaceAlt,
                  color: effectiveTeacherId === t.id ? "#fff" : T.text,
                  border: `1.5px solid ${effectiveTeacherId === t.id ? T.accent : T.border}`,
                  borderRadius: "99px", fontWeight: effectiveTeacherId === t.id ? 600 : 400 }}>
                {t.name}
              </button>
            ))
          )}
          <button onClick={() => setShowAddTeacher(true)}
            style={{ ...styles.btnGhost, fontSize: "11px", color: T.textMuted, padding: "4px 10px", border: `1px dashed ${T.border}`, borderRadius: "99px", flexShrink: 0 }}>
            + Add teacher
          </button>
        </div>

        {/* Quick action cards */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "10px", marginBottom: "20px" }}>
          {[
            { label: "Availability", desc: "Set your schedule", icon: Icons.calendar, color: T.accent, tab: "availability" },
            { label: "Help & FAQ", desc: "Questions answered", icon: Icons.help, color: T.accentB, tab: "faq" },
            { label: "My Account", desc: "Profile & password", icon: Icons.settings, color: T.navyMid, tab: "settings" },
          ].map(c => (
            <button key={c.tab} onClick={() => selectClientTab(c.tab)} className="landing-card"
              style={{ background: c.color, border: "none", filter: "saturate(0.6) brightness(1.1)",
                borderRadius: T.radiusLg, padding: "14px 14px", textAlign: "left", cursor: "pointer",
                display: "flex", flexDirection: "column", gap: "8px", boxShadow: T.shadowMd }}>
              <div style={{ width: "36px", height: "36px", borderRadius: "9px", background: "rgba(255,255,255,0.2)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={c.icon} /></svg>
              </div>
              <div>
                <div style={{ fontSize: "13px", fontWeight: 700, color: "#fff" }}>{c.label}</div>
                <div style={{ fontSize: "11px", color: "rgba(255,255,255,0.75)", marginTop: "1px" }}>{c.desc}</div>
              </div>
            </button>
          ))}
        </div>

        {/* Hours balance card */}
        <div style={{ ...styles.card, marginBottom: "16px", padding: "20px", background: T.surfaceAlt, border: "none", boxShadow: "none", borderLeft: `4px solid ${balanceColor}` }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "14px" }}>
            <div>
              <div style={{ ...styles.label, marginBottom: "4px" }}>Hours balance</div>
              <div style={{ fontSize: "36px", fontWeight: 700, fontFamily: T.fontMono, color: balanceColor, lineHeight: 1 }}>
                {fmtHours(Math.abs(remaining))}
              </div>
              <div style={{ fontSize: "13px", color: T.textMuted, marginTop: "4px" }}>
                {remaining < 0 ? "owed" : "remaining"}
              </div>
            </div>
            <div style={{ textAlign: "right" }}>
              <div style={{ fontSize: "12px", color: T.textMuted }}>
                <span style={{ fontWeight: 600, color: T.text }}>{fmtHours(totalHours)}</span> purchased
              </div>
              <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "2px" }}>
                <span style={{ fontWeight: 600, color: T.text }}>{fmtHours(usedHours)}</span> used
              </div>
            </div>
          </div>
          {/* Progress bar */}
          <div style={{ height: "6px", background: T.surfaceAlt, borderRadius: "99px", overflow: "hidden" }}>
            <div style={{ height: "100%", width: `${balancePct}%`, background: balanceColor, borderRadius: "99px", transition: "width 0.4s ease" }} />
          </div>
          {remaining < 0 && (
            <div style={{ marginTop: "10px", fontSize: "12px", color: T.warn, fontWeight: 500 }}>
              ⚠ You have {fmtHours(Math.abs(remaining))} of sessions not yet paid for.
            </div>
          )}
        </div>

        {/* Group members (for sponsors) */}
        {myGroupMembers.length > 0 && (
          <div style={{ ...styles.card, marginBottom: "16px", padding: "16px", background: T.surfaceAlt, border: "none", boxShadow: "none" }}>
            <div style={{ ...styles.label, marginBottom: "12px", fontSize: "11px" }}>
              {myType === "payer-student" ? "Your package covers you and" : "Your package covers"} {myGroupMembers.length} dependent{myGroupMembers.length !== 1 ? "s" : ""}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              {myType === "payer-student" && (
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 12px", background: T.accentLight, borderRadius: T.radius, border: `1px solid ${T.accent}33` }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <Avatar name={user.name} colorId={user.avatar_color} photo={user.photo} size={28} />
                    <div>
                      <div style={{ fontSize: "13px", fontWeight: 600 }}>{user.name} <span style={{ fontWeight: 400, color: T.textMuted }}>(you)</span></div>
                    </div>
                  </div>
                  <span style={styles.badge(T.accentDark, T.accentLight)}>Primary</span>
                </div>
              )}
              {myGroupMembers.map(m => {
                const mLessons = myLessons.filter(l => l.student_ids?.includes(m.id));
                const mUsed = Math.round(mLessons.filter(l => countsForCredits(l)).reduce((a, l) => a + (l.duration ? l.duration / 60 : 1), 0) * 100) / 100;
                const mUpcoming = mLessons.filter(l => l.date >= today() && l.status !== "cancelled").length;
                return (
                  <div key={m.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 12px", background: T.surfaceAlt, borderRadius: T.radius, border: `1px solid ${T.border}` }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      <Avatar name={m.name} colorId={m.avatar_color} photo={m.photo} size={28} />
                      <div>
                        <div style={{ fontSize: "13px", fontWeight: 600 }}>{m.name}</div>
                        <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "1px" }}>
                          {fmtHours(mUsed)} used
                          {mUpcoming > 0 && <span style={{ color: T.accent, marginLeft: "6px" }}>· {mUpcoming} upcoming</span>}
                        </div>
                      </div>
                    </div>
                    <span style={styles.badge(T.accentB, T.accentBLight)}>Dependent</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Upcoming sessions */}
        <div style={{ ...styles.card, marginBottom: "16px", background: T.surfaceAlt, border: "none", boxShadow: "none" }}>
          <div style={{ ...styles.label, marginBottom: "12px", fontSize: "11px" }}>Upcoming sessions</div>
          {upcoming.length === 0
            ? <div style={{ fontSize: "13px", color: T.textMuted, padding: "8px 0" }}>No upcoming sessions scheduled.</div>
            : upcoming.map(l => {
              const attendees = (l.student_ids || []).filter(sid => allAttendeeIds.includes(sid))
                .map(sid => data.students.find(s => s.id === sid)?.name).filter(Boolean);
              return (
                <div key={l.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", padding: "10px 0", borderBottom: `1px solid ${T.border}`, gap: "8px" }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: "13px" }}>{l.title || l.type}</div>
                    <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "2px" }}>
                      {l.duration ? fmtHours(l.duration / 60) : ""}
                      {myGroupMembers.length > 0 && attendees.length > 0 && ` · ${attendees.join(", ")}`}
                    </div>
                  </div>
                  <div style={{ textAlign: "right", flexShrink: 0 }}>
                    <div style={{ fontSize: "13px", fontWeight: 600, color: T.accent }}>{fmt(l.date)}</div>
                    <div style={{ fontSize: "12px", color: T.textMuted }}>{fmtTime(l.time) || "TBD"}</div>
                  </div>
                </div>
              );
            })
          }
        </div>

        {/* Past sessions */}
        {past.length > 0 && (
          <div style={{ ...styles.card, marginBottom: "16px", background: T.surfaceAlt, border: "none", boxShadow: "none" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
              <div style={{ ...styles.label, fontSize: "11px" }}>Session history</div>
              {past.length > 8 && (
                <button onClick={() => setShowAllPastSessions(v => !v)}
                  style={{ background: "none", border: "none", color: T.accent, fontSize: "12px", cursor: "pointer", fontFamily: T.font, padding: 0 }}>
                  {showAllPastSessions ? "Show less" : `Show all ${past.length}`}
                </button>
              )}
            </div>
            {(showAllPastSessions ? past : past.slice(0, 8)).map(l => {
              const attendees = (l.student_ids || []).filter(sid => allAttendeeIds.includes(sid))
                .map(sid => data.students.find(s => s.id === sid)?.name).filter(Boolean);
              return (
                <div key={l.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 0", borderBottom: `1px solid ${T.border}`, gap: "8px" }}>
                  <div style={{ fontSize: "13px", color: T.textMuted }}>
                    {l.title || l.type}
                    {myGroupMembers.length > 0 && attendees.length > 0 && <span style={{ color: T.textLight }}> · {attendees.join(", ")}</span>}
                  </div>
                  <div style={{ display: "flex", gap: "8px", alignItems: "center", flexShrink: 0 }}>
                    {l.duration && <span style={{ fontSize: "11px", color: T.textLight }}>{fmtHours(l.duration / 60)}</span>}
                    <span style={{ fontSize: "12px", color: T.textLight }}>{fmt(l.date)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Payments */}
        <div style={{ ...styles.card, marginBottom: "16px", background: T.surfaceAlt, border: "none", boxShadow: "none" }}>
          <div style={{ ...styles.label, marginBottom: "12px", fontSize: "11px" }}>Payment history</div>
          {myPurchases.length === 0
            ? <div style={{ fontSize: "13px", color: T.textMuted, padding: "8px 0" }}>No payments on record.</div>
            : [...myPurchases].sort((a, b) => (b.date || "").localeCompare(a.date || "")).map(p => {
              const hrs = p.hours || p.sessions || 0;
              const ratePerHour = hrs > 0 ? Math.round((p.paid || 0) / hrs) : null;
              return (
                <div key={p.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", padding: "10px 0", borderBottom: `1px solid ${T.border}`, gap: "8px" }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: "13px" }}>{p.package_name}</div>
                    <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "2px" }}>
                      {fmtHours(hrs)}
                      {ratePerHour && <span style={{ marginLeft: "6px", color: T.textLight }}>@ {currency(ratePerHour)}/hr</span>}
                      <span style={{ marginLeft: "6px" }}>· {p.method} · {fmt(p.date)}</span>
                    </div>
                    {p.discount > 0 && <div style={{ fontSize: "11px", color: T.amber, marginTop: "2px" }}>Discount applied: -{currency(p.discount)}</div>}
                  </div>
                  <div style={{ textAlign: "right", flexShrink: 0 }}>
                    <div style={{ fontWeight: 700, color: T.success, fontFamily: T.fontMono }}>{currency(p.paid)}</div>
                    {p.discount > 0 && <div style={{ fontSize: "11px", color: T.textLight, textDecoration: "line-through" }}>{currency((p.price || 0))}</div>}
                  </div>
                </div>
              );
            })
          }
        </div>

        {/* Cancellation policy */}
        {data.settings?.cancellation_policy && (
          <div style={{ ...styles.card, marginBottom: "16px", background: T.surfaceAlt, border: "none", boxShadow: "none", borderLeft: `4px solid ${T.amber}` }}>
            <div style={{ ...styles.label, marginBottom: "6px", fontSize: "11px", color: T.amber }}>Cancellation policy</div>
            <div style={{ fontSize: "13px", color: T.text, lineHeight: 1.6 }}>{data.settings.cancellation_policy}</div>
          </div>
        )}

        {/* Invoices placeholder */}
        <div style={{ ...styles.card, opacity: 0.6, background: T.surfaceAlt, border: "none", boxShadow: "none" }}>
          <div style={{ ...styles.label, marginBottom: "6px", fontSize: "11px" }}>Invoices</div>
          <div style={{ fontSize: "13px", color: T.textMuted }}>Online invoices and payments coming soon.</div>
        </div>
        </>}

      </main>

      {showAddTeacher && (
        <AddTeacherModal
          onClose={() => setShowAddTeacher(false)}
          onSuccess={async () => {
            setShowAddTeacher(false);
            await reload();
          }}
        />
      )}
      <PrivacyModal open={showPrivacy} onClose={() => setShowPrivacy(false)} />
    </div>
  );
}

function ClientFAQ({ onPrivacy }) {
  const [openSection, setOpenSection] = React.useState(null);
  const [search, setSearch] = React.useState("");
  const sq = search.toLowerCase().trim();

  const filtered = sq
    ? CLIENT_FAQ_SECTIONS.map(s => ({ ...s, items: s.items.filter(i => i.q.toLowerCase().includes(sq) || i.a.toLowerCase().includes(sq)) })).filter(s => s.items.length > 0)
    : CLIENT_FAQ_SECTIONS;

  return (
    <div style={{ animation: "fadeIn 0.2s ease" }}>
      <h2 style={{ fontSize: "22px", fontWeight: 700, margin: "0 0 4px" }}>Help & FAQ</h2>
      <p style={{ fontSize: "13px", color: T.textMuted, margin: "0 0 20px", lineHeight: 1.6 }}>
        Common questions about using Bridging21 Studio. Can't find what you need? Contact your teacher or email <a href="mailto:hello@bridging21.com" style={{ color: T.accent }}>hello@bridging21.com</a>.
      </p>

      <input
        value={search} onChange={e => setSearch(e.target.value)}
        placeholder="Search questions…"
        style={{ fontFamily: T.font, fontSize: "14px", padding: "9px 12px", border: `1.5px solid ${T.border}`, borderRadius: T.radius, background: T.surface, color: T.text, width: "100%", boxSizing: "border-box", outline: "none", marginBottom: "16px" }}
      />

      {filtered.map((section, si) => (
        <div key={si} style={{ marginBottom: "4px" }}>
          <button onClick={() => setOpenSection(openSection === si ? null : si)}
            style={{ width: "100%", textAlign: "left", background: T.surfaceAlt, border: `1px solid ${T.border}`,
              borderRadius: T.radius, padding: "10px 14px", cursor: "pointer", fontFamily: T.font,
              fontSize: "13px", fontWeight: 700, color: T.text, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            {section.title}
            <span style={{ color: T.textMuted, fontWeight: 400 }}>{openSection === si ? "▲" : "▼"}</span>
          </button>
          {(openSection === si || sq) && (
            <div style={{ border: `1px solid ${T.border}`, borderTop: "none", borderRadius: `0 0 ${T.radius} ${T.radius}`, overflow: "hidden" }}>
              {section.items.map((item, ii) => (
                <div key={ii} style={{ padding: "12px 14px", borderBottom: ii < section.items.length - 1 ? `1px solid ${T.border}` : "none" }}>
                  <div style={{ fontSize: "13px", fontWeight: 600, color: T.text, marginBottom: "4px" }}>{item.q}</div>
                  <div style={{ fontSize: "13px", color: T.textMuted, lineHeight: 1.55 }}>{item.a}</div>
                  {item.action === "privacy" && (
                    <button type="button" onClick={onPrivacy} style={{ marginTop: "6px", background: "none", border: `1px solid ${T.accent}`, borderRadius: T.radius, color: T.accent, cursor: "pointer", fontFamily: T.font, fontSize: "12px", fontWeight: 600, padding: "4px 10px" }}>
                      View Privacy Policy
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
      {filtered.length === 0 && <p style={{ fontSize: "13px", color: T.textMuted, textAlign: "center", padding: "24px 0" }}>No results for "{search}"</p>}
    </div>
  );
}

// ═══════════════════════════════════════════════
// ─── Interactive Leaflet map with draggable pin ───
function LeafletMap({ lat, lng, onMove }) {
  const containerRef = React.useRef(null);
  const mapRef = React.useRef(null);
  const markerRef = React.useRef(null);
  const [ready, setReady] = React.useState(!!window.L);

  // Load Leaflet from CDN once
  React.useEffect(() => {
    if (window.L) { setReady(true); return; }
    if (!document.querySelector('link[href*="leaflet@"]')) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
      document.head.appendChild(link);
    }
    if (!document.querySelector('script[src*="leaflet@"]')) {
      const script = document.createElement("script");
      script.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
      script.onload = () => setReady(true);
      document.head.appendChild(script);
    } else {
      // Script tag exists but may already be loaded
      const poll = setInterval(() => { if (window.L) { setReady(true); clearInterval(poll); } }, 100);
      return () => clearInterval(poll);
    }
  }, []);

  // Init map once Leaflet is ready
  React.useEffect(() => {
    if (!ready || !containerRef.current || mapRef.current) return;
    const L = window.L;
    const map = L.map(containerRef.current).setView([lat, lng], 15);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "© OpenStreetMap contributors",
    }).addTo(map);
    const marker = L.marker([lat, lng], { draggable: true }).addTo(map);
    marker.on("dragend", (e) => {
      const p = e.target.getLatLng();
      onMove(p.lat, p.lng);
    });
    mapRef.current = map;
    markerRef.current = marker;
  }, [ready]);

  // Keep marker in sync when lat/lng change externally (e.g. new search result)
  React.useEffect(() => {
    if (!mapRef.current || !markerRef.current) return;
    markerRef.current.setLatLng([lat, lng]);
    mapRef.current.setView([lat, lng], mapRef.current.getZoom());
  }, [lat, lng]);

  // Cleanup on unmount
  React.useEffect(() => {
    return () => { if (mapRef.current) { mapRef.current.remove(); mapRef.current = null; } };
  }, []);

  return (
    <div style={{ position: "relative" }}>
      <div ref={containerRef} style={{ width: "100%", height: "220px", borderRadius: T.radius, border: `1px solid ${T.border}`, overflow: "hidden" }} />
      {!ready && (
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", background: T.surface, borderRadius: T.radius, fontSize: "12px", color: T.textMuted }}>
          Loading map…
        </div>
      )}
      <div style={{ fontSize: "10px", color: T.textLight, marginTop: "4px", textAlign: "right" }}>
        Drag the pin to adjust the exact position
      </div>
    </div>
  );
}

// LOCATION PICKER (Nominatim / OpenStreetMap)
// ═══════════════════════════════════════════════
function LocationPicker({ value, onChange }) {
  const [isOnline, setIsOnline] = React.useState(value?.type === "online");
  const [query, setQuery] = React.useState(value?.type === "place" ? (value.label || "") : "");
  const [results, setResults] = React.useState([]);
  const [searching, setSearching] = React.useState(false);
  const debounceRef = React.useRef(null);

  const handleQueryChange = (e) => {
    const q = e.target.value;
    setQuery(q);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (q.length < 3) { setResults([]); return; }
    debounceRef.current = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetch(
          `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&limit=6&addressdetails=1`,
          { headers: { "Accept-Language": "en" } }
        );
        const data = await res.json();
        setResults(data);
      } catch {}
      setSearching(false);
    }, 500);
  };

  const selectResult = (r) => {
    const label = r.display_name.split(",").slice(0, 3).join(", ").trim();
    onChange({
      type: "place",
      label,
      address: r.display_name,
      lat: parseFloat(r.lat),
      lng: parseFloat(r.lon),
    });
    setQuery(label);
    setResults([]);
  };

  const handleOnlineToggle = () => {
    const nowOnline = !isOnline;
    setIsOnline(nowOnline);
    setResults([]);
    if (nowOnline) { onChange({ type: "online", label: "Online" }); setQuery(""); }
    else onChange(null);
  };

  const clearLocation = () => { onChange(null); setQuery(""); setResults([]); };

  const handleMapMove = async (newLat, newLng) => {
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/reverse?lat=${newLat}&lon=${newLng}&format=json`,
        { headers: { "Accept-Language": "en" } }
      );
      const r = await res.json();
      const label = r.display_name.split(",").slice(0, 3).join(", ").trim();
      onChange({ type: "place", label, address: r.display_name, lat: newLat, lng: newLng });
      setQuery(label);
    } catch {
      onChange({ ...value, lat: newLat, lng: newLng });
    }
  };

  return (
    <div>
      <div style={{ display: "flex", gap: "8px", marginBottom: "10px", alignItems: "center" }}>
        <button onClick={handleOnlineToggle}
          style={{ ...baseBtn, fontSize: "12px", padding: "6px 12px",
            background: isOnline ? T.accentB : T.surface,
            color: isOnline ? "#fff" : T.textMuted,
            border: `1.5px solid ${isOnline ? T.accentB : T.border}` }}>
          🌐 Online
        </button>
        {isOnline && <span style={{ fontSize: "13px", color: T.accentB, fontWeight: 500 }}>Sessions will be held online</span>}
      </div>

      {!isOnline && (
        <div style={{ position: "relative" }}>
          <input
            value={query}
            onChange={handleQueryChange}
            placeholder="Type your area, neighbourhood or address…"
            style={{ ...styles.input }}
          />
          {searching && (
            <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "4px" }}>Searching…</div>
          )}

          {/* Results dropdown */}
          {results.length > 0 && (
            <div style={{
              position: "absolute", top: "calc(100% + 2px)", left: 0, right: 0, zIndex: 500,
              background: T.surface, border: `1px solid ${T.border}`,
              borderRadius: T.radius, boxShadow: T.shadowLg, overflow: "hidden",
            }}>
              {results.map((r, i) => {
                const main = r.display_name.split(",").slice(0, 2).join(",").trim();
                const sub = r.display_name.split(",").slice(2, 5).join(",").trim();
                return (
                  <div key={i} onClick={() => selectResult(r)}
                    style={{
                      padding: "9px 14px", cursor: "pointer",
                      borderBottom: i < results.length - 1 ? `1px solid ${T.border}` : "none",
                      transition: "background 0.1s",
                    }}
                    onMouseEnter={e => e.currentTarget.style.background = T.accentLight}
                    onMouseLeave={e => e.currentTarget.style.background = "transparent"}>
                    <div style={{ fontSize: "13px", fontWeight: 500, color: T.text }}>📍 {main}</div>
                    {sub && <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "1px" }}>{sub}</div>}
                  </div>
                );
              })}
            </div>
          )}

          {/* Confirmed location + interactive map */}
          {value?.type === "place" && (
            <div style={{ marginTop: "8px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "8px" }}>
                <div style={{ fontSize: "12px", color: T.success, flex: 1, fontWeight: 500 }}>
                  📍 {value.label}
                </div>
                <button onClick={clearLocation} style={{ ...styles.btnGhost, fontSize: "11px", padding: "2px 8px", color: T.textMuted }}>✕ Clear</button>
              </div>
              {value.lat && value.lng && (
                <LeafletMap lat={value.lat} lng={value.lng} onMove={handleMapMove} />
              )}
            </div>
          )}

          <div style={{ fontSize: "10px", color: T.textLight, marginTop: "6px" }}>
            Powered by OpenStreetMap · Search by neighbourhood, area, or full address
          </div>
        </div>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════
// AVAILABILITY EDITOR
// ═══════════════════════════════════════════════
function AvailabilityEditor({ value = [], onChange }) {
  const [mode, setMode] = React.useState("recurring");
  const [pref, setPref] = React.useState("preferred");
  const [weekOffset, setWeekOffset] = React.useState(0);
  const [rules, setRules] = React.useState(value);
  // Drag state
  const [dragStart, setDragStart] = React.useState(null); // {day, slot}
  const [dragCurrent, setDragCurrent] = React.useState(null); // {day, slot}
  const [dragAction, setDragAction] = React.useState("add"); // "add" | "remove"
  const isMouseDown = React.useRef(false);
  const gridRef = React.useRef(null);

  const weekStart = React.useMemo(() => {
    const ws = getWeekStart(today());
    const d = new Date(ws);
    d.setDate(d.getDate() + weekOffset * 7);
    return d.toISOString().slice(0, 10);
  }, [weekOffset]);

  const cellMap = React.useMemo(() => {
    const map = {};
    rules.forEach(rule => {
      expandRule(rule, weekStart).forEach(({ day, slot, pref }) => {
        map[`${day}-${slot}`] = pref;
      });
    });
    return map;
  }, [rules, weekStart]);

  // Get drag selection rectangle
  const getDragSelection = () => {
    if (!dragStart || !dragCurrent) return new Set();
    const minDay = Math.min(dragStart.day, dragCurrent.day);
    const maxDay = Math.max(dragStart.day, dragCurrent.day);
    const minSlot = Math.min(dragStart.slot, dragCurrent.slot);
    const maxSlot = Math.max(dragStart.slot, dragCurrent.slot);
    const cells = new Set();
    for (let d = minDay; d <= maxDay; d++)
      for (let s = minSlot; s <= maxSlot; s++)
        cells.add(`${d}-${s}`);
    return cells;
  };

  const dragSelection = getDragSelection();

  const saveRules = (r) => { setRules(r); onChange(r); };

  const commitDrag = () => {
    if (!dragStart || !dragCurrent) return;
    const minDay = Math.min(dragStart.day, dragCurrent.day);
    const maxDay = Math.max(dragStart.day, dragCurrent.day);
    const minSlot = Math.min(dragStart.slot, dragCurrent.slot);
    const maxSlot = Math.max(dragStart.slot, dragCurrent.slot);

    let newRules = [...rules];
    if (dragAction === "remove") {
      // Remove any rules that overlap the selection
      newRules = newRules.filter(rule => {
        const cells = expandRule(rule, weekStart);
        return !cells.some(c => {
          if (mode === "recurring" && rule.kind !== "recurring") return false;
          if (mode === "custom" && rule.kind !== "custom") return false;
          return c.day >= minDay && c.day <= maxDay && c.slot >= minSlot && c.slot <= maxSlot;
        });
      });
    } else {
      // Add one rule per day per contiguous block
      for (let d = minDay; d <= maxDay; d++) {
        const startTime = slotToTime(minSlot);
        const endTime = slotToTime(maxSlot + 1);
        if (mode === "recurring") {
          newRules.push({ id: uid(), kind: "recurring", day: d, start: startTime, end: endTime, pref });
        } else {
          const date = addDaysToDate(weekStart, d);
          newRules.push({ id: uid(), kind: "custom", date, start: startTime, end: endTime, pref });
        }
      }
    }
    saveRules(newRules);
    setDragStart(null);
    setDragCurrent(null);
  };

  const handleCellMouseDown = (day, slot, e) => {
    e.preventDefault();
    isMouseDown.current = true;
    const key = `${day}-${slot}`;
    const action = cellMap[key] ? "remove" : "add";
    setDragAction(action);
    setDragStart({ day, slot });
    setDragCurrent({ day, slot });
  };

  const handleCellMouseEnter = (day, slot) => {
    if (!isMouseDown.current) return;
    setDragCurrent({ day, slot });
  };

  const handleMouseUp = () => {
    if (isMouseDown.current) { isMouseDown.current = false; commitDrag(); }
  };

  // Global mouseup in case cursor leaves grid
  React.useEffect(() => {
    window.addEventListener("mouseup", handleMouseUp);
    return () => window.removeEventListener("mouseup", handleMouseUp);
  }, [dragStart, dragCurrent, dragAction, rules, mode, pref, weekStart]);

  // Non-passive touch handlers so we can preventDefault and stop page scrolling while drawing
  React.useEffect(() => {
    const el = gridRef.current;
    if (!el) return;

    // touchstart must be non-passive to prevent scroll before it begins
    const onTouchStart = (e) => {
      const touch = e.touches[0];
      const target = document.elementFromPoint(touch.clientX, touch.clientY);
      const day = parseInt(target?.dataset?.day);
      const slot = parseInt(target?.dataset?.slot);
      if (!isNaN(day) && !isNaN(slot)) {
        e.preventDefault(); // block scroll from starting
        isMouseDown.current = true;
        const key = `${day}-${slot}`;
        const action = cellMap[key] ? "remove" : "add";
        setDragAction(action);
        setDragStart({ day, slot });
        setDragCurrent({ day, slot });
      }
    };

    const onTouchMove = (e) => {
      if (!isMouseDown.current) return;
      e.preventDefault();
      const touch = e.touches[0];
      const target = document.elementFromPoint(touch.clientX, touch.clientY);
      const day = parseInt(target?.dataset?.day);
      const slot = parseInt(target?.dataset?.slot);
      if (!isNaN(day) && !isNaN(slot)) setDragCurrent({ day, slot });
    };

    el.addEventListener("touchstart", onTouchStart, { passive: false });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
    };
  }, [cellMap]);

  const prefColor = (p) => p === "preferred" ? T.success : T.amber;
  const prefBg = (p) => p === "preferred" ? T.successLight : T.amberLight;

  const clearRecurring = () => saveRules(rules.filter(r => r.kind !== "recurring"));
  const clearCustom = () => saveRules(rules.filter(r => r.kind !== "custom"));
  const clearAll = () => saveRules([]);

  return (
    <div onMouseLeave={() => { if (isMouseDown.current) { isMouseDown.current = false; commitDrag(); } }} onTouchEnd={handleMouseUp}>
      {/* Mode + pref controls */}
      <div style={{ display: "flex", flexDirection: "column", gap: "8px", marginBottom: "10px" }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
          {["recurring", "custom"].map(m => (
            <button key={m} onClick={() => setMode(m)}
              style={{ ...baseBtn, fontSize: "12px", padding: "5px 12px",
                background: mode === m ? T.accent : T.surface,
                color: mode === m ? "#fff" : T.textMuted,
                border: `1.5px solid ${mode === m ? T.accent : T.border}` }}>
              {m === "recurring" ? "Recurring" : "Specific date"}
            </button>
          ))}
        </div>
        <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
          {["preferred", "available"].map(p => (
            <button key={p} onClick={() => setPref(p)}
              style={{ ...baseBtn, fontSize: "11px", padding: "4px 10px",
                background: pref === p ? prefBg(p) : T.surface,
                color: pref === p ? prefColor(p) : T.textMuted,
                border: `1.5px solid ${pref === p ? prefColor(p) : T.border}`,
                fontWeight: pref === p ? 700 : 400 }}>
              {p === "preferred" ? "★ Preferred" : "◎ Available"}
            </button>
          ))}
        </div>
      </div>

      {/* Legend */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: "12px", marginBottom: "10px", fontSize: "11px", color: T.textMuted, alignItems: "center" }}>
        <span><span style={{ display: "inline-block", width: "10px", height: "10px", borderRadius: "2px", background: T.success, marginRight: "4px" }} />Preferred</span>
        <span><span style={{ display: "inline-block", width: "10px", height: "10px", borderRadius: "2px", background: T.amber, marginRight: "4px" }} />Available</span>
        <span style={{ marginLeft: "auto", fontStyle: "italic" }}>Tap or drag to select · drag existing to remove</span>
      </div>

      {/* Week navigator (custom mode) */}
      {mode === "custom" && (
        <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "10px" }}>
          <button onClick={() => setWeekOffset(w => w - 1)} style={{ ...styles.btnGhost, padding: "4px 10px" }}>←</button>
          <div style={{ fontSize: "12px", fontWeight: 600, color: T.text, flex: 1, textAlign: "center" }}>
            Week of {new Date(weekStart).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
          </div>
          <button onClick={() => setWeekOffset(0)} style={{ ...styles.btnGhost, fontSize: "11px" }}>Today</button>
          <button onClick={() => setWeekOffset(w => w + 1)} style={{ ...styles.btnGhost, padding: "4px 10px" }}>→</button>
        </div>
      )}

      {/* Grid */}
      <div style={{ overflowX: "auto", WebkitOverflowScrolling: "touch", userSelect: "none" }}>
        <div ref={gridRef} style={{ minWidth: "380px" }}>
          {/* Day headers */}
          <div style={{ display: "grid", gridTemplateColumns: "38px repeat(7, 1fr)", gap: "0", marginBottom: "4px", borderBottom: `1px solid ${T.border}` }}>
            <div />
            {DAYS.map((d, i) => {
              const dateStr = addDaysToDate(weekStart, i);
              const isToday = dateStr === today();
              return (
                <div key={d} style={{ textAlign: "center", fontSize: "10px", fontWeight: 700,
                  color: isToday ? T.accent : T.textMuted, paddingBottom: "3px",
                  textTransform: "uppercase", letterSpacing: "0.5px" }}>
                  {d}
                  {mode === "custom" && (
                    <div style={{ fontSize: "9px", fontWeight: 400, color: isToday ? T.accent : T.textLight }}>
                      {new Date(dateStr).getDate()}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Slot rows */}
          {Array.from({ length: TOTAL_SLOTS }, (_, slot) => {
            const showLabel = slot % (SLOTS_PER_HOUR * 2) === 0;
            const h = Math.floor(slot / SLOTS_PER_HOUR) + SLOT_START;
            return (
              <div key={slot} style={{ display: "grid", gridTemplateColumns: "38px repeat(7, 1fr)", gap: "0" }}>
                <div style={{ fontSize: "9px", color: T.textLight, textAlign: "right", paddingRight: "5px",
                  lineHeight: "12px", visibility: showLabel ? "visible" : "hidden", marginTop: "-1px" }}>
                  {`${String(h).padStart(2,"0")}:00`}
                </div>
                {DAYS.map((_, day) => {
                  const key = `${day}-${slot}`;
                  const cellPref = cellMap[key];
                  const inDrag = dragSelection.has(key);
                  const isHourBoundary = slot % SLOTS_PER_HOUR === 0;
                  const bg = inDrag
                    ? (dragAction === "remove" ? T.warnLight : prefBg(pref))
                    : cellPref ? prefBg(cellPref) : "transparent";
                  const borderTop = isHourBoundary ? `1px solid ${T.border}` : "none";
                  const highlight = inDrag ? (dragAction === "remove" ? T.warn : prefColor(pref)) : cellPref ? prefColor(cellPref) : null;
                  return (
                    <div key={day}
                      data-day={day} data-slot={slot}
                      onMouseDown={(e) => handleCellMouseDown(day, slot, e)}
                      onMouseEnter={() => handleCellMouseEnter(day, slot)}
                      onTouchStart={(e) => { e.preventDefault(); handleCellMouseDown(day, slot, e); }}
                      style={{ height: "12px", cursor: "crosshair", background: bg,
                        borderTop,
                        borderLeft: `1px solid ${T.border}`,
                        outline: highlight ? `1px solid ${highlight}` : "none",
                        outlineOffset: "-1px",
                        transition: "background 0.05s" }}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      {/* Clear controls */}
      <div style={{ display: "flex", gap: "8px", marginTop: "10px", flexWrap: "wrap", alignItems: "center" }}>
        <button onClick={clearRecurring} style={{ ...styles.btnGhost, fontSize: "11px", color: T.warn }}>Clear recurring</button>
        <button onClick={clearCustom} style={{ ...styles.btnGhost, fontSize: "11px", color: T.warn }}>Clear specific dates</button>
        <button onClick={clearAll} style={{ ...styles.btnGhost, fontSize: "11px", color: T.warn }}>Clear all</button>
        <div style={{ fontSize: "11px", color: T.textMuted, marginLeft: "auto" }}>
          {rules.length} rule{rules.length !== 1 ? "s" : ""}
        </div>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════
// AVAILABILITY + LOCATION CARD (shared client/admin)
// ═══════════════════════════════════════════════
function AvailabilityLocationCard({ studentId, data, save, compact = false }) {
  const student = data.students.find(s => s.id === studentId);
  const [availability, setAvailability] = React.useState(() => {
    try { return student?.availability ? JSON.parse(student.availability) : []; } catch { return []; }
  });
  const [saving, setSaving] = React.useState(false);
  const [saved, setSaved] = React.useState(false);
  const [dirty, setDirty] = React.useState(false);
  const [error, setError] = React.useState("");

  const saveAvailability = async () => {
    if (!studentId) { setError("No student ID — cannot save."); return; }
    setSaving(true); setError(""); setSaved(false);
    try {
      await api.patch(`/students/${studentId}`, {
        availability: JSON.stringify(availability),
        name: student?.name || "Unknown",
        is_secondary: student?.type === "secondary",
        has_email: !!student?.email,
      });
      await save({...data});
      setDirty(false);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch(e) { setError(e.message); }
    setSaving(false);
  };

  return (
    <div style={{ ...styles.card, marginBottom: "16px", padding: "20px" }}>
      <h3 style={{ margin: "0 0 16px", fontSize: "16px" }}>
        {compact ? `Availability — ${student?.name || ""}` : "Availability"}
      </h3>

      <Field label="When are you available?">
        <AvailabilityEditor value={availability} onChange={v => { setAvailability(v); setDirty(true); }} />
      </Field>

      {error && <div style={{ color: T.warn, fontSize: "13px", marginBottom: "10px" }}>⚠ {error}</div>}
      <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
        <button onClick={saveAvailability} disabled={saving || !studentId || !dirty}
          style={{ ...styles.btnPrimary, opacity: (saving || !studentId || !dirty) ? 0.4 : 1 }}>
          {saving ? "Saving…" : "Save availability"}
        </button>
        {saved && <span style={{ fontSize: "13px", color: T.success, fontWeight: 600 }}>✓ Availability saved</span>}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════
// ADMIN: PLANNER
// ═══════════════════════════════════════════════
const DURATIONS = [
  { label: "30 min", slots: 2,  hours: 0.5 },
  { label: "45 min", slots: 3,  hours: 0.75 },
  { label: "1 hour", slots: 4,  hours: 1 },
  { label: "1.5 hr", slots: 6,  hours: 1.5 },
  { label: "2 hours", slots: 8,  hours: 2 },
  { label: "2.5 hr", slots: 10, hours: 2.5 },
  { label: "3 hours", slots: 12, hours: 3 },
];
const TRAVEL_SLOTS = 3; // 45 min between in-person lessons

const getWeekKey = (weekStart) => {
  const d = new Date(weekStart);
  const jan4 = new Date(d.getFullYear(), 0, 4);
  const weekNum = Math.ceil(((d - jan4) / 86400000 + jan4.getDay() + 1) / 7);
  return `planner-${d.getFullYear()}-W${String(weekNum).padStart(2,"0")}`;
};

// ─── Quick Lesson Modal (calendar click-to-create / click-to-edit) ───
function QuickLessonModal({ lesson, prefillDate, prefillTime, data, save, onClose }) {
  const isEdit = !!lesson;
  const [form, setForm] = React.useState(() => isEdit ? {
    date: lesson.date || "", time: lesson.time || "09:00", duration: lesson.duration || 60,
    student_ids: lesson.student_ids || [], credit_source: lesson.credit_source || {},
    bill_to: lesson.bill_to || "", type: lesson.type || "private",
    status: lesson.status || "scheduled", title: lesson.title || "", notes: lesson.notes || "",
  } : {
    date: prefillDate || today(), time: prefillTime || "09:00", duration: 60,
    student_ids: [], credit_source: {}, bill_to: "", type: "private", status: "scheduled", title: "", notes: "",
  });
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState("");
  const [confirmDel, setConfirmDel] = React.useState(false);
  const [sendConfirmation, setSendConfirmation] = React.useState(false);

  const attendees = (data.students || []).filter(s => s.active !== false && canAttend(s.type))
    .sort((a, b) => a.name.localeCompare(b.name));

  const toggleStudent = (id) => {
    setForm(f => {
      const already = f.student_ids.includes(id);
      const ids = already ? f.student_ids.filter(i => i !== id) : [...f.student_ids, id];
      const cs = { ...f.credit_source };
      if (!already) { const s = data.students.find(st => st.id === id); const payers = getPossiblePayers(s, data.students); cs[id] = payers[0]?.id || id; }
      else { delete cs[id]; }
      return { ...f, student_ids: ids, credit_source: cs, bill_to: deriveBillTo(cs, f.bill_to) };
    });
  };

  const handleSave = async () => {
    if (!form.date) { setErr("Date is required."); return; }
    if (!form.time) { setErr("Time is required."); return; }
    if (form.student_ids.length === 0) { setErr("Select at least one attendee."); return; }
    setBusy(true); setErr("");
    try {
      const names = form.student_ids.map(id => (data.students || []).find(s => s.id === id)?.name || "?").join(", ");
      if (isEdit) {
        await api.patch(`/lessons/${lesson.id}`, { ...form, send_confirmation: sendConfirmation });
        await api.post("/audit", { action: "contact_changed", detail: `Session updated — ${names} on ${form.date}` });
      } else {
        await api.post("/lessons", { ...form, send_confirmation: sendConfirmation });
        await api.post("/audit", { action: "lesson_created", detail: `Session created — ${names} on ${form.date}` });
      }
      await save({ ...data }); onClose();
    } catch(e) { setErr(e.message); }
    setBusy(false);
  };

  const handleDelete = async () => {
    if (!confirmDel) { setConfirmDel(true); return; }
    setBusy(true);
    try {
      await api.del(`/lessons/${lesson.id}`);
      await api.post("/audit", { action: "lesson_deleted", detail: `Session deleted` });
      await save({ ...data }); onClose();
    } catch(e) { setErr(e.message); }
    setBusy(false);
  };

  const QDURS = [30, 45, 60, 75, 90, 120, 150, 180];
  return (
    <Modal open onClose={onClose} title={isEdit ? "Edit session" : "New session"}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 16px" }}>
        <Field label="Date"><Input type="date" value={form.date} onChange={e => setForm(f => ({...f, date: e.target.value}))} /></Field>
        <Field label="Time"><TimePicker value={form.time} onChange={e => setForm(f => ({...f, time: e.target.value}))} /></Field>
      </div>
      <Field label="Duration">
        <select value={form.duration} onChange={e => setForm(f => ({...f, duration: Number(e.target.value)}))} style={styles.input}>
          {QDURS.map(d => <option key={d} value={d}>{d < 60 ? `${d} min` : d === 60 ? "1 hour" : d % 60 === 0 ? `${d/60} hours` : `${Math.floor(d/60)}h ${d%60}m`}</option>)}
        </select>
      </Field>
      <Field label="Attendees">
        <div style={{ display: "flex", flexWrap: "wrap", gap: "5px", marginTop: "4px" }}>
          {attendees.length === 0 ? <span style={{ fontSize: "13px", color: T.textMuted }}>No contacts yet.</span>
            : attendees.map(s => {
              const sel = form.student_ids.includes(s.id);
              return (
                <button key={s.id} onClick={() => toggleStudent(s.id)}
                  style={{ ...baseBtn, fontSize: "12px", padding: "4px 10px", transform: "none", boxShadow: "none",
                    background: sel ? T.accent : "#fff", color: sel ? "#fff" : T.text,
                    border: `1px solid ${sel ? T.accent : T.border}`, borderRadius: "20px" }}>
                  {sel ? "✓ " : ""}{s.name}
                </button>
              );
            })}
        </div>
      </Field>
      <Field label="Title (optional)">
        <Input value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} placeholder="e.g. Maths, Piano, Conversation…" />
      </Field>
      {err && <div style={{ color: T.warn, fontSize: "12px", marginBottom: "8px" }}>{err}</div>}
      <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", color: T.textMuted, marginBottom: "12px", cursor: "pointer" }}>
        <input type="checkbox" checked={sendConfirmation} onChange={e => setSendConfirmation(e.target.checked)} />
        Send confirmation email to {form.student_ids.length > 0 ? form.student_ids.map(id => (data.students||[]).find(s=>s.id===id)?.name||"?").join(", ") : "attendees"}
      </label>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>{isEdit && <button onClick={handleDelete} disabled={busy} style={{ ...styles.btnGhost, color: T.warn, fontSize: "13px" }}>{confirmDel ? "Confirm delete?" : "Delete"}</button>}</div>
        <div style={{ display: "flex", gap: "8px" }}>
          <button onClick={onClose} style={styles.btnSecondary}>Cancel</button>
          <button onClick={handleSave} disabled={busy} style={styles.btnPrimary}>{busy ? "Saving…" : isEdit ? "Save changes" : "Create session"}</button>
        </div>
      </div>
    </Modal>
  );
}

function AdminPlanner({ data, save, setTab, setPlannerPrefill, googleConnected, user }) {
  const isAdmin = user?.role === "admin";
  // ── Calendar constants ──
  const CAL_START = 6, CAL_END = 22, CAL_HOUR_H = 56, CAL_TIME_W = 44;
  const CAL_TOTAL_H = (CAL_END - CAL_START) * CAL_HOUR_H;
  const CAL_HOURS = Array.from({length: CAL_END - CAL_START}, (_, i) => CAL_START + i);

  // ── State ──
  const [calView, setCalView] = React.useState("week");
  const [calendarMonth, setCalendarMonth] = React.useState(today().slice(0, 7));
  const [selectedCalDay, setSelectedCalDay] = React.useState(null);
  const mobile = useIsMobile(640);
  const [weekOffset, setWeekOffset] = React.useState(0);
  const [draggingId, setDraggingId] = React.useState(null);
  const [dragOver, setDragOver] = React.useState(null);
  const [calSaving, setCalSaving] = React.useState(false);
  const [modal, setModal] = React.useState(null);
  const [showScheduler, setShowScheduler] = React.useState(false);
  const [showHelp, setShowHelp] = React.useState(false);
  const [editingStudent, setEditingStudent] = React.useState(null);
  const [editingLesson, setEditingLesson] = React.useState(null);
  const [earliestStart, setEarliestStart] = React.useState("");
  const [latestEnd, setLatestEnd] = React.useState("");
  const [travelMins, setTravelMins] = React.useState(45);
  const [showAvail, setShowAvail] = React.useState(false);
  const [teacherAvail, setTeacherAvail] = React.useState(() => {
    try { return data.settings?.teacher_availability ? JSON.parse(data.settings.teacher_availability) : []; } catch { return []; }
  });
  const [savingAvail, setSavingAvail] = React.useState(false);
  const [savedAvail, setSavedAvail] = React.useState(false);
  const [lessons, setLessons] = React.useState([]);
  const [generated, setGenerated] = React.useState(false);
  const [loadedWeek, setLoadedWeek] = React.useState(null);
  const [showGCalInfo, setShowGCalInfo] = React.useState(false);
  const [showWeekend, setShowWeekend] = React.useState(() => {
    try { return localStorage.getItem("cal_show_weekend") !== "false"; } catch { return true; }
  });
  // Drag offset ref — tracks where in the block the drag started so drop lands at top of block
  const dragOffsetY = React.useRef(0);
  const dragOverRef = React.useRef(null); // mirror of dragOver state for use in async/closure contexts
  const calScrollRef = React.useRef(null); // ref on the scrollable calendar body (for touch drag)
  const touchStartCoords = React.useRef(null);
  const touchDragActive = React.useRef(false);

  const weekStart = React.useMemo(() => {
    const ws = getWeekStart(today());
    const d = new Date(ws);
    d.setDate(d.getDate() + weekOffset * 7);
    return d.toISOString().slice(0,10);
  }, [weekOffset]);

  const weekKey = React.useMemo(() => getWeekKey(weekStart), [weekStart]);
  const weekDates = React.useMemo(() => Array.from({length: 7}, (_, i) => addDaysToDate(weekStart, i)), [weekStart]);
  const weekLessons = React.useMemo(() => (data.lessons || []).filter(l => l.date >= weekStart && l.date <= weekDates[6]), [data.lessons, weekStart, weekDates]);
  const visibleDates = React.useMemo(() => showWeekend ? weekDates : weekDates.slice(0, 5), [weekDates, showWeekend]);
  const toggleWeekend = () => setShowWeekend(v => {
    const next = !v;
    try { localStorage.setItem("cal_show_weekend", String(next)); } catch {}
    return next;
  });

  // ── Calendar helpers ──
  const calTimeToY = (time) => {
    if (!time) return 0;
    const [h, m] = time.split(":").map(Number);
    return (h + m / 60 - CAL_START) * CAL_HOUR_H;
  };
  const calYToSnappedTime = (y) => {
    const rawMins = (y / CAL_HOUR_H + CAL_START) * 60;
    const snapped = Math.round(rawMins / 15) * 15;
    const h = Math.min(CAL_END - 1, Math.max(CAL_START, Math.floor(snapped / 60)));
    const m = snapped % 60;
    return `${String(h).padStart(2, "0")}:${String(m >= 60 ? 0 : m).padStart(2, "0")}`;
  };
  const calGetNames = (lesson) => {
    const ids = lesson.student_ids || [];
    if (ids.length === 0) return "No attendees";
    return ids.map(id => (data.students || []).find(s => s.id === id)?.name || "?").join(", ");
  };
  const getLessonColors = (lesson) => {
    const st = effectiveStatus(lesson);
    if (st === "cancelled") return { bg: T.warnLight, border: T.warn, text: T.warn };
    if (st === "completed") return { bg: "#F0FDF4", border: T.success, text: "#065F46" };
    return { bg: T.accentLight, border: T.accent, text: T.accent };
  };

  // ── Drag handlers (desktop HTML5 drag + mobile touch) ──
  const handleDragStart = (e, lesson) => {
    setDraggingId(lesson.id);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", lesson.id);
    // Capture where in the block the drag started so the block's TOP lands correctly on drop
    dragOffsetY.current = e.nativeEvent.offsetY;
  };
  const handleDragOver = (e, dayIndex) => {
    e.preventDefault(); e.dataTransfer.dropEffect = "move";
    const rect = e.currentTarget.getBoundingClientRect();
    // Subtract dragOffsetY so the block top, not the cursor, determines the snapped time
    const newDO = { day: dayIndex, time: calYToSnappedTime(Math.max(0, e.clientY - rect.top - dragOffsetY.current)) };
    dragOverRef.current = newDO;
    setDragOver(newDO);
  };
  const handleDragEnd = () => { setDraggingId(null); setDragOver(null); dragOverRef.current = null; };
  const handleDrop = async (e, dayIndex) => {
    e.preventDefault();
    const currentDO = dragOverRef.current;
    if (!draggingId || !currentDO) { handleDragEnd(); return; }
    const lesson = (data.lessons || []).find(l => l.id === draggingId);
    if (!lesson) { handleDragEnd(); return; }
    const newDate = weekDates[dayIndex], newTime = currentDO.time;
    if (newDate === lesson.date && newTime === lesson.time) { handleDragEnd(); return; }
    setCalSaving(true);
    try {
      await api.patch(`/lessons/${draggingId}`, { date: newDate, time: newTime });
      await api.post("/audit", { action: "contact_changed", detail: `Session rescheduled to ${newDate} at ${newTime}` });
      await save({ ...data });
    } catch(err) { alert("Error moving session: " + err.message); }
    setCalSaving(false); handleDragEnd();
  };
  const handleColumnClick = (e, dayIndex) => {
    if (touchDragActive.current) return; // don't open modal at end of a touch drag
    const rect = e.currentTarget.getBoundingClientRect();
    setModal({ prefillDate: weekDates[dayIndex], prefillTime: calYToSnappedTime(Math.max(0, e.clientY - rect.top)) });
  };
  const draggingLesson = draggingId ? (data.lessons || []).find(l => l.id === draggingId) : null;

  // ── Touch drag (mobile) ──
  // document-level touchmove/touchend fire on the original element, so we attach globally when dragging
  React.useEffect(() => {
    if (!draggingId || !calScrollRef.current) return;
    const onTouchMove = (e) => {
      const touch = e.touches[0];
      const dx = touch.clientX - (touchStartCoords.current?.x ?? touch.clientX);
      const dy = touch.clientY - (touchStartCoords.current?.y ?? touch.clientY);
      // Only commit to drag mode once finger moves > 8px (allows taps to pass through)
      if (!touchDragActive.current && Math.sqrt(dx * dx + dy * dy) < 8) return;
      touchDragActive.current = true;
      e.preventDefault();
      const scrollEl = calScrollRef.current;
      if (!scrollEl) return;
      const rect = scrollEl.getBoundingClientRect();
      const numCols = showWeekend ? 7 : 5;
      const contentX = touch.clientX - rect.left - CAL_TIME_W;
      const contentW = rect.width - CAL_TIME_W;
      const dayIndex = Math.min(numCols - 1, Math.max(0, Math.floor((contentX / contentW) * numCols)));
      // Y within the scrollable content (accounts for scroll position)
      const yInContent = touch.clientY - rect.top + scrollEl.scrollTop - dragOffsetY.current;
      const newDO = { day: dayIndex, time: calYToSnappedTime(Math.max(0, yInContent)) };
      dragOverRef.current = newDO;
      setDragOver(newDO);
    };
    const onTouchEnd = async (e) => {
      const wasDrag = touchDragActive.current;
      const currentDO = dragOverRef.current;
      const currentId = draggingId;
      touchDragActive.current = false;
      dragOverRef.current = null;
      touchStartCoords.current = null;
      setDraggingId(null);
      setDragOver(null);
      if (!wasDrag || !currentDO || !currentId) return;
      e.preventDefault(); // prevent tap-click from firing after a real drag
      const lesson = (data.lessons || []).find(l => l.id === currentId);
      if (!lesson) return;
      const newDate = weekDates[currentDO.day];
      const newTime = currentDO.time;
      if (!newDate || (newDate === lesson.date && newTime === lesson.time)) return;
      setCalSaving(true);
      try {
        await api.patch(`/lessons/${currentId}`, { date: newDate, time: newTime });
        await api.post("/audit", { action: "contact_changed", detail: `Session rescheduled to ${newDate} at ${newTime}` });
        await save({ ...data });
      } catch(err) { alert("Error moving session: " + err.message); }
      setCalSaving(false);
    };
    document.addEventListener("touchmove", onTouchMove, { passive: false });
    document.addEventListener("touchend", onTouchEnd);
    return () => {
      document.removeEventListener("touchmove", onTouchMove);
      document.removeEventListener("touchend", onTouchEnd);
    };
  }, [draggingId, weekDates, showWeekend]); // eslint-disable-line

  // ── Scheduler: save availability ──
  const saveTeacherAvail = async () => {
    setSavingAvail(true);
    try {
      await api.patch("/settings", { teacher_availability: JSON.stringify(teacherAvail) });
      await save({ ...data });
      setSavedAvail(true);
      setTimeout(() => setSavedAvail(false), 2500);
    } catch(e) { alert(e.message); }
    setSavingAvail(false);
  };

  // Load saved plan when week changes
  React.useEffect(() => {
    if (loadedWeek === weekKey) return;
    setLoadedWeek(weekKey);
    try {
      const saved = localStorage.getItem(weekKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        setLessons(parsed.lessons || []);
        setEarliestStart(parsed.earliestStart || "");
        setLatestEnd(parsed.latestEnd || "");
        setGenerated(parsed.generated || false);
      } else {
        setLessons([]);
        setEarliestStart("");
        setLatestEnd("");
        setGenerated(false);
      }
    } catch { setLessons([]); }
  }, [weekKey, loadedWeek]);

  // Auto-save whenever lessons/constraints change
  React.useEffect(() => {
    if (loadedWeek !== weekKey) return;
    try {
      localStorage.setItem(weekKey, JSON.stringify({ lessons, earliestStart, latestEnd, generated }));
    } catch {}
  }, [lessons, earliestStart, latestEnd, generated, weekKey, loadedWeek]);

  const payingStudents = data.students.filter(s => isPayingType(s.type) && s.active !== false);

  const addLesson = () => {
    const firstStudent = payingStudents[0];
    setLessons(ls => [...ls, {
      id: uid(), studentId: firstStudent?.id || "", durationSlots: 4,
      dayLock: -1, assignedDay: null, assignedSlot: null, status: "pending",
    }]);
    setGenerated(false);
  };

  const updateLesson = (id, patch) => {
    setLessons(ls => ls.map(l => l.id === id ? { ...l, ...patch, status: "pending" } : l));
    setGenerated(false);
  };

  const removeLesson = (id) => setLessons(ls => ls.filter(l => l.id !== id));

  // ── Scheduler ──
  const generate = () => {
    const travelSlots = Math.max(1, Math.round(travelMins / 15));
    const minSlot = earliestStart ? timeToSlot(earliestStart) : 0;
    const maxSlot = latestEnd ? timeToSlot(latestEnd) : TOTAL_SLOTS;

    // Build availability maps per student
    const availMaps = {};
    payingStudents.forEach(s => {
      let rules = [];
      try { rules = s.availability ? JSON.parse(s.availability) : []; } catch {}
      const map = {}; // "day-slot" -> pref
      rules.forEach(rule => {
        expandRule(rule, weekStart).forEach(({ day, slot, pref }) => {
          if (slot >= minSlot && slot < maxSlot) map[`${day}-${slot}`] = pref;
        });
      });
      availMaps[s.id] = map;
    });

    // Track occupied slots across all students: "day-slot" -> true
    const occupied = {};

    const markOccupied = (day, startSlot, durationSlots, studentLocation) => {
      for (let s = startSlot; s < startSlot + durationSlots; s++) occupied[`${day}-${s}`] = true;
      // Add travel buffer for in-person lessons
      if (studentLocation?.type !== "online") {
        for (let s = startSlot + durationSlots; s < startSlot + durationSlots + travelSlots; s++) {
          occupied[`${day}-${s}`] = true;
        }
      }
    };

    const findSlot = (studentId, durationSlots, dayLock) => {
      const availMap = availMaps[studentId] || {};
      const student = payingStudents.find(s => s.id === studentId);
      let loc = null;
      try { loc = student?.location ? JSON.parse(student.location) : null; } catch {}

      const daysToTry = dayLock >= 0 ? [dayLock] : [0,1,2,3,4,5,6];

      // Try preferred slots first, then available
      for (const prefLevel of ["preferred", "available", "any"]) {
        for (const day of daysToTry) {
          for (let slot = minSlot; slot <= maxSlot - durationSlots; slot++) {
            // Check if block fits
            let fits = true;
            let blockPref = "preferred";
            for (let s = slot; s < slot + durationSlots; s++) {
              if (occupied[`${day}-${s}`]) { fits = false; break; }
              const p = availMap[`${day}-${s}`];
              if (prefLevel !== "any" && !p) { fits = false; break; }
              if (p === "available") blockPref = "available";
            }
            if (!fits) continue;
            if (prefLevel === "preferred" && blockPref !== "preferred") continue;
            if (prefLevel === "available" && blockPref === "preferred") continue;
            return { day, slot, loc };
          }
        }
      }
      return null;
    };

    // Sort lessons: day-locked first, then by student location to cluster travel
    const sorted = [...lessons].sort((a, b) => {
      if (a.dayLock >= 0 && b.dayLock < 0) return -1;
      if (b.dayLock >= 0 && a.dayLock < 0) return 1;
      return 0;
    });

    const result = sorted.map(lesson => {
      const found = findSlot(lesson.studentId, lesson.durationSlots, lesson.dayLock);
      if (found) {
        markOccupied(found.day, found.slot, lesson.durationSlots, found.loc);
        return { ...lesson, assignedDay: found.day, assignedSlot: found.slot, status: "placed" };
      }
      return { ...lesson, assignedDay: null, assignedSlot: null, status: "unplaced" };
    });

    // Restore original order
    const resultMap = Object.fromEntries(result.map(l => [l.id, l]));
    setLessons(lessons.map(l => resultMap[l.id] || l));
    setGenerated(true);
  };

  const placedLessons = lessons.filter(l => l.status === "placed");
  const unplacedLessons = lessons.filter(l => l.status === "unplaced");

  // Group placed lessons by day for timetable view
  const byDay = {};
  placedLessons.forEach(l => {
    if (!byDay[l.assignedDay]) byDay[l.assignedDay] = [];
    byDay[l.assignedDay].push(l);
  });
  Object.values(byDay).forEach(arr => arr.sort((a,b) => a.assignedSlot - b.assignedSlot));

  const getStudent = (id) => payingStudents.find(s => s.id === id);
  const getDuration = (slots) => DURATIONS.find(d => d.slots === slots) || DURATIONS[2];

  const [creatingLessonId, setCreatingLessonId] = React.useState(null);
  const [createdLessonIds, setCreatedLessonIds] = React.useState(new Set());

  const createFromPlan = async (lesson) => {
    if (creatingLessonId === lesson.id || createdLessonIds.has(lesson.id)) return;
    setCreatingLessonId(lesson.id);
    try {
      const lessonData = {
        type: "private",
        status: "scheduled",
        student_ids: [lesson.studentId],
        credit_source: { [lesson.studentId]: lesson.studentId },
        date: addDaysToDate(weekStart, lesson.assignedDay),
        time: slotToTime(lesson.assignedSlot),
        duration: lesson.durationSlots * 15,
        title: "",
        notes: "",
      };
      await api.post("/lessons", lessonData);
      await api.post("/audit", { action: "lesson_created", detail: `Lesson from planner - ${getStudent(lesson.studentId)?.name || "Unknown"} on ${lessonData.date}` });
      await save({ ...data });
      setCreatedLessonIds(prev => new Set([...prev, lesson.id]));
    } catch (e) {
      alert("Error saving session: " + e.message);
    }
    setCreatingLessonId(null);
  };

  return (
    <div style={{ animation: "fadeIn 0.2s ease", maxWidth: "900px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px", flexWrap: "wrap", gap: "8px" }}>
        <h2 style={{ fontSize: "22px", fontWeight: 700, margin: 0, fontFamily: T.font }}>Calendar</h2>
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          {calSaving && <span style={{ fontSize: "12px", color: T.textMuted }}>Saving…</span>}
          <div style={{ display: "flex", border: `1px solid ${T.border}`, borderRadius: T.radius, overflow: "hidden" }}>
            {[{ v: "week", label: "Week" }, { v: "month", label: "Month" }].map(({ v, label }) => (
              <button key={v} onClick={() => setCalView(v)} style={{ ...baseBtn, padding: "6px 10px", background: calView === v ? T.accentLight : "transparent", color: calView === v ? T.accent : T.textMuted, borderRadius: 0 }}>{label}</button>
            ))}
          </div>
          <button onClick={() => setModal({ prefillDate: today() })} style={styles.btnPrimary}><Icon d={Icons.plus} size={15} /> Add Session</button>
        </div>
      </div>
      <p style={{ fontSize: "12px", color: T.textMuted, marginBottom: "10px" }}>
        {calView === "week" ? "Click any slot to add at a specific time · Drag sessions to reschedule" : "Click any day to add a session · Click a session to edit"}
      </p>
      <div style={{ display: "inline-flex", alignItems: "center", gap: "6px", marginBottom: "16px", position: "relative" }}>
        <button onClick={() => setTab("settings")} style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "11px", color: googleConnected ? T.accent : "#6366F1", background: googleConnected ? T.accentLight : "#EEF2FF", border: `1px solid ${googleConnected ? "#99F6E4" : "#C7D2FE"}`, borderRadius: "20px", padding: "3px 10px", cursor: "pointer" }}>
          <span>🗓</span> {googleConnected ? "Google Calendar connected — Settings →" : "Google Calendar sync — connect in Settings →"}
        </button>
        <button onClick={() => setShowGCalInfo(v => !v)} style={{ width: "18px", height: "18px", borderRadius: "50%", background: T.border, border: "none", color: T.textMuted, fontSize: "11px", fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>?</button>
        {showGCalInfo && (
          <div style={{ position: "absolute", top: "26px", left: 0, zIndex: 50, background: "#fff", border: `1px solid ${T.border}`, borderRadius: "8px", boxShadow: T.shadowLg, padding: "12px 14px", width: "300px", fontSize: "12px", color: T.text, lineHeight: 1.6 }}>
            <div style={{ fontWeight: 700, marginBottom: "6px", fontSize: "13px" }}>Google Calendar sync</div>
            <ul style={{ margin: 0, paddingLeft: "16px", color: T.textMuted }}>
              <li>Sessions you <strong>create, edit, or delete</strong> after connecting are synced automatically.</li>
              <li>Existing sessions are <strong>not</strong> synced retroactively.</li>
              <li>After connecting, go to <strong>Settings</strong> to choose which calendar events are added to.</li>
            </ul>
            <button onClick={() => setShowGCalInfo(false)} style={{ marginTop: "10px", fontSize: "11px", color: T.accent, background: "none", border: "none", cursor: "pointer", padding: 0 }}>Close</button>
          </div>
        )}
      </div>

      {calView === "week" && <>
      {/* Week navigator */}
      <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "6px" }}>
        <button onClick={() => { setWeekOffset(w => w - 1); setLoadedWeek(null); }} style={{ ...styles.btnSecondary, flexShrink: 0 }}>← Prev</button>
        <div style={{ fontSize: "12px", fontWeight: 600, color: T.text, flex: 1, textAlign: "center", minWidth: 0 }}>
          {new Date(weekStart).toLocaleDateString("en-GB", { day: "numeric", month: "short" })} — {new Date(visibleDates[visibleDates.length - 1]).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
        </div>
        <button onClick={() => { setWeekOffset(0); setLoadedWeek(null); }} style={{ ...styles.btnGhost, fontSize: "12px", flexShrink: 0 }}>Today</button>
        <button onClick={() => { setWeekOffset(w => w + 1); setLoadedWeek(null); }} style={{ ...styles.btnSecondary, flexShrink: 0 }}>Next →</button>
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: "10px" }}>
        <button onClick={toggleWeekend} style={{ ...styles.btnGhost, fontSize: "12px", padding: "3px 10px", color: T.textMuted }}>
          {showWeekend ? "Hide weekend" : "Show weekend"}
        </button>
      </div>

      {/* ── Calendar grid ── */}
      <div style={{ ...styles.card, padding: 0, overflow: "hidden", marginBottom: "20px" }}>
        {/* Day header row */}
        <div style={{ display: "flex", borderBottom: `2px solid ${T.border}`, background: T.surface }}>
          <div style={{ width: CAL_TIME_W, flexShrink: 0 }} />
          {visibleDates.map((date, i) => {
            const isToday = date === today();
            const dayAbbr = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"][i];
            const dayNum = new Date(date).getDate();
            return (
              <div key={i} style={{ flex: 1, textAlign: "center", padding: "6px 2px 8px", borderLeft: `1px solid ${T.border}`, minWidth: 0 }}>
                <div style={{ fontSize: "10px", fontWeight: 700, color: isToday ? T.accent : T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px" }}>{dayAbbr}</div>
                <div style={{ width: "26px", height: "26px", borderRadius: "50%", background: isToday ? T.accent : "transparent", color: isToday ? "#fff" : T.text, fontSize: "14px", fontWeight: isToday ? 700 : 400, display: "flex", alignItems: "center", justifyContent: "center", margin: "3px auto 0" }}>{dayNum}</div>
              </div>
            );
          })}
        </div>
        {/* Scrollable time body */}
        <div ref={calScrollRef} style={{ overflowY: "auto", maxHeight: "580px" }}>
          <div style={{ display: "flex" }}>
            {/* Time labels */}
            <div style={{ width: CAL_TIME_W, flexShrink: 0, position: "relative", height: CAL_TOTAL_H, borderRight: `1px solid ${T.border}`, background: T.surface }}>
              {CAL_HOURS.map(h => (
                <div key={h} style={{ position: "absolute", top: (h - CAL_START) * CAL_HOUR_H - 8, width: "100%", paddingRight: "6px", textAlign: "right", fontSize: "10px", color: T.textLight, userSelect: "none" }}>
                  {h === 12 ? "12pm" : h < 12 ? `${h}am` : `${h - 12}pm`}
                </div>
              ))}
            </div>
            {/* Day columns */}
            {visibleDates.map((date, dayIndex) => {
              const dayLessons = weekLessons.filter(l => l.date === date);
              const isToday = date === today();
              const isDragTarget = dragOver?.day === dayIndex;
              const isWeekendCol = dayIndex >= 5; // Sat/Sun — subtle tint
              return (
                <div key={dayIndex}
                  style={{ flex: 1, position: "relative", height: CAL_TOTAL_H, borderLeft: `1px solid ${T.border}`, background: isToday ? `${T.accentLight}55` : isWeekendCol ? `${T.surfaceAlt}88` : "transparent", cursor: "crosshair", minWidth: 0 }}
                  onDragOver={(e) => handleDragOver(e, dayIndex)}
                  onDrop={(e) => handleDrop(e, dayIndex)}
                  onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) { setDragOver(null); dragOverRef.current = null; } }}
                  onClick={(e) => handleColumnClick(e, dayIndex)}
                >
                  {/* Hour + half-hour lines */}
                  {CAL_HOURS.map(h => (
                    <React.Fragment key={h}>
                      <div style={{ position: "absolute", top: (h - CAL_START) * CAL_HOUR_H, left: 0, right: 0, borderTop: `1px solid ${T.border}`, pointerEvents: "none" }} />
                      <div style={{ position: "absolute", top: (h - CAL_START) * CAL_HOUR_H + CAL_HOUR_H / 2, left: 0, right: 0, borderTop: `1px dashed ${T.border}`, opacity: 0.4, pointerEvents: "none" }} />
                    </React.Fragment>
                  ))}
                  {/* Session blocks */}
                  {dayLessons.map(lesson => {
                    const colors = getLessonColors(lesson);
                    const top = calTimeToY(lesson.time || "00:00");
                    const height = Math.max(22, ((lesson.duration || 60) / 60) * CAL_HOUR_H);
                    const isDragging = draggingId === lesson.id;
                    return (
                      <div key={lesson.id}
                        draggable
                        onDragStart={(e) => { e.stopPropagation(); handleDragStart(e, lesson); }}
                        onDragEnd={handleDragEnd}
                        onClick={(e) => { e.stopPropagation(); setModal({ lesson }); }}
                        onTouchStart={(e) => {
                          e.stopPropagation();
                          const touch = e.touches[0];
                          const rect = e.currentTarget.getBoundingClientRect();
                          dragOffsetY.current = touch.clientY - rect.top;
                          touchStartCoords.current = { x: touch.clientX, y: touch.clientY };
                          touchDragActive.current = false;
                          setDraggingId(lesson.id);
                        }}
                        style={{ position: "absolute", top: top + 1, left: "2px", right: "2px", height: height - 2, background: colors.bg, border: `1px solid ${colors.border}`, borderLeft: `3px solid ${colors.border}`, borderRadius: "4px", padding: "2px 5px", cursor: isDragging ? "grabbing" : "grab", opacity: isDragging ? 0.25 : 1, zIndex: isDragging ? 0 : 2, overflow: "hidden", userSelect: "none", touchAction: "none" }}>
                        <div style={{ fontSize: "10px", fontWeight: 700, color: colors.text, lineHeight: 1.3, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{fmtTime(lesson.time)}</div>
                        {height > 38 && <div style={{ fontSize: "10px", color: colors.text + "cc", lineHeight: 1.3, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{calGetNames(lesson)}</div>}
                      </div>
                    );
                  })}
                  {/* Drop ghost */}
                  {isDragTarget && draggingLesson && dragOver && (
                    <div style={{ position: "absolute", top: calTimeToY(dragOver.time) + 1, left: "2px", right: "2px", height: Math.max(22, ((draggingLesson.duration || 60) / 60) * CAL_HOUR_H) - 2, background: `${T.accent}18`, border: `2px dashed ${T.accent}`, borderRadius: "4px", pointerEvents: "none", zIndex: 3 }}>
                      <div style={{ fontSize: "10px", color: T.accent, padding: "2px 4px", fontWeight: 700 }}>{dragOver.time}</div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      </>}

      {calView === "month" && (() => {
        const [cy, cm] = calendarMonth.split("-").map(Number);
        const firstDay = new Date(cy, cm - 1, 1);
        const daysInMonth = new Date(cy, cm, 0).getDate();
        const startOffset = (firstDay.getDay() + 6) % 7;
        const cells = [];
        for (let i = 0; i < startOffset; i++) cells.push(null);
        for (let d = 1; d <= daysInMonth; d++) cells.push(`${calendarMonth}-${String(d).padStart(2, "0")}`);
        while (cells.length % 7 !== 0) cells.push(null);
        const monthLessons = (data.lessons || []).filter(l => l.date?.startsWith(calendarMonth));
        const todayStr = today();
        const prevM = () => { const d = new Date(cy, cm - 2, 1); setCalendarMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`); setSelectedCalDay(null); };
        const nextM = () => { const d = new Date(cy, cm, 1); setCalendarMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`); setSelectedCalDay(null); };
        const fmtDur = (m) => { if (!m) return ""; const h = Math.floor(m/60), mn = m%60; return h > 0 ? (mn > 0 ? `${h}h ${mn}m` : `${h}h`) : `${m}m`; };
        const monthHeader = (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "10px" }}>
            <button onClick={prevM} style={{ ...baseBtn, padding: "5px 14px", color: T.textMuted, fontSize: "18px" }}>‹</button>
            <span style={{ fontWeight: 600, fontSize: "15px" }}>{new Date(cy, cm - 1, 1).toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</span>
            <button onClick={nextM} style={{ ...baseBtn, padding: "5px 14px", color: T.textMuted, fontSize: "18px" }}>›</button>
          </div>
        );
        if (mobile) {
          const selDayLessons = selectedCalDay ? monthLessons.filter(l => l.date === selectedCalDay).sort((a,b) => (a.time||"").localeCompare(b.time||"")) : [];
          return (
            <div>
              {monthHeader}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: "1px", background: T.border, borderRadius: T.radius, overflow: "hidden", marginBottom: "10px" }}>
                {["M","T","W","T","F","S","S"].map((d,i) => (
                  <div key={i} style={{ background: T.surfaceAlt, textAlign: "center", padding: "3px 0", fontWeight: 600, color: T.textMuted, fontSize: "9px" }}>{d}</div>
                ))}
                {cells.map((dateStr, i) => {
                  const dayLessons = dateStr ? monthLessons.filter(l => l.date === dateStr) : [];
                  const isToday = dateStr === todayStr;
                  const isSelected = dateStr === selectedCalDay;
                  return (
                    <div key={i} onClick={() => dateStr && setSelectedCalDay(isSelected ? null : dateStr)}
                      style={{ background: isSelected ? T.accentLight : T.surface, minHeight: "40px", padding: "3px 2px", textAlign: "center", cursor: dateStr ? "pointer" : "default" }}>
                      {dateStr && (
                        <>
                          <div style={{ fontWeight: isToday ? 700 : 400, color: isSelected ? T.accent : isToday ? T.accent : T.text, fontSize: "11px", width: "18px", height: "18px", borderRadius: "50%", margin: "0 auto 2px", background: isToday && !isSelected ? T.accentLight : "transparent", display: "flex", alignItems: "center", justifyContent: "center" }}>
                            {parseInt(dateStr.slice(-2))}
                          </div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: "1px", justifyContent: "center" }}>
                            {dayLessons.slice(0, 3).map(l => { const c = getLessonColors(l); return <div key={l.id} style={{ width: "5px", height: "5px", borderRadius: "50%", background: c.border }} />; })}
                            {dayLessons.length > 3 && <div style={{ fontSize: "8px", color: T.textMuted, lineHeight: "5px" }}>+{dayLessons.length - 3}</div>}
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
              {selectedCalDay && (
                <div>
                  <div style={{ fontSize: "12px", fontWeight: 600, color: T.textMuted, marginBottom: "6px" }}>
                    {new Date(selectedCalDay + "T00:00:00").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}
                    {selDayLessons.length === 0 && <span style={{ fontWeight: 400 }}> — no sessions</span>}
                  </div>
                  {selDayLessons.map(l => {
                    const c = getLessonColors(l);
                    const names = calGetNames(l);
                    return (
                      <div key={l.id} onClick={() => setModal({ lesson: l })} style={{ ...styles.card, padding: "8px 12px", marginBottom: "4px", cursor: "pointer" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                          <span style={{ fontWeight: 600, fontSize: "13px" }}>{l.title || l.type}</span>
                          <span style={styles.badge(c.border, c.bg)}>{effectiveStatus(l)}</span>
                        </div>
                        <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "2px" }}>
                          {names}{l.time ? ` · ${fmtTime(l.time)}` : ""}{l.duration ? ` · ${fmtDur(l.duration)}` : ""}
                        </div>
                      </div>
                    );
                  })}
                  <button onClick={() => setModal({ prefillDate: selectedCalDay })} style={{ ...styles.btnSecondary, fontSize: "12px", marginTop: "8px" }}><Icon d={Icons.plus} size={13} /> Add session on this day</button>
                </div>
              )}
            </div>
          );
        }
        return (
          <div>
            {monthHeader}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: "1px", background: T.border, borderRadius: T.radius, overflow: "hidden", fontSize: "11px", marginBottom: "20px" }}>
              {["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].map(d => (
                <div key={d} style={{ background: T.surfaceAlt, textAlign: "center", padding: "4px 0", fontWeight: 600, color: T.textMuted, fontSize: "10px", textTransform: "uppercase", letterSpacing: "0.5px" }}>{d}</div>
              ))}
              {cells.map((dateStr, i) => {
                const dayLessons = dateStr ? monthLessons.filter(l => l.date === dateStr).sort((a,b) => (a.time||"").localeCompare(b.time||"")) : [];
                const isToday = dateStr === todayStr;
                return (
                  <div key={i} onClick={() => dateStr && setModal({ prefillDate: dateStr })}
                    style={{ background: T.surface, minHeight: "80px", padding: "4px", cursor: dateStr ? "pointer" : "default", verticalAlign: "top" }}>
                    {dateStr && (
                      <>
                        <div style={{ fontWeight: isToday ? 700 : 400, color: isToday ? T.accent : T.textMuted, fontSize: "11px", marginBottom: "2px", width: "20px", height: "20px", display: "flex", alignItems: "center", justifyContent: "center", borderRadius: "50%", background: isToday ? T.accentLight : "transparent" }}>
                          {parseInt(dateStr.slice(-2))}
                        </div>
                        {dayLessons.map(l => {
                          const c = getLessonColors(l);
                          const name = calGetNames(l).split(",")[0];
                          return (
                            <div key={l.id} onClick={e => { e.stopPropagation(); setModal({ lesson: l }); }}
                              title={`${l.title || l.type} · ${l.time || ""} · ${fmtDur(l.duration)}`}
                              style={{ background: c.bg, color: c.text, border: `1px solid ${c.border}55`, borderLeft: `3px solid ${c.border}`, borderRadius: "3px", padding: "1px 4px", marginBottom: "2px", cursor: "pointer", fontSize: "10px", fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {l.time ? fmtTime(l.time) + " " : ""}{l.title || name}
                            </div>
                          );
                        })}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* ── Auto-schedule assistant (admin only) ── */}
      {isAdmin && <>
      <div style={{ ...styles.card, marginBottom: "16px", padding: "16px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <div style={{ fontSize: "12px", fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px" }}>✦ Auto-schedule assistant</div>
            <button onClick={(e) => { e.stopPropagation(); setShowHelp(v => !v); }}
              style={{ ...baseBtn, width: "18px", height: "18px", borderRadius: "50%", background: T.border, color: T.textMuted, fontSize: "11px", fontWeight: 700, padding: 0, display: "flex", alignItems: "center", justifyContent: "center", transform: "none", boxShadow: "none" }}>?</button>
          </div>
          <button onClick={() => setShowScheduler(v => !v)} style={{ ...styles.btnGhost, fontSize: "12px", padding: "4px 10px" }}>{showScheduler ? "▲ Hide" : "▼ Open"}</button>
        </div>
        {showHelp && (
          <div style={{ marginTop: "10px", padding: "10px 14px", background: T.surfaceAlt, borderRadius: T.radius, fontSize: "12px", color: T.textMuted, lineHeight: 1.7 }}>
            <strong style={{ color: T.text, display: "block", marginBottom: "4px" }}>How it works</strong>
            Add the sessions you need to schedule, set your availability and each client's (in their contact profile), then hit <em>Generate</em>.
            The tool picks the most logical slots based on everyone's availability, your work hours, and travel time between in-person sessions.
            Review the result, adjust anything, then click <em>+ Save session</em> on each slot to commit — nothing is saved until you do.
          </div>
        )}
        {showScheduler && (
          <div style={{ marginTop: "16px" }}>
            {/* My availability */}
            <div style={{ marginBottom: "14px" }}>
              <button onClick={() => setShowAvail(v => !v)} style={{ ...baseBtn, width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center", transform: "none", boxShadow: "none", background: "transparent", padding: "0 0 8px" }}>
                <div style={{ fontSize: "12px", fontWeight: 600, color: T.text }}>My availability</div>
                <span style={{ color: T.textMuted, fontSize: "12px" }}>{showAvail ? "▲ hide" : "▼ edit"}</span>
              </button>
              {showAvail && (
                <div style={{ marginTop: "8px" }}>
                  <AvailabilityEditor value={teacherAvail} onChange={setTeacherAvail} />
                  <div style={{ marginTop: "12px" }}>
                    <button onClick={saveTeacherAvail} disabled={savingAvail} style={{ ...styles.btnPrimary, background: savedAvail ? `linear-gradient(135deg, ${T.success} 0%, #047857 100%)` : undefined }}>
                      {savingAvail ? "Saving…" : savedAvail ? "✓ Saved!" : "Save availability"}
                    </button>
                  </div>
                </div>
              )}
            </div>
            {/* Constraints */}
            <div style={{ borderTop: `1px solid ${T.border}`, paddingTop: "14px", marginBottom: "14px" }}>
              <div style={{ fontSize: "12px", fontWeight: 600, color: T.text, marginBottom: "10px" }}>Constraints</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "0 12px" }}>
                <Field label="Earliest start"><TimePicker value={earliestStart} onChange={e => setEarliestStart(e.target.value)} /></Field>
                <Field label="Latest end"><TimePicker value={latestEnd} onChange={e => setLatestEnd(e.target.value)} /></Field>
                <Field label="Travel buffer">
                  <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                    <Input type="text" inputMode="numeric" value={travelMins} onChange={e => setTravelMins(Number(e.target.value) || 0)} style={{ width: "60px" }} />
                    <span style={{ fontSize: "12px", color: T.textMuted }}>min</span>
                  </div>
                </Field>
              </div>
            </div>
            {/* Session list */}
            <div style={{ borderTop: `1px solid ${T.border}`, paddingTop: "14px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" }}>
                <div style={{ fontSize: "12px", fontWeight: 600, color: T.text }}>Sessions to schedule</div>
                <button onClick={addLesson} style={{ ...styles.btnSecondary, fontSize: "12px", padding: "5px 12px" }}><Icon d={Icons.plus} size={13} /> Add</button>
              </div>
              {lessons.length === 0 && <div style={{ fontSize: "13px", color: T.textMuted, padding: "8px 0" }}>No sessions added. Click "Add" to start.</div>}
              {lessons.map((lesson) => {
                const student = getStudent(lesson.studentId);
                const statusColor = lesson.status === "placed" ? T.success : lesson.status === "unplaced" ? T.warn : T.textMuted;
                const statusLabel = lesson.status === "placed" ? `${DAY_FULL[lesson.assignedDay]} · ${fmtTime(slotToTime(lesson.assignedSlot))}` : lesson.status === "unplaced" ? "⚠ No slot found" : "Pending";
                return (
                  <div key={lesson.id} style={{ padding: "10px 12px", marginBottom: "6px", borderRadius: T.radius, background: lesson.status === "placed" ? T.successLight : lesson.status === "unplaced" ? T.warnLight : T.surfaceAlt, border: `1px solid ${lesson.status === "placed" ? T.success+"44" : lesson.status === "unplaced" ? T.warn+"44" : T.border}` }}>
                    <div style={{ display: "flex", gap: "8px", alignItems: "flex-start", flexWrap: "wrap" }}>
                      <div style={{ flex: "1 1 130px", minWidth: "110px" }}>
                        <div style={{ fontSize: "10px", fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "3px" }}>Client</div>
                        <select value={lesson.studentId} onChange={e => updateLesson(lesson.id, { studentId: e.target.value })} style={{ ...styles.input, padding: "5px 8px", fontSize: "13px" }}>
                          {payingStudents.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </select>
                      </div>
                      <div style={{ flex: "1 1 80px" }}>
                        <div style={{ fontSize: "10px", fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "3px" }}>Duration</div>
                        <select value={lesson.durationSlots} onChange={e => updateLesson(lesson.id, { durationSlots: Number(e.target.value) })} style={{ ...styles.input, padding: "5px 8px", fontSize: "13px" }}>
                          {DURATIONS.map(d => <option key={d.slots} value={d.slots}>{d.label}</option>)}
                        </select>
                      </div>
                      <div style={{ flex: "1 1 90px" }}>
                        <div style={{ fontSize: "10px", fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "3px" }}>Lock day</div>
                        <select value={lesson.dayLock} onChange={e => updateLesson(lesson.id, { dayLock: Number(e.target.value) })} style={{ ...styles.input, padding: "5px 8px", fontSize: "13px" }}>
                          <option value={-1}>Any day</option>
                          {DAYS.map((d, i) => <option key={i} value={i}>{DAY_FULL[i]}</option>)}
                        </select>
                      </div>
                      <button onClick={() => removeLesson(lesson.id)} style={{ ...styles.btnGhost, padding: "4px 6px", color: T.warn, alignSelf: "flex-end" }}><Icon d={Icons.x} size={15} /></button>
                    </div>
                    {lesson.status !== "pending" && (
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", marginTop: "8px", paddingTop: "8px", borderTop: `1px solid ${statusColor}22` }}>
                        <span style={{ fontSize: "12px", fontWeight: 600, color: statusColor, flex: 1 }}>{statusLabel}</span>
                        {lesson.status === "placed" && <>
                          <button onClick={() => setEditingLesson(lesson)} style={{ ...styles.btnGhost, fontSize: "11px", padding: "3px 8px" }}>✎ Adjust</button>
                          <button onClick={() => createFromPlan(lesson)} disabled={creatingLessonId === lesson.id || createdLessonIds.has(lesson.id)} style={{ ...styles.btnSecondary, fontSize: "11px", padding: "4px 10px", ...(createdLessonIds.has(lesson.id) ? { background: T.successLight, color: T.success, borderColor: T.success } : {}), opacity: creatingLessonId === lesson.id ? 0.6 : 1 }}>
                            {createdLessonIds.has(lesson.id) ? "✓ Saved" : creatingLessonId === lesson.id ? "Saving…" : "+ Save session"}
                          </button>
                        </>}
                      </div>
                    )}
                  </div>
                );
              })}
              {lessons.length > 0 && <button onClick={generate} style={{ ...styles.btnPrimary, width: "100%", justifyContent: "center", marginTop: "8px", padding: "10px" }}>✦ Generate schedule</button>}
            </div>
            {/* Generated timetable */}
            {generated && placedLessons.length > 0 && (
              <div style={{ marginTop: "16px", borderTop: `1px solid ${T.border}`, paddingTop: "14px" }}>
                <div style={{ fontSize: "12px", fontWeight: 700, color: T.accent, marginBottom: "12px" }}>Proposed timetable</div>
                {Object.entries(byDay).sort((a,b) => Number(a[0]) - Number(b[0])).map(([day, dayLessons]) => {
                  const dateStr = addDaysToDate(weekStart, Number(day));
                  return (
                    <div key={day} style={{ marginBottom: "14px" }}>
                      <div style={{ fontSize: "12px", fontWeight: 700, color: T.text, marginBottom: "6px", textTransform: "uppercase", letterSpacing: "0.5px", display: "flex", alignItems: "center", gap: "8px" }}>
                        <span>{DAY_FULL[Number(day)]}</span>
                        <span style={{ fontWeight: 400, color: T.textMuted }}>{new Date(dateStr).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</span>
                      </div>
                      {dayLessons.map(lesson => {
                        const student = getStudent(lesson.studentId);
                        const dur = getDuration(lesson.durationSlots);
                        let loc = null; try { loc = student?.location ? JSON.parse(student.location) : null; } catch {}
                        const endSlot = lesson.assignedSlot + lesson.durationSlots;
                        return (
                          <div key={lesson.id} style={{ padding: "10px 12px", marginBottom: "4px", borderRadius: T.radius, background: T.accentLight, border: `1px solid ${T.accent}33` }}>
                            <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                              <div style={{ fontFamily: T.fontMono, fontSize: "13px", fontWeight: 700, color: T.accent, flexShrink: 0 }}>{fmtTime(slotToTime(lesson.assignedSlot))} – {fmtTime(slotToTime(endSlot))}</div>
                              <Avatar name={student?.name || "?"} colorId={student?.avatar_color} size={24} />
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontSize: "13px", fontWeight: 600 }}>{student?.name || "Unknown"}</div>
                                <div style={{ fontSize: "11px", color: T.textMuted }}>{dur.label}{loc && <span> · {loc.type === "online" ? "Online" : loc.label}</span>}</div>
                              </div>
                            </div>
                            <div style={{ display: "flex", gap: "6px", marginTop: "8px" }}>
                              <button onClick={() => setEditingLesson(lesson)} style={{ ...styles.btnGhost, fontSize: "11px", padding: "4px 10px" }}>✎ Adjust</button>
                              <button onClick={() => createFromPlan(lesson)} disabled={creatingLessonId === lesson.id || createdLessonIds.has(lesson.id)} style={{ ...styles.btnSecondary, fontSize: "11px", padding: "4px 10px", ...(createdLessonIds.has(lesson.id) ? { background: T.successLight, color: T.success, borderColor: T.success } : {}), opacity: creatingLessonId === lesson.id ? 0.6 : 1 }}>
                                {createdLessonIds.has(lesson.id) ? "✓ Saved" : creatingLessonId === lesson.id ? "Saving…" : "+ Save session"}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
                <div style={{ fontSize: "12px", color: T.textMuted, marginTop: "4px" }}>Click <strong>+ Save session</strong> on each slot to commit it.</div>
              </div>
            )}
            {generated && unplacedLessons.length > 0 && (
              <div style={{ marginTop: "12px", padding: "12px 14px", borderRadius: T.radius, background: T.warnLight, border: `1px solid ${T.warn}44` }}>
                <div style={{ fontSize: "12px", fontWeight: 700, color: T.warn, marginBottom: "6px" }}>⚠ {unplacedLessons.length} session{unplacedLessons.length > 1 ? "s" : ""} could not be placed</div>
                {unplacedLessons.map(lesson => { const student = getStudent(lesson.studentId); return <div key={lesson.id} style={{ fontSize: "12px", color: T.text, marginBottom: "3px" }}>{student?.name || "Unknown"} · {getDuration(lesson.durationSlots).label}<span style={{ fontSize: "11px", color: T.textMuted, marginLeft: "8px" }}>{lesson.dayLock >= 0 ? `(locked to ${DAY_FULL[lesson.dayLock]})` : ""} — no available slot found</span></div>; })}
              </div>
            )}
            {/* Client availability */}
            <div style={{ borderTop: `1px solid ${T.border}`, paddingTop: "14px", marginTop: "16px" }}>
              <div style={{ fontSize: "12px", fontWeight: 600, color: T.text, marginBottom: "10px" }}>Client availability</div>
              {payingStudents.length === 0 ? <div style={{ fontSize: "13px", color: T.textMuted }}>No contacts yet.</div> : payingStudents.map(s => {
                let loc = null; try { loc = s.location ? JSON.parse(s.location) : null; } catch {}
                let rules = []; try { rules = s.availability ? JSON.parse(s.availability) : []; } catch {}
                return (
                  <div key={s.id} style={{ display: "flex", alignItems: "center", gap: "10px", padding: "8px 0", borderBottom: `1px solid ${T.border}` }}>
                    <Avatar name={s.name} colorId={s.avatar_color} size={30} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: "13px", fontWeight: 600 }}>{s.name}</div>
                      <div style={{ fontSize: "11px", color: rules.length > 0 ? T.textMuted : T.warn }}>{rules.length > 0 ? (loc ? (loc.type === "online" ? "🌐 Online" : `📍 ${loc.label}`) : "No location") + ` · ${rules.length} rule${rules.length !== 1 ? "s" : ""}` : "⚠ No availability set"}</div>
                    </div>
                    <button onClick={() => setEditingStudent(s)} style={{ ...styles.btnGhost, fontSize: "12px", padding: "4px 8px", flexShrink: 0 }}><Icon d={Icons.edit} size={13} /> Edit</button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
      </>}

      {/* Quick session modal */}
      {modal && <QuickLessonModal lesson={modal.lesson || null} prefillDate={modal.prefillDate} prefillTime={modal.prefillTime} data={data} save={save} onClose={() => setModal(null)} />}

      {/* Adjust planned time modal */}
      <Modal open={!!editingLesson} onClose={() => setEditingLesson(null)} title="Adjust planned time">
        {editingLesson && (() => {
          const student = getStudent(editingLesson.studentId);
          const dur = getDuration(editingLesson.durationSlots);
          return (
            <div>
              <div style={{ fontSize: "13px", color: T.textMuted, marginBottom: "16px" }}>{student?.name} · {dur.label}</div>
              <Field label="Day">
                <select value={editingLesson.assignedDay ?? -1} onChange={e => setEditingLesson(l => ({ ...l, assignedDay: Number(e.target.value) }))} style={styles.input}>
                  {DAYS.map((d, i) => <option key={i} value={i}>{DAY_FULL[i]} · {new Date(addDaysToDate(weekStart, i)).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</option>)}
                </select>
              </Field>
              <Field label="Start time">
                <TimePicker value={editingLesson.assignedSlot !== null ? slotToTime(editingLesson.assignedSlot) : ""} onChange={e => setEditingLesson(l => ({ ...l, assignedSlot: timeToSlot(e.target.value) }))} />
              </Field>
              {editingLesson.assignedSlot !== null && <div style={{ fontSize: "12px", color: T.textMuted, marginBottom: "14px" }}>Ends at {fmtTime(slotToTime(editingLesson.assignedSlot + editingLesson.durationSlots))}</div>}
              <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
                <button onClick={() => setEditingLesson(null)} style={styles.btnSecondary}>Cancel</button>
                <button onClick={() => { setLessons(ls => ls.map(l => l.id === editingLesson.id ? { ...editingLesson, status: "placed" } : l)); setEditingLesson(null); }} style={styles.btnPrimary}>Save</button>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Edit student availability modal */}
      <Modal open={!!editingStudent} onClose={() => setEditingStudent(null)} title="Edit availability">
        {editingStudent && (
          <AvailabilityLocationCard studentId={editingStudent.id} data={data}
            save={async (d) => { await save(d); setEditingStudent(null); }} compact />
        )}
      </Modal>
    </div>
  );
}

// ═══════════════════════════════════════════════
// CLIENT SETTINGS
// ═══════════════════════════════════════════════
function ClientInvoices({ data, studentId }) {
  const invoices = (data.invoices || []).filter(inv => inv.student_id === studentId || (data.students || []).some(s => s.id === inv.student_id && (s.user_id === studentId || s.id === studentId)));

  const openPDF = (inv) => {
    // Use the issuing teacher's own settings so branding (logo, colours) is correct
    const settings = (data.settingsByTeacher && data.settingsByTeacher[inv.teacher_id]) || data.settings || {};
    const student = data.students.find(s => s.id === inv.student_id) || null;
    const lineItems = data.purchases
      .filter(p => p.student_id === inv.student_id && (p.date || "") >= inv.period_start && (p.date || "") <= inv.period_end)
      .map(p => {
        const pkg = data.packages.find(pk => pk.id === p.package_id);
        return { ...p, description: p.package_name || pkg?.name || "Package", invoiceNotes: pkg?.invoice_notes || "", amount: p.paid || 0 };
      });
    const sessionLog = inv.include_session_log
      ? data.lessons.filter(l => {
          const d = (l.date || "").slice(0, 10);
          if (d < inv.period_start || d > inv.period_end) return false;
          const st = effectiveStatus(l);
          if (st !== "completed" && st !== "past") return false;
          return (l.student_ids || []).includes(inv.student_id) || l.bill_to === inv.student_id;
        })
      : [];
    const html = generateInvoiceHTML({ invoice: inv, student, lineItems, sessionLog, settings });
    const win = window.open("", "_blank");
    if (!win) return alert("Please allow pop-ups to open the invoice PDF.");
    win.document.write(html);
    win.document.close();
    setTimeout(() => win.print(), 400);
  };

  const statusBadge = (inv) => {
    const status = inv.status === "paid" ? "issued" : (inv.status || "draft");
    const isPaid = inv.paid || inv.status === "paid";
    const statusMap = { draft: [T.textMuted, T.surfaceAlt], issued: [T.accent, T.accentLight || "#E0F2FE"] };
    const [color, bg] = statusMap[status] || statusMap.draft;
    return (
      <span style={{ display: "inline-flex", gap: "4px", alignItems: "center" }}>
        <span style={{ ...styles.badge(color, bg), textTransform: "capitalize" }}>{status}</span>
        {isPaid && <span style={{ ...styles.badge(T.success, T.successLight) }}>Paid</span>}
      </span>
    );
  };

  return (
    <div style={{ animation: "fadeIn 0.2s ease" }}>
      <h2 style={{ fontSize: "22px", fontWeight: 700, margin: "0 0 16px", fontFamily: T.font }}>Invoices</h2>
      {invoices.length === 0
        ? <EmptyState icon={Icons.receipt} message="No invoices have been shared with you yet." />
        : invoices.map(inv => (
          <ListCard key={inv.id}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "8px" }}>
              <div>
                <div style={{ fontWeight: 700, fontSize: "15px" }}>{inv.invoice_number}</div>
                <div style={{ fontSize: "13px", color: T.textMuted, marginTop: "2px" }}>
                  {fmt(inv.period_start)} – {fmt(inv.period_end)}
                </div>
              </div>
              <div style={{ textAlign: "right", flexShrink: 0 }}>
                <div style={{ fontWeight: 700, fontSize: "15px", color: T.accent }}>{currency(inv.total)}</div>
                <div style={{ marginTop: "4px" }}>{statusBadge(inv)}</div>
              </div>
            </div>
            <div style={{ marginTop: "8px", paddingTop: "8px", borderTop: `1px solid ${T.border}` }}>
              <button onClick={() => openPDF(inv)} style={{ ...styles.btnGhost, fontSize: "12px", padding: "4px 8px" }}>
                View / Download PDF
              </button>
            </div>
          </ListCard>
        ))
      }
    </div>
  );
}

function ClientSettings({ data, save, user, onUserUpdate, studentId, previewMode = false }) {
  const myDependents = data.students.filter(s => s.type === "secondary" && (s.payer_ids || []).includes(user.id));
  const myStudent = data.students.find(s => s.id === studentId) || data.students.find(s => s.user_id === user.id);
  const [avatarColor, setAvatarColor] = useState(user.avatar_color || "cobalt");
  const [photo, setPhoto] = useState(user.photo || null);
  const [displayName, setDisplayName] = useState(user.name || "");
  const [username, setUsername] = useState(user.username || "");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [depAvatars, setDepAvatars] = useState(() =>
    Object.fromEntries(myDependents.map(d => [d.id, d.avatar_color || "cobalt"]))
  );
  const [depPhotos, setDepPhotos] = useState(() =>
    Object.fromEntries(myDependents.map(d => [d.id, d.photo || null]))
  );
  const [depFields, setDepFields] = useState(() =>
    Object.fromEntries(myDependents.map(d => [d.id, { name: d.name || "", email: d.email || "", phone: d.phone || "" }]))
  );
  const [depSaving, setDepSaving] = useState({});
  const [depSaved, setDepSaved] = useState({});
  const [depError, setDepError] = useState({});
  const [saved, setSaved] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [leaveRequesting, setLeaveRequesting] = useState(null);
  const [gCalStatus, setGCalStatus] = useState(null);
  const [gCalFlash, setGCalFlash] = useState(null);
  const [gCalDisconnecting, setGCalDisconnecting] = useState(false);

  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const wasConnected = !!params.get("google_connected");
    const wasError = !!params.get("google_error");
    if (wasConnected || wasError) window.history.replaceState({}, "", window.location.pathname);
    api.get("/auth/google/status").then(s => {
      setGCalStatus(s);
      if (wasConnected && s.connected) setGCalFlash({ ok: true, msg: "Google Calendar connected! Your sessions will now sync automatically." });
      else if (wasConnected) setGCalFlash({ ok: false, msg: "Connection failed — please try again." });
      else if (wasError) setGCalFlash({ ok: false, msg: "Google Calendar connection failed. Please try again." });
    }).catch(() => setGCalStatus({ connected: false }));
  }, []);
  const [location, setLocation] = useState(() => {
    try { return myStudent?.location ? JSON.parse(myStudent.location) : null; } catch { return null; }
  });
  const [locationDirty, setLocationDirty] = useState(false);
  const [locationSaving, setLocationSaving] = useState(false);
  const [locationSaved, setLocationSaved] = useState(false);
  const [locationError, setLocationError] = useState("");

  const isProfileDirty = avatarColor !== (user.avatar_color || "cobalt") ||
    photo !== (user.photo || null) ||
    displayName !== (user.name || "") ||
    username !== (user.username || "") ||
    pw.length > 0;

  const saveLocation = async () => {
    const sid = myStudent?.id || studentId || user?.id;
    if (!sid) { setLocationError("Could not find your student record — please refresh the page and try again."); return; }
    setLocationSaving(true); setLocationError(""); setLocationSaved(false);
    try {
      await api.patch(`/students/${sid}`, {
        location: location ? JSON.stringify(location) : null,
        // Keep plain-text address in sync so teacher's People tab reflects this
        address: location?.type === "place" ? (location.label || null) : location?.type === "online" ? "Online" : null,
        name: myStudent?.name || user.name,
        is_secondary: myStudent?.type === "secondary",
        has_email: !!myStudent?.email,
      });
      await save({ ...data });
      setLocationDirty(false);
      setLocationSaved(true);
      setTimeout(() => setLocationSaved(false), 2500);
    } catch(e) { setLocationError(e.message); }
    setLocationSaving(false);
  };

  const requestLeave = async (teacherId, teacherName) => {
    if (!confirm(`Send a removal request to ${teacherName}?\n\nThey'll receive an email and can approve or dismiss from their People tab.`)) return;
    setLeaveRequesting(teacherId);
    try {
      await api.post("/student/request-leave", { teacher_id: teacherId });
      await save({ ...data });
    } catch(e) { alert(e.message); }
    setLeaveRequesting(null);
  };

  const saveProfile = async () => {
    if (saving) return;
    setError(""); setSaved(""); setSaving(true);
    if (pw && pw.length < 8) { setError("Password must be at least 8 characters."); setSaving(false); return; }
    if (pw && pw !== pw2) { setError("Passwords don't match."); setSaving(false); return; }
    if (!username.trim()) { setError("Username can't be empty."); setSaving(false); return; }
    try {
      await api.patch(`/users/${user.id}`, {
        name: displayName.trim() || user.name,
        username: username.trim(),
        avatar_color: avatarColor,
        photo,
        ...(pw ? { password: pw } : {}),
      });
      const updated = { ...user, name: displayName.trim() || user.name, username: username.trim(), avatar_color: avatarColor, photo };
      onUserUpdate?.(updated);
      await save({...data});
    } catch(e) { setError(e.message); setSaving(false); return; }
    setSaving(false);
    setSaved("✓ Saved!");
    setTimeout(() => setSaved(""), 2500);
    setPw(""); setPw2("");
  };

  return (
    <div style={{ animation: "fadeIn 0.2s ease" }}>
      {/* Profile card */}
      <div style={{ ...styles.card, marginBottom: "16px", padding: "20px", boxShadow: T.shadowMd }}>
        <div style={{ display: "flex", alignItems: "center", gap: "16px", marginBottom: "20px" }}>
          <PhotoUpload name={displayName || user.name} colorId={avatarColor} photo={photo} size={68}
            onPhoto={setPhoto} />
          <div>
            <h2 style={{ margin: "0 0 2px", fontSize: "20px" }}>{displayName || user.name}</h2>
            <div style={{ fontSize: "12px", color: T.textMuted }}>@{username || "no username set"}</div>
            <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "4px" }}>Click photo to change</div>
          </div>
        </div>

        <Field label="Avatar colour">
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <AvatarPicker value={avatarColor} onChange={setAvatarColor} />
            {photo && <button onClick={() => setPhoto(null)} style={{ ...styles.btnGhost, fontSize: "11px", color: T.warn }}>✕ Remove photo</button>}
          </div>
        </Field>

        <Field label="Display name">
          <Input value={displayName} onChange={e => setDisplayName(e.target.value)} placeholder={user.name} />
          <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "3px" }}>How your name appears in the app. Your teacher keeps your full name on file.</div>
        </Field>

        <Field label="Username">
          <Input value={username} onChange={e => setUsername(e.target.value)} placeholder="your_username" />
          <div style={{ fontSize: "11px", color: T.textMuted, marginTop: "3px" }}>Used to sign in instead of your email.</div>
        </Field>
      </div>

      {/* Password card */}
      <div style={{ ...styles.card, marginBottom: "16px", padding: "20px" }}>
        <h3 style={{ margin: "0 0 16px", fontSize: "16px" }}>Change password</h3>
        <Field label="New password">
          <Input type="password" value={pw} onChange={e => setPw(e.target.value)} placeholder="Leave blank to keep current" />
        </Field>
        {pw && <Field label="Confirm new password">
          <Input type="password" value={pw2} onChange={e => setPw2(e.target.value)} placeholder="••••••••" />
        </Field>}
      </div>

      {/* Dependents */}
      {myDependents.length > 0 && (
        <div style={{ ...styles.card, marginBottom: "16px", padding: "20px" }}>
          <h3 style={{ margin: "0 0 16px", fontSize: "16px" }}>
            Dependent{myDependents.length > 1 ? "s" : ""}
          </h3>
          {myDependents.map((d, i) => {
            const df = depFields[d.id] || { name: d.name || "", email: d.email || "", phone: d.phone || "" };
            const setDf = (patch) => setDepFields(prev => ({ ...prev, [d.id]: { ...prev[d.id], ...patch } }));
            const avatarDirty = depAvatars[d.id] !== (d.avatar_color || "cobalt") || depPhotos[d.id] !== (d.photo || null);
            const fieldsDirty = df.name !== (d.name || "") || df.email !== (d.email || "") || df.phone !== (d.phone || "");
            const dirty = avatarDirty || fieldsDirty;

            const saveDep = async () => {
              setDepSaving(prev => ({ ...prev, [d.id]: true }));
              setDepError(prev => ({ ...prev, [d.id]: "" }));
              try {
                await api.patch(`/student/dependents/${d.id}`, {
                  name: df.name.trim() || d.name,
                  email: df.email.trim() || null,
                  phone: df.phone.trim() || null,
                  avatar_color: depAvatars[d.id],
                  photo: depPhotos[d.id],
                });
                await save({ ...data });
                setDepSaved(prev => ({ ...prev, [d.id]: true }));
                setTimeout(() => setDepSaved(prev => ({ ...prev, [d.id]: false })), 2500);
              } catch(e) {
                setDepError(prev => ({ ...prev, [d.id]: e.message }));
              }
              setDepSaving(prev => ({ ...prev, [d.id]: false }));
            };

            return (
              <div key={d.id} style={{ marginBottom: i < myDependents.length - 1 ? "20px" : 0, paddingBottom: i < myDependents.length - 1 ? "20px" : 0, borderBottom: i < myDependents.length - 1 ? `1px solid ${T.border}` : "none" }}>
                <div style={{ display: "flex", alignItems: "flex-start", gap: "16px", marginBottom: "12px" }}>
                  <PhotoUpload name={df.name || d.name} colorId={depAvatars[d.id] || "cobalt"} photo={depPhotos[d.id] !== undefined ? depPhotos[d.id] : d.photo} size={48}
                    onPhoto={p => setDepPhotos(prev => ({ ...prev, [d.id]: p }))} />
                  <div style={{ flex: 1 }}>
                    <AvatarPicker value={depAvatars[d.id] || "cobalt"} onChange={c => setDepAvatars(prev => ({ ...prev, [d.id]: c }))} />
                    {depPhotos[d.id] && <button onClick={() => setDepPhotos(prev => ({ ...prev, [d.id]: null }))} style={{ ...styles.btnGhost, fontSize: "11px", color: T.warn, padding: "4px 0", marginTop: "4px" }}>✕ Remove photo</button>}
                  </div>
                </div>
                <Field label="Name">
                  <Input value={df.name} onChange={e => setDf({ name: e.target.value })} placeholder={d.name} />
                </Field>
                <Field label="Email">
                  <Input value={df.email} onChange={e => setDf({ email: e.target.value })} placeholder="email@example.com" />
                </Field>
                <Field label="Phone">
                  <Input value={df.phone} onChange={e => setDf({ phone: e.target.value })} placeholder="+1 555 000 0000" />
                </Field>
                {depError[d.id] && <div style={{ color: T.warn, fontSize: "12px", marginBottom: "8px" }}>⚠ {depError[d.id]}</div>}
                <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                  <button onClick={saveDep} disabled={depSaving[d.id] || !dirty}
                    style={{ ...styles.btnPrimary, opacity: (depSaving[d.id] || !dirty) ? 0.4 : 1 }}>
                    {depSaving[d.id] ? "Saving…" : "Save"}
                  </button>
                  {depSaved[d.id] && <span style={{ fontSize: "13px", color: T.success, fontWeight: 600 }}>✓ Saved!</span>}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Location card */}
      <div style={{ ...styles.card, marginBottom: "16px", padding: "20px" }}>
        <h3 style={{ margin: "0 0 4px", fontSize: "16px" }}>Location</h3>
        <p style={{ fontSize: "12px", color: T.textMuted, margin: "0 0 16px" }}>
          Where do your sessions take place? Your teacher can use this to navigate to you.
        </p>
        <Field label="Session location">
          <LocationPicker value={location} onChange={v => { setLocation(v); setLocationDirty(true); }} />
        </Field>
        {locationError && <div style={{ color: T.warn, fontSize: "13px", marginBottom: "10px" }}>⚠ {locationError}</div>}
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <button onClick={saveLocation} disabled={locationSaving || !locationDirty}
            style={{ ...styles.btnPrimary, opacity: (locationSaving || !locationDirty) ? 0.4 : 1 }}>
            {locationSaving ? "Saving…" : "Save location"}
          </button>
          {locationSaved && <span style={{ fontSize: "13px", color: T.success, fontWeight: 600 }}>✓ Location saved</span>}
        </div>
      </div>

      {/* Coming soon cards */}
      <div style={{ ...styles.card, marginBottom: "12px", opacity: 0.5, border: `1px dashed ${T.border}` }}>
        <div style={{ ...styles.label, fontSize: "11px", marginBottom: "4px" }}>Notifications</div>
        <div style={{ fontSize: "13px", color: T.textMuted }}>Email reminders for upcoming lessons — coming soon.</div>
      </div>
      <div style={{ ...styles.card, marginBottom: "16px", opacity: 0.5, border: `1px dashed ${T.border}` }}>
        <div style={{ ...styles.label, fontSize: "11px", marginBottom: "4px" }}>Language & timezone</div>
        <div style={{ fontSize: "13px", color: T.textMuted }}>Multilingual support and calendar integration — coming soon.</div>
      </div>

      {/* Google Calendar */}
      {!previewMode && <div style={{ ...styles.card, marginBottom: "16px", padding: "20px" }}>
        <h3 style={{ fontSize: "14px", fontWeight: 600, margin: "0 0 4px" }}>Google Calendar</h3>
        <p style={{ fontSize: "12px", color: T.textMuted, margin: "0 0 14px" }}>
          Connect your Google Calendar and your sessions will appear there automatically whenever they're added or changed.
        </p>
        {gCalFlash && (
          <div style={{ background: gCalFlash.ok ? T.successLight : T.warnLight, border: `1px solid ${gCalFlash.ok ? T.success : T.warn}44`, borderRadius: T.radius, padding: "8px 12px", marginBottom: "12px", fontSize: "13px", color: gCalFlash.ok ? T.success : T.warn }}>
            {gCalFlash.msg}
          </div>
        )}
        {gCalStatus === null ? (
          <div style={{ fontSize: "13px", color: T.textMuted }}>Checking…</div>
        ) : gCalStatus.connected ? (
          <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
            <span style={{ fontSize: "13px", color: T.success, fontWeight: 600 }}>🗓 Google Calendar connected</span>
            <button onClick={async () => {
              if (!confirm("Disconnect Google Calendar? Future sessions will no longer sync.")) return;
              setGCalDisconnecting(true);
              try { await api.del("/auth/google/disconnect"); setGCalStatus({ connected: false }); setGCalFlash(null); }
              catch (e) { alert(e.message); }
              setGCalDisconnecting(false);
            }} disabled={gCalDisconnecting} style={{ ...styles.btnGhost, fontSize: "12px", color: T.warn, padding: "5px 12px", border: `1px solid ${T.border}`, opacity: gCalDisconnecting ? 0.5 : 1 }}>
              {gCalDisconnecting ? "Disconnecting…" : "Disconnect"}
            </button>
          </div>
        ) : (
          <button onClick={() => {
            const token = api.token || localStorage.getItem("session_token") || "";
            window.location.href = `${API}/auth/google/connect?token=${encodeURIComponent(token)}`;
          }} style={styles.btnSecondary}>
            🗓 Connect Google Calendar
          </button>
        )}
      </div>}

      {/* Your teachers */}
      {(data.teachers || []).length > 0 && (
        <div style={{ ...styles.card, marginBottom: "16px", padding: "20px" }}>
          <h3 style={{ fontSize: "14px", fontWeight: 600, margin: "0 0 4px" }}>Your teachers</h3>
          <p style={{ fontSize: "12px", color: T.textMuted, margin: "0 0 14px" }}>
            If you no longer work with a teacher, you can request to be removed from their studio. They'll be notified and can approve or dismiss.
          </p>
          {(data.teachers || []).map((teacher, i) => {
            const rec = (data.students || []).find(s => s.teacher_id === teacher.id && (s.id === user.id || s.user_id === user.id));
            const requested = !!rec?.leave_requested;
            return (
              <div key={teacher.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 0", borderTop: i === 0 ? `1px solid ${T.border}` : "none", borderBottom: `1px solid ${T.border}` }}>
                <div style={{ fontSize: "13px", fontWeight: 600 }}>{teacher.name}</div>
                {requested ? (
                  <span style={{ fontSize: "12px", color: T.amber, fontWeight: 500 }}>Request sent — awaiting approval</span>
                ) : (
                  <button onClick={() => requestLeave(teacher.id, teacher.name)}
                    disabled={leaveRequesting === teacher.id}
                    style={{ ...styles.btnGhost, fontSize: "12px", color: T.warn, padding: "5px 12px", border: `1px solid ${T.border}`, opacity: leaveRequesting === teacher.id ? 0.5 : 1 }}>
                    {leaveRequesting === teacher.id ? "Sending…" : "Request removal"}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {error && <div style={{ color: T.warn, fontSize: "13px", marginBottom: "12px" }}>⚠ {error}</div>}
      {saved && (
        <div style={{ background: T.successLight, border: `1px solid ${T.success}44`, borderRadius: T.radius, padding: "10px 14px", marginBottom: "12px", fontSize: "13px", fontWeight: 600, color: T.success, display: "flex", alignItems: "center", gap: "8px" }}>
          ✓ Changes saved successfully
        </div>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
        <button onClick={saveProfile} disabled={saving || !isProfileDirty}
          style={{ ...styles.btnPrimary, minWidth: "140px", justifyContent: "center", padding: "10px 20px",
            opacity: (saving || !isProfileDirty) ? 0.4 : 1 }}>
          {saving ? "Saving…" : "Save changes"}
        </button>
        {saved && <span style={{ fontSize: "13px", color: T.success, fontWeight: 600 }}>✓ Saved!</span>}
      </div>
    </div>
  );
}