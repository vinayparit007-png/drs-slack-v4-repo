// Global open/close state for the full-screen Patient Intake overlay, so the
// Sidebar's "New Patient Case" button can trigger it from any page — same
// shape as EmergencyProvider/ToastProvider in main.jsx.
import { createContext, useContext, useState, useCallback } from 'react';

const IntakeOverlayContext = createContext(null);

export function IntakeOverlayProvider({ children }) {
  const [open, setOpen] = useState(false);
  const openIntake = useCallback(() => setOpen(true), []);
  const closeIntake = useCallback(() => setOpen(false), []);
  return (
    <IntakeOverlayContext.Provider value={{ open, openIntake, closeIntake }}>
      {children}
    </IntakeOverlayContext.Provider>
  );
}

export function useIntakeOverlay() {
  return useContext(IntakeOverlayContext);
}
