"use client";

import React from "react";
import { CircleAlert, CircleCheck, X } from "lucide-react";
import { ToastItem } from "@/hooks/useToast";

export function ToastContainer({ toasts, onClose }: { toasts: ToastItem[]; onClose: (id: string) => void }) {
  if (toasts.length === 0) return null;
  return (
    <div className="toasts">
      {toasts.map((toast) => {
        const isError = toast.tone === "error";
        const Icon = isError ? CircleAlert : CircleCheck;
        return (
          <div key={toast.id} role={isError ? "alert" : "status"} className={`toast ${isError ? "toast-error" : ""}`}>
            <Icon size={20} aria-hidden="true" />
            <span>{toast.message}</span>
            <button type="button" className="icon-btn" onClick={() => onClose(toast.id)} aria-label="Dismiss">
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
