/** Small line icons drawn in the current text color. */

const common = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

/** A window with a panel on the left: the session list. */
export function SidebarIcon() {
  return (
    <svg {...common}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
      <path d="M5.5 8h1.5M5.5 11h1.5M5.5 14h1.5" />
    </svg>
  );
}

export function SunIcon() {
  return (
    <svg {...common}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  );
}

export function MoonIcon() {
  return (
    <svg {...common}>
      <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" />
    </svg>
  );
}

/** What a tab holds, drawn before its title. */
export type TabKind = "new" | "local" | "ssh" | "telnet" | "serial" | "ftp";

export function TabIcon({ kind }: { kind: TabKind }) {
  switch (kind) {
    case "new":
      return (
        <svg {...common}>
          <rect x="4" y="4" width="16" height="16" rx="3" />
          <path d="M12 8.5v7M8.5 12h7" />
        </svg>
      );
    case "local":
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="m7 10 3 2.5L7 15M12.5 15H17" />
        </svg>
      );
    case "ssh":
      return (
        <svg {...common}>
          <rect x="4" y="4" width="16" height="6.5" rx="1.5" />
          <rect x="4" y="13.5" width="16" height="6.5" rx="1.5" />
          <path d="M7.5 7.25h.01M7.5 16.75h.01" strokeWidth="2.6" />
        </svg>
      );
    case "telnet":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M3.5 12h17M12 3.5c2.5 2.6 2.5 14.4 0 17M12 3.5c-2.5 2.6-2.5 14.4 0 17" />
        </svg>
      );
    case "serial":
      return (
        <svg {...common}>
          <path d="M9 3v5M15 3v5M6.5 8h11v4a5.5 5.5 0 0 1-11 0ZM12 17.5V21" />
        </svg>
      );
    case "ftp":
      return (
        <svg {...common}>
          <path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.2h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z" />
        </svg>
      );
  }
}
