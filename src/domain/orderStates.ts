// Order state table (D2). The stepper moves one step forward; cancel from any open state;
// close (with the real weight) from any open state, because the evening question may come
// before the owner touched the stepper.
export type Status = 'new' | 'prepaid' | 'in_work' | 'ready' | 'issued' | 'closed' | 'cancelled';
export const FLOW: Status[] = ['new', 'prepaid', 'in_work', 'ready', 'issued', 'closed'];
export const STATUS_LABEL: Record<Status, string> = {
  new: 'Нове', prepaid: 'Передоплата', in_work: 'У роботі', ready: 'Готово', issued: 'Видано', closed: 'Закрито', cancelled: 'Скасовано',
};
export const OPEN: Status[] = ['new', 'prepaid', 'in_work', 'ready', 'issued'];
export function isOpen(s: Status): boolean { return OPEN.includes(s); }

export function canStep(from: Status, to: Status): boolean {
  const i = FLOW.indexOf(from);
  return i >= 0 && to !== 'closed' && FLOW[i + 1] === to;
}
export function canCancel(from: Status): boolean { return isOpen(from); }
export function canClose(from: Status): boolean { return isOpen(from); }
