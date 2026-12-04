import { useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { ToastProvider } from './context/ToastContext';
import { AppProvider, useApp } from './context/AppContext';
import { Layout } from './components/Layout';
import { BootError, BootSplash, DeniedPage } from './pages/BootPages';
import { OverviewPage } from './pages/OverviewPage';
import { DdnsPage } from './pages/DdnsPage';
import { WebPage } from './pages/WebPage';
import { CertificatesPage } from './pages/CertificatesPage';
import { FrpPage } from './pages/FrpPage';
import { LogsPage } from './pages/LogsPage';
import { SettingsPage } from './pages/SettingsPage';

function Gate() {
  const { me, status, denied, bootError, retryBoot, statusError } = useApp();
  const [retrying, setRetrying] = useState(false);

  if (denied) return <DeniedPage />;

  const retry = async () => {
    setRetrying(true);
    try {
      await retryBoot();
    } finally {
      setRetrying(false);
    }
  };

  if (!me) {
    if (bootError) return <BootError message={bootError.message} onRetry={retry} pending={retrying} />;
    return <BootSplash />;
  }

  if (!status) {
    if (bootError) return <BootError message={bootError.message} onRetry={retry} pending={retrying} />;
    if (statusError) return <BootError message={statusError.message} onRetry={retry} pending={retrying} />;
    return <BootSplash />;
  }

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<OverviewPage />} />
        <Route path="ddns" element={<DdnsPage />} />
        <Route path="web" element={<WebPage />} />
        <Route path="certificates" element={<CertificatesPage />} />
        <Route path="frp" element={<FrpPage />} />
        <Route path="logs" element={<LogsPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <AppProvider>
        <Gate />
      </AppProvider>
    </ToastProvider>
  );
}
