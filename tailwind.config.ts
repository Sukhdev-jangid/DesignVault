import type { Config } from 'tailwindcss';

const config: Config = {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          'Segoe UI Variable',
          'Segoe UI',
          'Inter',
          'system-ui',
          '-apple-system',
          'sans-serif',
        ],
        mono: [
          'Cascadia Mono',
          'Consolas',
          'ui-monospace',
          'SFMono-Regular',
          'monospace',
        ],
      },
      colors: {
        surface: {
          canvas: 'var(--dv-canvas)',
          panel: 'var(--dv-panel)',
          sidebar: 'var(--dv-sidebar)',
          subtle: 'var(--dv-subtle)',
          hover: 'var(--dv-hover)',
        },
        ink: {
          primary: 'var(--dv-ink-primary)',
          secondary: 'var(--dv-ink-secondary)',
          muted: 'var(--dv-ink-muted)',
        },
        line: {
          DEFAULT: 'var(--dv-border)',
          strong: 'var(--dv-border-strong)',
        },
        accent: {
          DEFAULT: 'var(--dv-accent)',
          hover: 'var(--dv-accent-hover)',
          soft: 'var(--dv-accent-soft)',
          ink: 'var(--dv-accent-ink)',
        },
      },
    },
  },
  plugins: [],
};

export default config;
