import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { X, Loader2, PackagePlus, RefreshCw, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { api, type AMSTray, type InventorySpool } from '../api/client';
import { Button } from './Button';
import { useToast } from '../contexts/ToastContext';
import { useAuth } from '../contexts/AuthContext';
import { useUiSettings } from '../hooks/useUiSettings';
import { formatSlotLabel } from '../utils/amsHelpers';
import { slotState, type ReceivedEntry, type SlotState } from '../utils/receiveSpools';
import { getSwatchStyle } from '../utils/colors';

/**
 * Receive spools through the AMS: the printer's own RFID reader as the
 * scanner. Each Bambu spool put into a slot is added to the inventory from
 * its tag by the AMS sync (auto_add_unknown_rfid), or linked to a matching
 * spool logged earlier. This dialog only watches the slots, offers a re-read,
 * and keeps a list of what this session received.
 */

interface ReceiveSpoolsModalProps {
  isOpen: boolean;
  onClose: () => void;
  spoolmanMode?: boolean;
}

function spoolTitle(spool: InventorySpool): string {
  return [spool.brand, spool.material, spool.subtype, spool.color_name].filter(Boolean).join(' ');
}

export function ReceiveSpoolsModal({ isOpen, onClose, spoolmanMode = false }: ReceiveSpoolsModalProps) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const { hasPermission } = useAuth();
  const queryClient = useQueryClient();

  const [pickedPrinterId, setPickedPrinterId] = useState<number | null>(null);
  const [since, setSince] = useState(() => Date.now());
  const [received, setReceived] = useState<Map<number, ReceivedEntry>>(new Map());
  const [rereading, setRereading] = useState<string | null>(null);
  // Spools already in the slots when the session started, per printer: they
  // were not received now and stay off the list.
  const baselineRef = useRef<Map<number, Set<number>>>(new Map());

  useEffect(() => {
    if (isOpen) {
      setSince(Date.now());
      setReceived(new Map());
      setRereading(null);
      baselineRef.current = new Map();
    }
  }, [isOpen]);

  const { data: settings } = useUiSettings({ enabled: isOpen });

  const { data: printers, isLoading: printersLoading } = useQuery({
    queryKey: ['printers'],
    queryFn: () => api.getPrinters(),
    enabled: isOpen,
  });

  const printerId = pickedPrinterId ?? printers?.[0]?.id ?? null;

  // The WebSocket keeps both of these current; the interval is a fallback.
  const { data: status, isLoading: statusLoading } = useQuery({
    queryKey: ['printerStatus', printerId],
    queryFn: () => api.getPrinterStatus(printerId!),
    enabled: isOpen && printerId !== null,
    refetchInterval: 5000,
  });

  const { data: assignments } = useQuery({
    queryKey: ['spool-assignments'],
    queryFn: () => api.getAssignments(),
    enabled: isOpen && !spoolmanMode,
    refetchInterval: 5000,
  });

  const slots = useMemo(() => {
    if (!status) return [];
    const out: { amsId: number; trayId: number; label: string; tray: AMSTray; state: SlotState }[] = [];
    for (const ams of status.ams ?? []) {
      for (const tray of ams.tray ?? []) {
        const assignment = assignments?.find(
          (a) => a.printer_id === printerId && a.ams_id === ams.id && a.tray_id === tray.id,
        );
        out.push({
          amsId: ams.id,
          trayId: tray.id,
          label: formatSlotLabel(ams.id, tray.id, ams.is_ams_ht, false, ams.ams_type),
          tray,
          state: slotState(tray, assignment, since),
        });
      }
    }
    return out;
  }, [status, assignments, printerId, since]);

  // Every spool seen in a slot during this session goes on the list, and stays
  // there after it is taken out.
  useEffect(() => {
    if (printerId === null || !status || !assignments) return;
    let baseline = baselineRef.current.get(printerId);
    if (!baseline) {
      baseline = new Set(slots.flatMap((s) => (s.state.kind === 'existing' ? [s.state.spool.id] : [])));
      baselineRef.current.set(printerId, baseline);
    }
    const fresh: ReceivedEntry[] = [];
    for (const s of slots) {
      if (s.state.kind === 'added') fresh.push({ spool: s.state.spool, slot: s.label, isNew: true });
      else if (s.state.kind === 'existing' && !baseline.has(s.state.spool.id)) {
        fresh.push({ spool: s.state.spool, slot: s.label, isNew: false });
      }
    }
    if (fresh.length === 0) return;
    setReceived((prev) => {
      const add = fresh.filter((e) => !prev.has(e.spool.id));
      if (add.length === 0) return prev;
      const next = new Map(prev);
      for (const e of add) next.set(e.spool.id, e);
      return next;
    });
  }, [slots, printerId, status, assignments]);

  const rereadMutation = useMutation({
    mutationFn: ({ amsId, trayId }: { amsId: number; trayId: number }) =>
      api.refreshAmsSlot(printerId!, amsId, trayId),
    onMutate: ({ amsId, trayId }) => setRereading(`${amsId}-${trayId}`),
    onSuccess: (result) => {
      if (!result.success) showToast(result.message, 'error');
      queryClient.invalidateQueries({ queryKey: ['printerStatus', printerId] });
      queryClient.invalidateQueries({ queryKey: ['spool-assignments'] });
    },
    onError: (error: Error) => showToast(error.message, 'error'),
    onSettled: () => setTimeout(() => setRereading(null), 3000),
  });

  if (!isOpen) return null;

  const printing = status?.state === 'RUNNING';
  const canReread = hasPermission('printers:ams_rfid') && !printing;
  const autoAddOff = settings?.auto_add_unknown_rfid === false;
  const entries = [...received.values()];
  const addedCount = entries.filter((e) => e.isNew).length;
  const existingCount = entries.length - addedCount;

  const stateText = (state: SlotState) => {
    switch (state.kind) {
      case 'empty':
        return <span className="text-bambu-gray">{t('inventory.receive.slotEmpty')}</span>;
      case 'noTag':
        return <span className="text-yellow-400">{t('inventory.receive.slotNoTag')}</span>;
      case 'reading':
        return (
          <span className="flex items-center gap-1 text-bambu-gray">
            <Loader2 className="w-3 h-3 animate-spin" />
            {t('inventory.receive.slotReading')}
          </span>
        );
      case 'added':
        return (
          <span className="text-bambu-green">
            {t('inventory.receive.slotAdded', { id: state.spool.id })}
          </span>
        );
      case 'existing':
        return (
          <span className="text-blue-400">
            {t('inventory.receive.slotExisting', { id: state.spool.id })}
          </span>
        );
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-start sm:items-center justify-center p-4 overflow-y-auto">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />

      <div className="relative w-full max-w-2xl bg-bambu-dark-secondary border border-bambu-dark-tertiary rounded-xl shadow-2xl max-h-[90vh] overflow-hidden flex flex-col my-auto">
        <div className="flex items-center justify-between p-4 border-b border-bambu-dark-tertiary">
          <div className="flex items-center gap-2">
            <PackagePlus className="w-5 h-5 text-bambu-green" />
            <h2 className="text-lg font-semibold text-white">{t('inventory.receive.title')}</h2>
          </div>
          <button onClick={onClose} className="p-1 text-bambu-gray hover:text-white rounded transition-colors" aria-label={t('common.close')}>
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 space-y-4 overflow-y-auto">
          {spoolmanMode ? (
            <p className="text-sm text-yellow-400">{t('inventory.receive.spoolmanMode')}</p>
          ) : (
            <>
              <p className="text-sm text-bambu-gray">{t('inventory.receive.description')}</p>

              {autoAddOff && (
                <div className="flex items-start gap-2 p-3 rounded-lg bg-yellow-500/10 border border-yellow-500/40 text-sm text-yellow-300">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{t('inventory.receive.autoAddOff')}</span>
                </div>
              )}
              {printing && (
                <div className="flex items-start gap-2 p-3 rounded-lg bg-yellow-500/10 border border-yellow-500/40 text-sm text-yellow-300">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{t('inventory.receive.printing')}</span>
                </div>
              )}

              <div>
                <label htmlFor="receive-printer-select" className="block text-xs font-medium text-bambu-gray uppercase tracking-wide mb-1">
                  {t('inventory.qrAssign.printer')}
                </label>
                <select
                  id="receive-printer-select"
                  value={printerId ?? ''}
                  onChange={(e) => setPickedPrinterId(Number(e.target.value))}
                  disabled={printersLoading || !printers?.length}
                  className="w-full px-3 py-2 bg-bambu-dark border border-bambu-dark-tertiary rounded-lg text-white text-sm focus:outline-none focus:border-bambu-green"
                >
                  {printers?.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>

              {statusLoading ? (
                <div className="flex justify-center py-6">
                  <Loader2 className="w-6 h-6 text-bambu-green animate-spin" />
                </div>
              ) : slots.length === 0 ? (
                <p className="text-center py-6 text-sm text-bambu-gray">{t('inventory.receive.noAms')}</p>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {slots.map((slot) => {
                    const key = `${slot.amsId}-${slot.trayId}`;
                    const spin = rereading === key;
                    return (
                      <div
                        key={key}
                        data-testid={`receive-slot-${key}`}
                        className="flex flex-col gap-1.5 p-2 rounded-lg border border-bambu-dark-tertiary bg-bambu-dark min-w-0"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-sm font-semibold text-white">{slot.label}</span>
                          {slot.tray.tray_color && slot.state.kind !== 'empty' && (
                            <span className="w-3.5 h-3.5 rounded-full border border-bambu-gray/50" style={getSwatchStyle(slot.tray.tray_color)} />
                          )}
                        </div>
                        <div className="text-xs text-white truncate min-h-[1rem]">
                          {slot.state.kind !== 'empty' ? slot.tray.tray_sub_brands || slot.tray.tray_type || '' : ''}
                        </div>
                        <div className="text-xs min-h-[1rem]">{stateText(slot.state)}</div>
                        <button
                          onClick={() => rereadMutation.mutate({ amsId: slot.amsId, trayId: slot.trayId })}
                          disabled={!canReread || spin || slot.state.kind === 'empty'}
                          title={printing ? t('printers.bedJog.disabledWhilePrinting') : undefined}
                          className="mt-auto flex items-center justify-center gap-1 px-2 py-1 rounded text-xs border border-bambu-dark-tertiary text-bambu-gray hover:text-white hover:border-bambu-gray disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          <RefreshCw className={`w-3 h-3 ${spin ? 'animate-spin' : ''}`} />
                          {t('printers.rfid.reread')}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-medium text-bambu-gray uppercase tracking-wide">
                    {t('inventory.receive.sessionTitle')}
                  </span>
                  <span className="text-xs text-bambu-gray">
                    {t('inventory.receive.sessionCounts', { added: addedCount, existing: existingCount })}
                  </span>
                </div>
                {entries.length === 0 ? (
                  <p className="text-sm text-bambu-gray py-2">{t('inventory.receive.sessionEmpty')}</p>
                ) : (
                  <ul className="divide-y divide-bambu-dark-tertiary border border-bambu-dark-tertiary rounded-lg">
                    {entries
                      .slice()
                      .reverse()
                      .map((e) => (
                        <li key={e.spool.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                          {e.spool.rgba && (
                            <span className="w-3.5 h-3.5 shrink-0 rounded-full border border-bambu-gray/50" style={getSwatchStyle(e.spool.rgba)} />
                          )}
                          <span className="text-white truncate flex-1">{spoolTitle(e.spool)}</span>
                          <span className="text-xs text-bambu-gray">#{e.spool.id} · {e.slot}</span>
                          {e.isNew ? (
                            <span className="flex items-center gap-1 text-xs text-bambu-green">
                              <CheckCircle2 className="w-3 h-3" />
                              {t('inventory.receive.badgeNew')}
                            </span>
                          ) : (
                            <span className="text-xs text-blue-400">{t('inventory.receive.badgeExisting')}</span>
                          )}
                        </li>
                      ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>

        <div className="flex justify-end p-4 border-t border-bambu-dark-tertiary">
          <Button variant="secondary" onClick={onClose}>
            {t('common.close')}
          </Button>
        </div>
      </div>
    </div>
  );
}
