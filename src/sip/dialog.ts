// SIP Dialog & Transaction State Management
// Tracks call dialogs and individual transactions within them

export type DialogState = "early" | "confirmed" | "terminated";
export type TransactionState = "trying" | "proceeding" | "completed" | "terminated";

export interface Dialog {
  id: string;          // Call-ID + fromTag + toTag
  callId: string;
  fromTag: string;
  toTag: string;
  state: DialogState;
  callerBranch: string;   // Via branch from the original INVITE (caller side)
  calleeBranch: string;   // Via branch we use when forwarding to callee
  callerAddress: string;
  callerPort: number;
  calleeAddress: string;
  calleePort: number;
  callerUri: string;      // Request-URI or Contact of caller
  calleeUri: string;      // Request-URI or Contact of callee
  createdAt: number;
}

export interface Transaction {
  id: string;          // branch + method
  branch: string;
  method: string;
  state: TransactionState;
  createdAt: number;
}

export interface DialogManager {
  createDialog(params: Omit<Dialog, "id" | "createdAt">): Dialog;
  findDialog(callId: string, fromTag: string, toTag?: string): Dialog | undefined;
  findDialogByCallId(callId: string): Dialog | undefined;
  findDialogByBranch(branch: string): Dialog | undefined;
  updateDialogState(dialog: Dialog, state: DialogState): void;
  removeDialog(dialog: Dialog): void;
  getActiveDialogs(): Dialog[];

  createTransaction(branch: string, method: string): Transaction;
  findTransaction(branch: string, method: string): Transaction | undefined;
  removeTransaction(tx: Transaction): void;

  startCleanup(): void;
  stopCleanup(): void;
}

const TRANSACTION_TIMEOUT = 64_000; // 64 seconds (Timer B, RFC 3261 §17.1.1.2)
const DIALOG_STALE_TIMEOUT = 3600_000; // 1 hour for stale dialogs
const CLEANUP_INTERVAL = 30_000;

export function createDialogManager(): DialogManager {
  const dialogs = new Map<string, Dialog>();
  const transactions = new Map<string, Transaction>();
  // Index: branch → dialog for quick lookup during response forwarding
  const branchIndex = new Map<string, Dialog>();
  let cleanupTimer: ReturnType<typeof setInterval> | null = null;

  function makeDialogId(callId: string, fromTag: string, toTag: string): string {
    return `${callId}:${fromTag}:${toTag}`;
  }

  function createDialog(params: Omit<Dialog, "id" | "createdAt">): Dialog {
    const id = makeDialogId(params.callId, params.fromTag, params.toTag);
    const dialog: Dialog = {
      ...params,
      id,
      createdAt: Date.now(),
    };
    dialogs.set(id, dialog);

    // Index by both branches for lookup during response forwarding
    branchIndex.set(params.callerBranch, dialog);
    branchIndex.set(params.calleeBranch, dialog);

    console.log(
      `[dialog] Created: ${params.callId} (${params.state})`
    );
    return dialog;
  }

  function findDialog(
    callId: string,
    fromTag: string,
    toTag?: string
  ): Dialog | undefined {
    if (toTag) {
      return dialogs.get(makeDialogId(callId, fromTag, toTag));
    }
    // Search by Call-ID + fromTag only (toTag may not be known yet)
    for (const dialog of dialogs.values()) {
      if (
        dialog.callId === callId &&
        (dialog.fromTag === fromTag || dialog.toTag === fromTag)
      ) {
        return dialog;
      }
    }
    return undefined;
  }

  function findDialogByCallId(callId: string): Dialog | undefined {
    for (const dialog of dialogs.values()) {
      if (dialog.callId === callId) {
        return dialog;
      }
    }
    return undefined;
  }

  function findDialogByBranch(branch: string): Dialog | undefined {
    return branchIndex.get(branch);
  }

  function updateDialogState(dialog: Dialog, state: DialogState): void {
    const oldState = dialog.state;
    dialog.state = state;
    console.log(`[dialog] ${dialog.callId}: ${oldState} → ${state}`);
  }

  function removeDialog(dialog: Dialog): void {
    dialogs.delete(dialog.id);
    branchIndex.delete(dialog.callerBranch);
    branchIndex.delete(dialog.calleeBranch);
    console.log(`[dialog] Removed: ${dialog.callId}`);
  }

  function getActiveDialogs(): Dialog[] {
    return Array.from(dialogs.values()).filter(
      (d) => d.state !== "terminated"
    );
  }

  function createTransaction(branch: string, method: string): Transaction {
    const id = `${branch}:${method}`;
    const tx: Transaction = {
      id,
      branch,
      method,
      state: "trying",
      createdAt: Date.now(),
    };
    transactions.set(id, tx);
    return tx;
  }

  function findTransaction(branch: string, method: string): Transaction | undefined {
    return transactions.get(`${branch}:${method}`);
  }

  function removeTransaction(tx: Transaction): void {
    transactions.delete(tx.id);
  }

  function cleanup(): void {
    const now = Date.now();

    // Clean up stale transactions
    for (const [id, tx] of transactions) {
      if (now - tx.createdAt > TRANSACTION_TIMEOUT) {
        transactions.delete(id);
      }
    }

    // Clean up terminated or very old dialogs
    for (const [id, dialog] of dialogs) {
      if (
        dialog.state === "terminated" ||
        now - dialog.createdAt > DIALOG_STALE_TIMEOUT
      ) {
        branchIndex.delete(dialog.callerBranch);
        branchIndex.delete(dialog.calleeBranch);
        dialogs.delete(id);
      }
    }
  }

  function startCleanup(): void {
    if (!cleanupTimer) {
      cleanupTimer = setInterval(cleanup, CLEANUP_INTERVAL);
    }
  }

  function stopCleanup(): void {
    if (cleanupTimer) {
      clearInterval(cleanupTimer);
      cleanupTimer = null;
    }
  }

  return {
    createDialog,
    findDialog,
    findDialogByCallId,
    findDialogByBranch,
    updateDialogState,
    removeDialog,
    getActiveDialogs,
    createTransaction,
    findTransaction,
    removeTransaction,
    startCleanup,
    stopCleanup,
  };
}
