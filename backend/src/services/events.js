import { EventEmitter } from 'node:events';

/** In-process event bus; the dashboard subscribes through Server-Sent Events (/api/events). */
export const bus = new EventEmitter();
bus.setMaxListeners(100);
