/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Inter", "ui-sans-serif", "system-ui", "-apple-system", "Segoe UI", "Roboto", "sans-serif"],
      },
      colors: {
        canvas: "#f3f4f6",
        navy: {
          50: "#eef2f7",
          100: "#d9e1ec",
          600: "#27487a",
          700: "#1e3a5f",
          800: "#172e4c",
          900: "#10213a",
        },
        ink: { DEFAULT: "#111827", soft: "#4b5563", faint: "#6b7280" },
        line: "#e2e5ea",
        ok: { DEFAULT: "#2f7d4f", bg: "#eaf4ee" },
        warn: { DEFAULT: "#a8680c", bg: "#fbf1de" },
        bad: { DEFAULT: "#a63d3d", bg: "#f8e9e9" },
      },
      borderRadius: { DEFAULT: "6px" },
    },
  },
  plugins: [],
};
