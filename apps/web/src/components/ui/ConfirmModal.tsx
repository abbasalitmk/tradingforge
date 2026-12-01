'use client';

import { useEffect, useId, useRef, useState } from 'react';

export interface ConfirmModalProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  tone?: 'danger' | 'live' | 'neutral';
  requirePhrase?: string;
  checkboxLabel?: string;
  pending?: boolean;
  onConfirm: (checked: boolean) => void;
  onClose: () => void;
}

/**
 * Native modal <dialog> confirmation following Modern Web Guidance:
 *  - Uses showModal() for native top-layer, inert background, Esc, and focus restoration.
 *  - No redundant role="dialog" or aria-modal.
 *  - Safe Cancel action receives autofocus on destructive confirmations.
 */
export function ConfirmModal({
  open,
  title,
  description,
  confirmLabel,
  tone = 'danger',
  requirePhrase,
  checkboxLabel,
  pending = false,
  onConfirm,
  onClose,
}: ConfirmModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [typed, setTyped] = useState('');
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      setTyped('');
      setChecked(false);
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  const phraseOk = !requirePhrase || typed.trim().toUpperCase() === requirePhrase.toUpperCase();

  return (
    <dialog
      ref={dialogRef}
      className="tf-dialog"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        if (!pending) onClose();
      }}
      onClick={(e) => {
        if (pending) return;
        const dlg = dialogRef.current;
        if (!dlg) return;
        const r = dlg.getBoundingClientRect();
        const outside = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
        if (outside) onClose();
      }}
    >
      <div style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <h1 id={titleId} style={{ margin: 0, fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
          {title}
        </h1>
        <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
          {description}
        </p>

        {checkboxLabel && (
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '8px 10px',
              borderRadius: 4,
              border: '1px solid var(--border-hairline)',
              background: 'var(--bg-canvas)',
              fontSize: 12,
              color: 'var(--text-primary)',
            }}
          >
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
            />
            <span>{checkboxLabel}</span>
          </label>
        )}

        {requirePhrase && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
              Type <strong className="mono" style={{ color: 'var(--text-primary)' }}>{requirePhrase}</strong> to confirm
            </label>
            <input
              className="tf-input mono"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={requirePhrase}
              autoComplete="off"
            />
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
          <button
            type="button"
            className="tf-btn"
            autoFocus
            disabled={pending}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className={`tf-btn ${tone === 'danger' ? 'tf-btn-danger' : tone === 'live' ? 'tf-btn-primary' : ''}`}
            disabled={!phraseOk || pending}
            onClick={() => onConfirm(checked)}
          >
            {pending ? 'Working...' : confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
