/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        brand: { 50: "#eef4ff", 100: "#d9e6ff", 200: "#bcd3ff", 500: "#3b6cf6", 600: "#2a55e0", 700: "#2243b5" },
        ink: { 900: "#111827", 700: "#374151", 500: "#6b7280", 300: "#d1d5db", 100: "#f3f4f6", 50: "#f9fafb" },
      },
      fontFamily: { sans: ["Inter", "ui-sans-serif", "system-ui", "-apple-system", "Segoe UI", "Roboto", "sans-serif"] },
      boxShadow: { card: "0 1px 2px rgba(16,24,40,.06), 0 1px 3px rgba(16,24,40,.08)" },
    },
  },
  plugins: [],
};
