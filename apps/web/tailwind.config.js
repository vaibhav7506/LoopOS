/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        'lf-bg': '#07080a',
        'lf-surface': '#111318',
        'lf-surface-hover': '#161920',
        'lf-accent': '#f97316',
        'lf-accent-dim': '#ea580c',
        'lf-teal': '#f97316',
        'lf-amber': '#f59e0b',
        'lf-red': '#ef4444',
        'lf-border': '#1f242e',
        'lf-text-dim': '#8f9cae',
      },
      fontFamily: {
        sans: ['Inter', 'sans-serif'],
        mono: ['JetBrains Mono', 'monospace'],
      },
      animation: {
        'pulse-slow': 'pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite',
      }
    },
  },
  plugins: [],
}