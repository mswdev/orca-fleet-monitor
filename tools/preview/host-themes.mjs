// The host themes the preview frames can pretend to run under, and the class and tokens Orca would
// put in the frame for one.

/** Invented host themes, to see that a user's theme wins over the design's fallbacks. The two
 *  `orca-*` ones are built the way Orca builds its own: primary is the text colour. */
const HOST_THEMES = {
  'orca-dark': {
    scheme: 'dark',
    tokens: {
      background: '#171717', foreground: '#fafafa', card: '#1c1c1c', 'card-foreground': '#fafafa', muted: '#262626',
      'muted-foreground': '#a3a3a3', accent: '#262626', primary: '#fafafa', 'primary-foreground': '#171717', border: '#2e2e2e', radius: '8px'
    }
  },
  'orca-light': {
    scheme: 'light',
    tokens: {
      background: '#fafafa', foreground: '#0a0a0a', card: '#ffffff', 'card-foreground': '#0a0a0a', muted: '#f5f5f5',
      'muted-foreground': '#737373', accent: '#f5f5f5', primary: '#171717', 'primary-foreground': '#fafafa', border: '#e5e5e5', radius: '8px'
    }
  },
  slate: {
    scheme: 'dark',
    tokens: {
      background: '#0f172a', foreground: '#e2e8f0', card: '#162033', 'card-foreground': '#e2e8f0', muted: '#1e293b',
      'muted-foreground': '#94a3b8', accent: '#243247', primary: '#38bdf8', 'primary-foreground': '#04121c', border: '#26344a', radius: '10px'
    }
  },
  mist: {
    scheme: 'light',
    tokens: {
      background: '#d3d6de', foreground: '#2e3446', card: '#d9dce3', 'card-foreground': '#2e3446', muted: '#c8ccd6',
      'muted-foreground': '#4c5266', accent: '#c4c8d3', primary: '#3554b8', 'primary-foreground': '#ffffff', border: '#bfc3cf', radius: '6px'
    }
  },
  paper: {
    scheme: 'light',
    tokens: {
      background: '#f4f1ea', foreground: '#2b2622', card: '#fbf9f4', 'card-foreground': '#2b2622', muted: '#ebe6dc',
      'muted-foreground': '#6b6157', accent: '#e4ddd0', primary: '#8a4b2a', 'primary-foreground': '#ffffff', border: '#ddd5c7', radius: '4px'
    }
  }
}

/** `host=<token set>` (its own light or dark), or `theme=light|dark` with the panel's fallbacks. */
export function applyTheme(params) {
  const host = HOST_THEMES[params.get('host') ?? '']
  document.documentElement.classList.add(host?.scheme ?? (params.get('theme') === 'dark' ? 'dark' : 'light'))
  if (!host) return
  document.getElementById('orca-design-tokens').textContent = `:root{${Object.entries(host.tokens).map(([k, v]) => `--orca-${k}:${v}`).join(';')}}`
}
