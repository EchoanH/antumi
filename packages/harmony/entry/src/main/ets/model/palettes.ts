// The app's colour palettes, as the desktop offers them (its palettes.ts): each a light and a dark
// set of the colours pages draw with (common/Theme.ets). Terracotta is the app's own look, the
// Android app's; the others carry the desktop's palettes over, with the phone's few extra shades
// (raised and sunken surfaces, the user's bubble) mixed from their surface and text.

export interface PaletteColors {
  bg: string
  surface: string
  raised: string
  sunken: string
  border: string
  text: string
  textMuted: string
  text3: string
  accent: string
  accentText: string
  accentSoft: string
  waiting: string
  waitingSoft: string
  running: string
  runningSoft: string
  success: string
  danger: string
  dangerSoft: string
  userBubble: string
  codeBg: string
}

export interface PaletteSet {
  light: PaletteColors
  dark: PaletteColors
}

export const PALETTES: string[] = ['terracotta', 'indigo', 'nord', 'paper', 'catppuccin']

// Light, dark, or as the system is.
export const THEME_MODES: string[] = ['light', 'dark', 'system']

const TERRACOTTA: PaletteSet = {
  light: { bg: '#FFF5F5F3', surface: '#FFFFFFFF', raised: '#FFEFEFEC', sunken: '#FFE8E8E4', border: '#14111111', text: '#FF141414', textMuted: '#FF6B6B6B', text3: '#FFA0A09C', accent: '#FFC2542D', accentText: '#FFFFFFFF', accentSoft: '#1AC2542D', waiting: '#FFC27B0A', waitingSoft: '#1FD68C12', running: '#FF2F6FE4', runningSoft: '#1A2F6FE4', success: '#FF2E9B5A', danger: '#FFD14343', dangerSoft: '#1AD14343', userBubble: '#FFECEBE7', codeBg: '#0D111111' },
  dark: { bg: '#FF0B0B0C', surface: '#FF161618', raised: '#FF1F1F22', sunken: '#FF26262A', border: '#14FFFFFF', text: '#FFF3F3F2', textMuted: '#FFA3A3A6', text3: '#FF6E6E73', accent: '#FFE5794D', accentText: '#FF1A0F0A', accentSoft: '#29E5794D', waiting: '#FFE9A23B', waitingSoft: '#29E9A23B', running: '#FF6EA2FF', runningSoft: '#246EA2FF', success: '#FF4CC27F', danger: '#FFF0716B', dangerSoft: '#24F0716B', userBubble: '#FF232326', codeBg: '#0FFFFFFF' }
}

const INDIGO: PaletteSet = {
  light: { bg: '#FFFCFCFD', surface: '#FFFFFFFF', raised: '#FFF2F2F3', sunken: '#FFEAEAEA', border: '#FFEBEBEE', text: '#FF282A30', textMuted: '#FF6F6E77', text3: '#FF9B9CA2', accent: '#FF5E6AD2', accentText: '#FFFFFFFF', accentSoft: '#1A5E6AD2', waiting: '#FFB7791F', waitingSoft: '#1FB7791F', running: '#FF3D7AE5', runningSoft: '#1A3D7AE5', success: '#FF2D9D5C', danger: '#FFC52828', dangerSoft: '#1AC52828', userBubble: '#FFEFEFF1', codeBg: '#0F282A30' },
  dark: { bg: '#FF08090A', surface: '#FF0F1011', raised: '#FF222323', sunken: '#FF2D2E2F', border: '#FF1C1E22', text: '#FFF7F8F8', textMuted: '#FF8A8F98', text3: '#FF62666D', accent: '#FF7170FF', accentText: '#FFFFFFFF', accentSoft: '#297170FF', waiting: '#FFD9A343', waitingSoft: '#29D9A343', running: '#FF4EA7FC', runningSoft: '#244EA7FC', success: '#FF4CB782', danger: '#FFEB5757', dangerSoft: '#24EB5757', userBubble: '#FF202122', codeBg: '#17F7F8F8' }
}

const NORD: PaletteSet = {
  light: { bg: '#FFECEFF4', surface: '#FFF8F9FB', raised: '#FFECEDF0', sunken: '#FFE4E5E8', border: '#FFD8DEE9', text: '#FF2E3440', textMuted: '#FF4C566A', text3: '#FF7B88A1', accent: '#FF5E81AC', accentText: '#FFECEFF4', accentSoft: '#1F5E81AC', waiting: '#FFB58A2A', waitingSoft: '#1FB58A2A', running: '#FF5E81AC', runningSoft: '#1A5E81AC', success: '#FF6F9A5A', danger: '#FFBF616A', dangerSoft: '#1ABF616A', userBubble: '#FFE1E4E9', codeBg: '#142E3440' },
  dark: { bg: '#FF2E3440', surface: '#FF3B4252', raised: '#FF49505F', sunken: '#FF525867', border: '#FF434C5E', text: '#FFECEFF4', textMuted: '#FFD8DEE9', text3: '#FF7B88A1', accent: '#FF88C0D0', accentText: '#FF2E3440', accentSoft: '#2988C0D0', waiting: '#FFEBCB8B', waitingSoft: '#29EBCB8B', running: '#FF81A1C1', runningSoft: '#2481A1C1', success: '#FFA3BE8C', danger: '#FFBF616A', dangerSoft: '#24BF616A', userBubble: '#FF414752', codeBg: '#1CD8DEE9' }
}

