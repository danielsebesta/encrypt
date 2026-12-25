/** How a step guide tells the dialog around it what to write in its header. */
export const MODAL_GUIDE = Symbol('modal-guide');

export interface ModalGuide {
  set(next: { step: string; titleId: string } | null): void;
}
