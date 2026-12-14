// Run before the stylesheet and module graph load, including in browser fallback mode.
window.applyEvaluationTheme = () => {
  const root = document.documentElement;
  const dark = root.dataset.theme === 'system'
    ? matchMedia('(prefers-color-scheme: dark)').matches : root.dataset.theme === 'dark';
  root.dataset.palette = dark ? 'dark' : 'light';
  document.querySelector('meta[name="color-scheme"]').content = root.dataset.palette;
  window.chrome?.webview?.postMessage(root.dataset.palette);
};
window.applyEvaluationTheme();
