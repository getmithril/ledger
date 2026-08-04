import type { Config } from "tailwindcss";

export default {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./lib/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Geist", "ui-sans-serif", "system-ui", "-apple-system", "Helvetica", "Arial"],
        mono: ["Geist Mono", "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      },
      colors: {
        // Map the CSS custom properties from globals.css so utilities like
        // `bg-paper`, `text-ink`, `border-rule` resolve to the graphite palette
        // and flip with data-theme="dark" for free.
        paper: "var(--paper)",
        surface: "var(--surface)",
        chrome: "var(--chrome-base)",
        ink: "var(--ink)",
        steel: "var(--steel)",
        accent: "var(--accent)",
        indigo: "var(--indigo)",
        cyan: "var(--cyan)",
        rule: "var(--rule)",
        muted: "var(--muted)",
        danger: "var(--red)",
        success: "var(--cyan-text)",
        warn: "var(--amber)",

        // shadcn primitives — back the sidebar/sheet/tooltip components.
        background: "var(--background)",
        foreground: "var(--foreground)",
        border: "var(--border)",
        popover: "var(--popover)",
        "popover-foreground": "var(--popover-foreground)",
        "muted-foreground": "var(--muted-foreground)",
        sidebar: {
          DEFAULT: "var(--sidebar)",
          foreground: "var(--sidebar-foreground)",
          accent: "var(--sidebar-accent)",
          "accent-foreground": "var(--sidebar-accent-foreground)",
          border: "var(--sidebar-border)",
          ring: "var(--sidebar-ring)",
        },
      },
      keyframes: {
        "fade-in": { from: { opacity: "0" }, to: { opacity: "1" } },
        "fade-out": { from: { opacity: "1" }, to: { opacity: "0" } },
        "scale-in": {
          from: { opacity: "0", transform: "translate(-50%, -48%) scale(0.96)" },
          to: { opacity: "1", transform: "translate(-50%, -50%) scale(1)" },
        },
        "scale-out": {
          from: { opacity: "1", transform: "translate(-50%, -50%) scale(1)" },
          to: { opacity: "0", transform: "translate(-50%, -48%) scale(0.96)" },
        },
      },
      animation: {
        "fade-in": "fade-in 150ms ease-out",
        "fade-out": "fade-out 100ms ease-in",
        "scale-in": "scale-in 180ms cubic-bezier(0.16, 1, 0.3, 1)",
        "scale-out": "scale-out 100ms ease-in",
      },
    },
  },
  plugins: [],
} satisfies Config;
