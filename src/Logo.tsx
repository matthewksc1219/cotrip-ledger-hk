// CoTrip Ledger HK logo (1A route-split pin): warm gold-to-coral map pin,
// inner circle split into three unequal pie slices, dotted route at the base.
export function Logo({ size = 36, variant = "color", label = "同遊清帳簿 CoTrip Ledger HK" }: {
  size?: number; variant?: "color" | "mono" | "light"; label?: string;
}) {
  const mono = variant === "mono";
  const light = variant === "light";
  const pin = mono ? "#0e4f4f" : "url(#cotrip-pin)";
  const gold = mono ? "#ffffff" : "#f6b93b";
  const teal = mono ? "#0e4f4f" : "#0e5a63";
  const coral = mono ? "#9db8b8" : "#ff7a5c";
  const route = light ? "#fff7ea" : "#0e5a63";
  const id = `cotrip-pin-${variant}`;
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" role="img" aria-label={label} style={{ flexShrink: 0 }}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0.4" y2="1">
          <stop offset="0%" stopColor="#f9c65c" />
          <stop offset="55%" stopColor="#ff9a62" />
          <stop offset="100%" stopColor="#ff6f52" />
        </linearGradient>
      </defs>
      {light && <rect x="2" y="2" width="96" height="96" rx="22" fill="#0e4f4f" />}
      <path d="M50 95 C50 95 15 63 15 40 a35 35 0 1 1 70 0 C85 63 50 95 50 95 Z" fill={mono ? pin : `url(#${id})`} />
      <path d="M50 40 L27.4 31.8 A24 24 0 0 1 72.6 48.2 Z" fill={gold} />
      <path d="M50 40 L72.6 48.2 A24 24 0 0 1 47.9 63.9 Z" fill={coral} />
      <path d="M50 40 L47.9 63.9 A24 24 0 0 1 27.4 31.8 Z" fill={teal} />
      <path d="M14 90 Q34 68 50 88" fill="none" stroke={route} strokeWidth="4" strokeLinecap="round" strokeDasharray="0.1 7" />
    </svg>
  );
}
export const BRAND = "同遊清帳簿 CoTrip Ledger HK";
