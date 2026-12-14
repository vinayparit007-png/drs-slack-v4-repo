// Global open/close state for the full-screen Patient Intake overlay, so the
// Sidebar's "New Patient Case" button can trigger it from any page — same
// shape as EmergencyProvider/ToastProvider in main.tsx.
import { createContext, useContext, useState, useCallback, type ReactNode } from 'react';

export interface IntakeOverlayContextValue {
  open: boolean;
  openIntake: () => void;
  closeIntake: () => void;
}

const IntakeOverlayContext = createContext<IntakeOverlayContextValue | null>(null);

export function IntakeOverlayProvider({ children }: { children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const openIntake = useCallback(() => setOpen(true), []);
  const closeIntake = useCallback(() => setOpen(false), []);
  return (
    <IntakeOverlayContext.Provider value={{ open, openIntake, closeIntake }}>
      {children}
    </IntakeOverlayContext.Provider>
  );
}

export function useIntakeOverlay(): IntakeOverlayContextValue {
  const ctx = useContext(IntakeOverlayContext);
  if (!ctx) throw new Error('useIntakeOverlay must be used inside <IntakeOverlayProvider>');
  return ctx;
}
