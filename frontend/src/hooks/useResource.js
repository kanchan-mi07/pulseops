import { useCallback, useEffect, useState } from 'react';
import { message } from '../api/client.js';

export function useResource(key, request) {
  const [state, setState] = useState(null);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision(value => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    request({ signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setState({ key, data: result.data.data });
    }).catch(error => {
      if (!controller.signal.aborted) setState({ key, error: message(error) });
    });
    return () => controller.abort();
  }, [key, request, revision]);

  return { ...(state?.key === key ? state : {}), reload };
}
