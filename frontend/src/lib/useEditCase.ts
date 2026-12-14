import { useState } from 'react';
import { api, errorMessage } from './api';
import type { EditCaseData, ShowToast } from '../types';

export interface EditCaseState {
  patientId: number | string;
  data: EditCaseData;
}

// Shared "fetch the Edit Patient Case payload, then render the overlay"
// flow — used by both PatientDetail's kebab menu and Active Cases' row
// context menu, so the fetch/error-handling logic isn't duplicated at each
// call site. `editCase` carries the patientId alongside the fetched data
// since PatientIntakeOverlay needs both to PATCH the right record.
export function useEditCase(showToast?: ShowToast) {
  const [editCase, setEditCase] = useState<EditCaseState | null>(null);

  async function openEditCase(patientId: number | string) {
    try {
      const data = await api.get<EditCaseData>(`/intake/patients/${patientId}`);
      setEditCase({ patientId, data });
    } catch (e) {
      showToast?.(errorMessage(e, 'Could not load this case for editing.'), 'error');
    }
  }

  function closeEditCase() {
    setEditCase(null);
  }

  return { editCase, openEditCase, closeEditCase };
}
