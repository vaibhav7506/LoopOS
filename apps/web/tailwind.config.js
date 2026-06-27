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
        'lf-accent': '#00f2fe',
        'lf-accent-dim': '#00a3ad',
        'lf-teal': '#00f2fe',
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
