import { useEffect, useState } from 'react';

export interface LiveOracleAgent {
  id: number;
  key: string;
  name: string;
  status: 'active' | 'waiting' | string;
  caoStatus: string;
  provider: string;
  model?: string | null;
  effort?: string | null;
  kind: string;
  activity?: string;
  hasFullTranscript: boolean;
}

export function useLiveOracleAgents(enabled: boolean): {
  agents: LiveOracleAgent[];
  connected: boolean;
  lastUpdated: number | null;
} {
  const [agents, setAgents] = useState<LiveOracleAgent[]>([]);
  const [connected, setConnected] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let fetching = false;
    const refresh = async () => {
      if (fetching) return;
      fetching = true;
      try {
        const result = await fetch('/api/oracle/agents', { cache: 'no-store' });
        if (!result.ok) throw Error(`Agent feed returned ${result.status}`);
        const data = (await result.json()) as { agents?: LiveOracleAgent[] };
        if (!Array.isArray(data.agents)) throw Error('Agent feed missing agents');
        if (active) {
          setAgents(data.agents);
          setConnected(true);
          setLastUpdated(Date.now());
        }
      } catch {
        if (active) setConnected(false);
      } finally {
        fetching = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 2500);
    const onFocus = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener('visibilitychange', onFocus);
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onFocus);
      window.removeEventListener('focus', onFocus);
    };
  }, [enabled]);
  return { agents, connected, lastUpdated };
}
