import { createContext, useContext, useEffect, useRef, useState, useCallback, type ReactNode } from 'react';
import { api } from './api';
import { useAuth } from './auth';
import type { Emergency } from '../types';

export interface EmergencyContextValue {
  emergencies: Emergency[];
  count: number;
  loading: boolean;
  justAdded: boolean;
  refresh: () => Promise<void>;
}

const EmergencyContext = createContext<EmergencyContextValue | null>(null);

const POLL_MS = 4000;

export function EmergencyProvider({ children }: { children?: ReactNode }) {
  const { user } = useAuth();
  const [emergencies, setEmergencies] = useState<Emergency[]>([]);
  const [loading, setLoading] = useState(true);
  const [justAdded, setJustAdded] = useState(false);
  const knownIds = useRef<Set<number> | null>(null); // null = not yet fetched once
  const pulseTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const refresh = useCallback(async () => {
    try {
      const r = await api.get<{ emergencies?: Emergency[] }>('/emergencies');
      const list = r.emergencies || [];
      if (knownIds.current) {
        const known = knownIds.current;
        const isNew = list.some((e) => !known.has(e.id));
        if (isNew) {
          setJustAdded(true);
          clearTimeout(pulseTimer.current);
          pulseTimer.current = setTimeout(() => setJustAdded(false), 3000);
        }
      }
      knownIds.current = new Set(list.map((e) => e.id));
      setEmergencies(list);
    } catch {
      // ignore transient poll failures
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!user) {
      setEmergencies([]);
      knownIds.current = null;
      setLoading(false);
      return;
    }
    refresh();
    const id = setInterval(refresh, POLL_MS);
    return () => {
      clearInterval(id);
      clearTimeout(pulseTimer.current);
    };
  }, [user, refresh]);

  return (
    <EmergencyContext.Provider value={{ emergencies, count: emergencies.length, loading, justAdded, refresh }}>
      {children}
    </EmergencyContext.Provider>
  );
}

export function useEmergencies(): EmergencyContextValue {
  const ctx = useContext(EmergencyContext);
  if (!ctx) throw new Error('useEmergencies must be used inside <EmergencyProvider>');
  return ctx;
}