const PAPER: PaletteSet = {
  light: { bg: '#FFF4EFE6', surface: '#FFFBF8F2', raised: '#FFEEEBE5', sunken: '#FFE6E3DD', border: '#FFE8E1D4', text: '#FF2A241D', textMuted: '#FF6B6256', text3: '#FF9A9082', accent: '#FFA36D1C', accentText: '#FFFFFFFF', accentSoft: '#1AA36D1C', waiting: '#FFB58A2A', waitingSoft: '#1FB58A2A', running: '#FF2F6FA8', runningSoft: '#1A2F6FA8', success: '#FF4A7F52', danger: '#FFB0423A', dangerSoft: '#1AB0423A', userBubble: '#FFE8E3DA', codeBg: '#123C2D14' },
  dark: { bg: '#FF1A1714', surface: '#FF231F1A', raised: '#FF332F2A', sunken: '#FF3E3933', border: '#FF2F2A24', text: '#FFEFE8DC', textMuted: '#FFB3A897', text3: '#FF7D7467', accent: '#FFD9A24F', accentText: '#FF231A0D', accentSoft: '#24D9A24F', waiting: '#FFD9B55A', waitingSoft: '#29D9B55A', running: '#FF7FB0E0', runningSoft: '#247FB0E0', success: '#FF8DBB88', danger: '#FFE07A70', dangerSoft: '#24E07A70', userBubble: '#FF2F2C28', codeBg: '#1AEFE8DC' }
}

const CATPPUCCIN: PaletteSet = {
  light: { bg: '#FFE6E9EF', surface: '#FFEFF1F5', raised: '#FFE5E7ED', sunken: '#FFDFE1E7', border: '#FFDCE0E8', text: '#FF4C4F69', textMuted: '#FF6C6F85', text3: '#FF9CA0B0', accent: '#FF8839EF', accentText: '#FFEFF1F5', accentSoft: '#1A8839EF', waiting: '#FFDF8E1D', waitingSoft: '#1FDF8E1D', running: '#FF1E66F5', runningSoft: '#1A1E66F5', success: '#FF40A02B', danger: '#FFD20F39', dangerSoft: '#1AD20F39', userBubble: '#FFDDE0E7', codeBg: '#174C4F69' },
  dark: { bg: '#FF181825', surface: '#FF1E1E2E', raised: '#FF2C2D3E', sunken: '#FF353648', border: '#FF313244', text: '#FFCDD6F4', textMuted: '#FFA6ADC8', text3: '#FF6C7086', accent: '#FFCBA6F7', accentText: '#FF1E1E2E', accentSoft: '#24CBA6F7', waiting: '#FFF9E2AF', waitingSoft: '#29F9E2AF', running: '#FF89B4FA', runningSoft: '#2489B4FA', success: '#FFA6E3A1', danger: '#FFF38BA8', dangerSoft: '#24F38BA8', userBubble: '#FF2A2B3A', codeBg: '#1ACDD6F4' }
}

export function paletteOf(saved: string | null): string {
  return saved !== null && PALETTES.indexOf(saved) >= 0 ? saved : 'terracotta'
}

export function themeModeOf(saved: string | null): string {
  return saved !== null && THEME_MODES.indexOf(saved) >= 0 ? saved : 'system'
}

// A copy: the caller may change it (a background makes some colours see-through).
export function paletteColors(palette: string, dark: boolean): PaletteColors {
  const set = palette === 'indigo' ? INDIGO : palette === 'nord' ? NORD : palette === 'paper' ? PAPER : palette === 'catppuccin' ? CATPPUCCIN : TERRACOTTA
  const c = dark ? set.dark : set.light
  return { bg: c.bg, surface: c.surface, raised: c.raised, sunken: c.sunken, border: c.border, text: c.text, textMuted: c.textMuted, text3: c.text3, accent: c.accent, accentText: c.accentText, accentSoft: c.accentSoft, waiting: c.waiting, waitingSoft: c.waitingSoft, running: c.running, runningSoft: c.runningSoft, success: c.success, danger: c.danger, dangerSoft: c.dangerSoft, userBubble: c.userBubble, codeBg: c.codeBg }
}
