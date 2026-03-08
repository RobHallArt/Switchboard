// Typed Event Bus — Pub/sub for Switchboard live events
// Synchronous fire-and-forget, never blocks SIP processing

export type EventType =
  | "registration"
  | "call:start"
  | "call:action"
  | "call:dtmf"
  | "call:end";

export interface SwitchboardEvent {
  type: EventType;
  data: Record<string, any>;
  timestamp: number;
}

export type EventListener = (event: SwitchboardEvent) => void;

export interface EventBus {
  emit(type: EventType, data: Record<string, any>): void;
  on(type: EventType, listener: EventListener): void;
  onAll(listener: EventListener): void;
  off(type: EventType, listener: EventListener): void;
  offAll(listener: EventListener): void;
}

export function createEventBus(): EventBus {
  const listeners = new Map<EventType, Set<EventListener>>();
  const globalListeners = new Set<EventListener>();

  function emit(type: EventType, data: Record<string, any>): void {
    const event: SwitchboardEvent = { type, data, timestamp: Date.now() };

    // Fire type-specific listeners
    const typeListeners = listeners.get(type);
    if (typeListeners) {
      for (const listener of typeListeners) {
        try {
          listener(event);
        } catch (err) {
          console.error(`[eventbus] Listener error on "${type}":`, err);
        }
      }
    }

    // Fire global listeners
    for (const listener of globalListeners) {
      try {
        listener(event);
      } catch (err) {
        console.error(`[eventbus] Global listener error on "${type}":`, err);
      }
    }
  }

  function on(type: EventType, listener: EventListener): void {
    let set = listeners.get(type);
    if (!set) {
      set = new Set();
      listeners.set(type, set);
    }
    set.add(listener);
  }

  function onAll(listener: EventListener): void {
    globalListeners.add(listener);
  }

  function off(type: EventType, listener: EventListener): void {
    listeners.get(type)?.delete(listener);
  }

  function offAll(listener: EventListener): void {
    globalListeners.delete(listener);
  }

  return { emit, on, onAll, off, offAll };
}
