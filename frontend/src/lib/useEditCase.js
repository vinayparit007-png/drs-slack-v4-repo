import { useState } from 'react';
import { api } from './api.js';

// Shared "fetch the Edit Patient Case payload, then render the overlay"
// flow — used by both PatientDetail's kebab menu and Active Cases' row
// context menu, so the fetch/error-handling logic isn't duplicated at each
// call site. `editCase` carries the patientId alongside the fetched data
// since PatientIntakeOverlay needs both to PATCH the right record.
export function useEditCase(showToast) {
  const [editCase, setEditCase] = useState(null); // { patientId, data } | null

  async function openEditCase(patientId) {
    try {
      const data = await api.get(`/intake/patients/${patientId}`);
      setEditCase({ patientId, data });
    } catch (e) {
      showToast?.(e.message || 'Could not load this case for editing.', 'error');
    }
  }

  function closeEditCase() {
    setEditCase(null);
  }

  return { editCase, openEditCase, closeEditCase };
}
