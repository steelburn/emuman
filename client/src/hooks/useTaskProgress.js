import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';

export function newTaskClientId() {
  return globalThis.crypto?.randomUUID?.() || `task-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function useTaskProgress(clientId, kind = null) {
  const [task, setTask] = useState(null);

  useEffect(() => {
    if (!clientId) {
      setTask(null);
      return;
    }
    let cancelled = false;
    let timer = null;

    const poll = async () => {
      try {
        const data = await api.get('/api/host/tasks?limit=50');
        if (cancelled) return;
        const found = (data.tasks || []).find(
          (t) => t.clientId === clientId && (!kind || t.kind === kind),
        );
        if (found) setTask(found);
      } catch {
        /* keep the last known progress */
      }
    };

    poll();
    timer = setInterval(poll, 500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [clientId, kind]);

  return task;
}
