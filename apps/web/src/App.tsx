import { useStudio } from './lib/store.ts';
import { t } from './lib/i18n.ts';
import { Dashboard } from './components/Dashboard.tsx';
import { Dialogs } from './components/Dialogs.tsx';
import { Workbench } from './components/Workbench.tsx';

export function App() {
  const { app, signedOut, problem, workspace, toasts } = useStudio();
  if (signedOut || problem) {
    return (
      <main className="gate">
        <img src="/brand/baobab-studio.webp" alt="Baobab Studio. Build. Create. Innovate." width="480" height="320" />
        <h1>{signedOut ? t('This browser is not signed in') : t('Baobab Studio is not running')}</h1>
        <p>{signedOut ? t('Open the link shown in the terminal where you started Baobab Studio. It signs this browser in.') : problem}</p>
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
