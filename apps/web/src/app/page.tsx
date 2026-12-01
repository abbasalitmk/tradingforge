'use client';

import { useCallback, useEffect, useState } from 'react';
import { type EngineId, type PlatformStateResponse, proxyApi } from '../lib/types';
import { TopBar } from '../components/layout/TopBar';
import { EngineWorkspace } from '../components/workspace/EngineWorkspace';
import { EmptyState } from '../components/ui/EmptyState';

export default function TradeForgerDesk() {
  const [activeTab, setActiveTab] = useState<EngineId>('equity');
  const [state, setState] = useState<PlatformStateResponse | null>(null);
  const [offline, setOffline] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const r = await proxyApi<PlatformStateResponse>('/engines/state');
    if (r.ok) {
      setState(r.data);
      setOffline(false);
      setErrorMsg(null);
    } else {
      setOffline(Boolean(r.offline));
      setErrorMsg(r.error);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 2_000);
    return () => clearInterval(timer);
  }, [refresh]);

  const activeSnapshot = state?.engines[activeTab] ?? null;

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg-canvas)', color: 'var(--text-primary)' }}>
      <TopBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        state={state}
        offline={offline}
        onRetryWs={async () => {
          await proxyApi('/transport/retry-ws', {});
          await refresh();
        }}
        onToggleForceHttp={async (force) => {
          await proxyApi('/transport/force-http', { force });
          await refresh();
        }}
        onKillAllLive={async () => {
          await proxyApi('/kill/live', {});
          await refresh();
        }}
      />

      <main>
        {activeSnapshot ? (
          <EngineWorkspace snapshot={activeSnapshot} onRefresh={refresh} />
        ) : (
          <div style={{ maxWidth: 640, margin: '80px auto', padding: 16 }}>
            <div className="tf-card" style={{ padding: 24 }}>
              <EmptyState
                title={offline ? 'Trading Engine Unreachable' : 'Connecting to TradeForger 3-Engine Core...'}
                subtitle={
                  offline
                    ? `Engine control server is offline (${errorMsg ?? '503'}). Zero simulated metrics displayed.`
                    : 'Loading isolated Equity, F&O, and Commodities state...'
                }
              />
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
