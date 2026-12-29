import { Component, type ReactNode } from 'react';
import { useStudio } from './lib/store.ts';
import { t } from './lib/i18n.ts';
import { Dashboard } from './components/Dashboard.tsx';
import { Dialogs } from './components/Dialogs.tsx';
import { Workbench } from './components/Workbench.tsx';

/** If a part of the interface fails, says so and offers a way back, instead of leaving an empty page. */
export class SafetyNet extends Component<{ children: ReactNode }, { failed: string | null }> {
  override state = { failed: null };
  static getDerivedStateFromError(error: unknown) { return { failed: String(error) }; }
  override render() {
    if (this.state.failed === null) return this.props.children;
    return <main className="gate"><h1>{t('Something went wrong on this page')}</h1><p>{t('Your text is kept in this browser.')}</p><p><code>{this.state.failed}</code></p><button type="button" className="primary" onClick={() => location.reload()}>{t('Reload')}</button></main>;
  }
}

export function App() {
  const { app, signedOut, problem, workspace, toasts } = useStudio();
  if (signedOut || problem) {
    return (
      <main className="gate">
        <img src="/brand/baobab-studio.webp" alt="Baobab Studio. Build. Create. Innovate." width="480" height="320" />
        <h1>{signedOut ? t('This browser is not signed in') : t('Baobab Studio is not running')}</h1>
        <p>{signedOut ? t('Open Baobab Studio from your applications, or with the link shown in the terminal where you started it. That signs this browser in.') : problem}</p>
        {problem && <button type="button" className="primary" onClick={() => location.reload()}>{t('Try again')}</button>}
      </main>
    );
  }
  if (!app) return <main className="gate" aria-busy="true"><img src="/brand/icon-192.png" alt="" width="96" height="96" /></main>;
  return (
    <>
      {workspace ? <Workbench /> : <Dashboard />}
      <Dialogs />
      <div className="toasts" role="status">{toasts.map((x) => <p key={x.id} className={x.error ? 'bad' : ''}>{x.text}</p>)}</div>
    </>
  );
}
