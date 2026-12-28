import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import CssWorker from 'monaco-editor/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';
import { colors } from './colors.ts';
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker';

self.MonacoEnvironment = {
  getWorker(_id, label) {
    if (label === 'typescript' || label === 'javascript') return new TsWorker();
    if (['css', 'scss', 'less'].includes(label)) return new CssWorker();
    if (['html', 'handlebars', 'razor'].includes(label)) return new HtmlWorker();
    if (label === 'json') return new JsonWorker();
    return new EditorWorker();
  },
};

const { typescript: ts } = monaco;
for (const defaults of [ts.typescriptDefaults, ts.javascriptDefaults]) {
  defaults.setCompilerOptions({ target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.NodeJs, jsx: ts.JsxEmit.ReactJSX, allowJs: true, allowNonTsExtensions: true, esModuleInterop: true, strict: true, noEmit: true });
  // The browser does not hold node_modules, so "cannot find module" and its consequences would be false alarms.
  defaults.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false, diagnosticCodesToIgnore: [2307, 2792, 7016, 2875, 7026, 2580, 2591, 5097, 1259, 7031, 7006] });
  defaults.setEagerModelSync(true);
}

for (const mode of ['dark', 'light'] as const) {
  const c = colors[mode], dark = mode === 'dark', hex = (s: string) => s.slice(1);
  monaco.editor.defineTheme(`baobab-${mode}`, {
    base: dark ? 'vs-dark' : 'vs', inherit: true,
    rules: [
      { token: 'comment', foreground: dark ? '6f83a8' : '66758f', fontStyle: 'italic' },
      { token: 'keyword', foreground: dark ? '4aa8ff' : '0a63c9' },
      { token: 'string', foreground: dark ? '9ad46a' : '33760f' },
      { token: 'number', foreground: dark ? 'f6b93b' : 'a05a00' },
      { token: 'type', foreground: dark ? '5fd4d6' : '0b7377' },
      { token: 'tag', foreground: dark ? '4aa8ff' : '0a63c9' },
      { token: 'attribute.name', foreground: dark ? 'f6b93b' : 'a05a00' },
      { token: 'delimiter', foreground: hex(c.soft) },
    ],
    colors: {
      'editor.background': c.bg, 'editor.foreground': c.ink, 'editorLineNumber.foreground': dark ? '#465a82' : '#9aa7bf', 'editorLineNumber.activeForeground': c.gold,
      'editor.lineHighlightBackground': dark ? '#0f1a33' : '#f3f6fc', 'editor.lineHighlightBorder': '#00000000', 'editorCursor.foreground': c.gold, 'editor.selectionBackground': dark ? '#1f4a80' : '#bcd9fb',
      'editorWidget.background': c.panel, 'editorWidget.border': c.line, 'editorSuggestWidget.selectedBackground': dark ? '#1c335f' : '#dbe9fc', 'input.background': c.raised, 'input.border': c.line, focusBorder: c.blue,
      'editorIndentGuide.background1': dark ? '#16233f' : '#e3e8f2', 'editorIndentGuide.activeBackground1': dark ? '#33486f' : '#aab6cd', 'editorOverviewRuler.border': '#00000000', 'scrollbar.shadow': '#00000000',
    },
  });
}
export { monaco };
