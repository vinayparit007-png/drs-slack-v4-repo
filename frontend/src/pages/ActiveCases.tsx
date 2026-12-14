import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Layout from '../components/Layout';
import ContextMenu from '../components/ContextMenu';
import PatientIntakeOverlay from '../components/PatientIntakeOverlay';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useToast } from '../components/Toast';
import { useContextMenu } from '../lib/useContextMenu';
import { useEditCase } from '../lib/useEditCase';
import { useLongPress } from '../lib/useLongPress';
import type { ContextMenuItem, ContextMenuState, OpenMenu } from '../lib/useContextMenu';
import type { PatientSummary, User } from '../types';

const RISK_STYLES: Record<string, { chip: string; label: string }> = {
  high:   { chip: 'bg-[#FFDAD6] text-[#BA1A1A] border border-[#BA1A1A]/20', label: 'High Risk' },
  medium: { chip: 'bg-amber-50 text-amber-700 border border-amber-200',    label: 'Medium' },
  low:    { chip: 'bg-emerald-50 text-emerald-700 border border-emerald-200', label: 'Low' },
};

export default function ActiveCases() {
  const nav = useNavigate();
  const { user } = useAuth();
  const { showToast } = useToast();
  const { menu, openMenu, closeMenu } = useContextMenu();
  const { editCase, openEditCase, closeEditCase } = useEditCase(showToast);
  const [patients, setPatients] = useState<PatientSummary[]>([]);
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(true);

  function loadPatients() {
    return api.get<{ patients: PatientSummary[] }>('/patients')
      .then((r) => setPatients(r.patients))
      .catch(() => setPatients([]));
  }

  useEffect(() => {
    loadPatients().finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function deletePatientCase(p: PatientSummary) {
    if (!window.confirm(
      `Delete ${p.full_name}'s entire case? This permanently removes all notes, treatments, orders, allergies, and records for this patient. This cannot be undone.`
    )) return;
    try {
      await api.delete(`/patients/${p.id}`);
      setPatients((list) => list.filter((x) => x.id !== p.id));
      showToast('Patient case deleted.', 'success');
    } catch (e) {
      showToast(errorMessage(e, 'Could not delete this case.'), 'error');
    }
  }

  const filtered = patients.filter(
    (p) =>
      !q ||
      p.full_name.toLowerCase().includes(q.toLowerCase()) ||
      p.external_id.toLowerCase().includes(q.toLowerCase())
  );

  return (
    <Layout>
      <div className="flex-1 overflow-y-auto custom-scrollbar px-6 md:px-8 pb-8 space-y-4">
        <div className="rounded-[24px] bg-white shadow-[0_4px_30px_rgba(0,0,0,0.05)] border border-slate-100 p-6">
          <div className="flex items-center justify-between gap-4 mb-5">
            <div>
              <h1 className="text-2xl font-bold text-[#0F172A]">Active Cases</h1>
              <p className="text-sm text-slate-500 mt-0.5">
                Patients your department is currently collaborating on.
              </p>
            </div>
            <div className="relative w-72">
              <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-[18px]">
                search
              </span>
              <input
                type="text"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Filter by name or ID…"
                className="w-full pl-10 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-full text-sm focus:outline-none focus:border-[#2304CF] focus:ring-1 focus:ring-[#2304CF]"
              />
            </div>
          </div>

          {loading ? (
            <p className="text-slate-400 text-sm py-8 text-center">Loading…</p>
          ) : filtered.length === 0 ? (
            <p className="text-slate-400 text-sm py-8 text-center">
              No patients match your view.
            </p>
          ) : (
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-slate-100 text-slate-500 text-xs uppercase tracking-wider">
                  <th className="pb-3 font-semibold">Patient</th>
                  <th className="pb-3 font-semibold">Age / Sex</th>
                  <th className="pb-3 font-semibold">Risk</th>
                  <th className="pb-3 font-semibold">Admitted</th>
                  <th className="pb-3 font-semibold text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {filtered.map((p) => (
                  <PatientRow
                    key={p.id}
                    p={p}
                    user={user}
                    menu={menu}
                    openMenu={openMenu}
                    onOpen={() => nav(`/patients/${p.id}`)}
                    onEdit={() => openEditCase(p.id)}
                    onDelete={() => deletePatientCase(p)}
                  />
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {editCase && (
        <PatientIntakeOverlay
          patientId={editCase.patientId}
          initial={editCase.data}
          onClose={closeEditCase}
          onSaved={() => { loadPatients(); closeEditCase(); }}
        />
      )}

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={closeMenu} />}
    </Layout>
  );
}

interface PatientRowProps {
  p: PatientSummary;
  user: User | null;
  menu: ContextMenuState | null;
  openMenu: OpenMenu;
  onOpen: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

function PatientRow({ p, user, menu, openMenu, onOpen, onEdit, onDelete }: PatientRowProps) {
  const rs = RISK_STYLES[p.risk_level] || RISK_STYLES.low;
  const canDelete = !p.is_permanent && (user?.role === 'admin' || p.primary_doctor_id === user?.id);
  const menuKey = `case-${p.id}`;
  const isSelected = menu?.id === menuKey;

  const menuItems: ContextMenuItem[] = [
    { key: 'edit', label: 'Edit / Add Info', icon: 'edit_note', onClick: onEdit },
    { divider: true },
    {
      key: 'delete',
      label: 'Delete Case',
      icon: 'delete',
      danger: true,
      disabled: !canDelete,
      disabledReason: p.is_permanent
        ? 'This is a permanent case and cannot be deleted.'
        : !canDelete
          ? 'Only the primary doctor or an admin can delete this case.'
          : undefined,
      onClick: onDelete,
    },
  ];
  const longPress = useLongPress((e) => openMenu(e, menuKey, menuItems));

  return (
    <tr
      className={`hover:bg-slate-50 cursor-pointer group ${isSelected ? 'bg-[#E0E0FF]/30' : ''}`}
      onClick={onOpen}
      onContextMenu={(e) => openMenu(e, menuKey, menuItems)}
      {...longPress}
    >
      <td className="py-4">
        <div className="flex items-center gap-3">
          <img className="w-9 h-9 rounded-full" src={p.avatar_url ?? undefined} alt="" />
          <div>
            <div className="font-semibold text-slate-900 group-hover:text-[#2304CF] transition-colors">
              {p.full_name}
            </div>
            <div className="text-xs text-slate-500">{p.external_id}</div>
          </div>
        </div>
      </td>
      <td className="py-4 text-sm text-slate-600">
        {p.age} / {p.gender}
      </td>
      <td className="py-4">
        <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold ${rs.chip}`}>
          {rs.label}
        </span>
      </td>
      <td className="py-4 text-sm text-slate-600">
        {new Date(p.admitted_on).toLocaleDateString()}
      </td>
      <td className="py-4 text-right text-sm text-slate-600 capitalize">
        {p.status}
      </td>
    </tr>
  );
}
