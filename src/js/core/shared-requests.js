function abortError() {
  return new DOMException('请求已取消', 'AbortError');
}

export function createSharedRequests() {
  const pending = new Map();

  return function subscribe(key, start, signal) {
    if (signal?.aborted) return Promise.reject(abortError());
    let request = pending.get(key);
    if (!request) {
      const controller = new AbortController();
      request = { controller, listeners: new Set() };
      pending.set(key, request);
      const complete = (method, value) => {
        if (pending.get(key) === request) pending.delete(key);
        for (const listener of request.listeners) listener[method](value);
        request.listeners.clear();
      };
      Promise.resolve().then(() => {
        if (controller.signal.aborted) throw abortError();
        return start(controller.signal);
      }).then((result) => complete('resolve', result), (error) => complete('reject', error));
    }

    return new Promise((resolve, reject) => {
      const abort = () => {
        request.listeners.delete(listener);
        listener.reject(abortError());
        if (!request.listeners.size && pending.get(key) === request) {
          pending.delete(key);
          request.controller.abort();
        }
      };
      const listener = {
        resolve(value) {
          signal?.removeEventListener('abort', abort);
          resolve(value);
        },
        reject(error) {
          signal?.removeEventListener('abort', abort);
          reject(error);
        },
      };
      request.listeners.add(listener);
      signal?.addEventListener('abort', abort);
    });
  };
}
