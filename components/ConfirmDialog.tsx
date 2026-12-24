"use client";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import Modal from "./Modal";

type Props = {
  title: string; // "Delete chat?"
  message: React.ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

/**
 * Asks before something that can't be undone. Escape, the backdrop and Cancel all back out; Enter confirms.
 * Rendered at the top of the page, so it covers the whole window even when opened from the sidebar (whose
 * transform would otherwise keep a fixed overlay inside it).
 */
export default function ConfirmDialog({ title, message, confirmLabel = "Delete", danger = true, onConfirm, onCancel }: Props) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    confirmRef.current?.focus();
  }, []);
  return createPortal(
    <Modal title={title} onClose={onCancel}>
      <div className="space-y-4 p-6" role="alertdialog" aria-labelledby="confirm-title" aria-describedby="confirm-message">
        <h2 id="confirm-title" className="text-lg font-medium">{title}</h2>
        <div id="confirm-message" className="text-[15px] text-muted">{message}</div>
        <div className="flex justify-end gap-2 pt-2">
          <button onClick={onCancel} className="h-9 rounded-lg border border-line px-4 text-sm font-medium transition-colors hover:bg-surface">Cancel</button>
          <button
            ref={confirmRef}
            onClick={onConfirm}
            className={`h-9 rounded-lg px-4 text-sm font-medium transition-opacity hover:opacity-90 ${danger ? "bg-danger-fill text-on-danger" : "bg-nv text-on-nv"}`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </Modal>,
    document.body,
  );
}
