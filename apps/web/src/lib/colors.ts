/** Colours the page's CSS cannot reach: the editor and the terminal draw their own. */
export const colors = {
  dark: { bg: '#070d1c', panel: '#0b1428', raised: '#13203d', line: '#1d2c4d', ink: '#e4ebf8', soft: '#8fa1c1', gold: '#f6b93b', blue: '#4aa8ff' },
  light: { bg: '#ffffff', panel: '#f3f5fa', raised: '#ffffff', line: '#d5dcea', ink: '#14203a', soft: '#5a6a88', gold: '#a86400', blue: '#0a63c9' },
};

export const terminalTheme = (mode: 'dark' | 'light') => ({
  background: colors[mode].bg, foreground: colors[mode].ink, cursor: colors[mode].gold, selectionBackground: mode === 'dark' ? '#1f4a80' : '#bcd9fb',
  ...(mode === 'light' ? { black: '#14203a', white: '#5a6a88', brightWhite: '#14203a', yellow: '#8a5a00', brightYellow: '#8a5a00', green: '#33760f', brightGreen: '#33760f', cyan: '#0b7377', brightCyan: '#0b7377' } : { green: '#9ad46a', yellow: '#f6b93b', blue: '#4aa8ff', cyan: '#5fd4d6' }),
});
