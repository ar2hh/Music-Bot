export interface Deletable {
  delete(): Promise<unknown>;
}

// For messages that clean up after themselves; one that is already gone is fine.
export function deleteLater(target: Deletable, delayMs: number): void {
  setTimeout(() => void target.delete().catch(() => {}), delayMs);
}
