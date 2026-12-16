/**
 * Receive spools through the AMS: the dialog watches the slots and lists the
 * spools received this session. The inventory work itself is the AMS sync's.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { screen, fireEvent, render, waitFor } from '../utils';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { ReceiveSpoolsModal } from '../../components/ReceiveSpoolsModal';
import { slotState } from '../../utils/receiveSpools';
import type { AMSTray, InventorySpool, SpoolAssignment } from '../../api/client';

const UUID_A = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const UUID_B = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';

function tray(id: number, extra: Partial<AMSTray> = {}): Partial<AMSTray> {
  return { id, ...extra };
}

function spool(id: number, extra: Partial<InventorySpool> = {}): Partial<InventorySpool> {
  return { id, material: 'PLA', subtype: 'Basic', brand: 'Bambu Lab', color_name: 'Black', rgba: '000000FF', tag_uid: null, tray_uuid: null, created_at: new Date().toISOString(), ...extra };
}

function noop() {}

let trays: Partial<AMSTray>[];
let assignments: Partial<SpoolAssignment>[];
let rereads: string[];

describe('slotState', () => {
  const since = Date.now();
  it('reads an absent spool as empty and an untagged one as no tag', () => {
    expect(slotState({ id: 0, exists: false } as AMSTray, undefined, since).kind).toBe('empty');
    expect(slotState({ id: 0, tray_type: 'PETG', exists: true } as AMSTray, undefined, since).kind).toBe('noTag');
  });
  it('waits for the assignment while a tagged spool is being read', () => {
    expect(slotState({ id: 0, tray_type: 'PLA', tray_uuid: UUID_A } as AMSTray, undefined, since).kind).toBe('reading');
  });
  it('tells a spool created now from one logged before', () => {
    const t = { id: 0, tray_type: 'PLA', tray_uuid: UUID_A } as AMSTray;
    const fresh = { spool: spool(1, { tray_uuid: UUID_A }) } as SpoolAssignment;
    const old = { spool: spool(2, { tray_uuid: UUID_A, created_at: '2026-01-01T00:00:00Z' }) } as SpoolAssignment;
    expect(slotState(t, fresh, since).kind).toBe('added');
    expect(slotState(t, old, since).kind).toBe('existing');
  });
  it('does not take the previous spool of the slot for the new one', () => {
    const t = { id: 0, tray_type: 'PLA', tray_uuid: UUID_B } as AMSTray;
    const stale = { spool: spool(1, { tray_uuid: UUID_A }) } as SpoolAssignment;
    expect(slotState(t, stale, since).kind).toBe('reading');
  });
});

describe('ReceiveSpoolsModal', () => {
  beforeEach(() => {
    trays = [tray(0, { exists: false }), tray(1, { exists: false }), tray(2, { exists: false }), tray(3, { exists: false })];
    assignments = [];
    rereads = [];
    server.use(
      http.get('/api/v1/printers/', () => HttpResponse.json([{ id: 1, name: 'H2S' }])),
      http.get('/api/v1/printers/1/status', () =>
        HttpResponse.json({ state: 'IDLE', ams: [{ id: 0, is_ams_ht: false, tray: trays }], vt_tray: [] }),
      ),
      http.get('/api/v1/inventory/assignments', () => HttpResponse.json(assignments)),
      http.post('/api/v1/printers/1/ams/:ams/slot/:slot/refresh', ({ params }) => {
        rereads.push(`${params.ams}-${params.slot}`);
        return HttpResponse.json({ success: true, message: 'ok' });
      }),
    );
  });

  it('lists a spool added from its tag, and leaves out what was loaded before', async () => {
    trays[0] = tray(0, { tray_type: 'PLA', tray_sub_brands: 'PLA Basic', tray_color: '000000FF', tray_uuid: UUID_A, exists: true });
    assignments = [{ printer_id: 1, ams_id: 0, tray_id: 0, spool: spool(5, { tray_uuid: UUID_A, created_at: '2026-01-01T00:00:00Z' }) as InventorySpool }];
    trays[1] = tray(1, { tray_type: 'PLA', tray_sub_brands: 'PLA Matte', tray_color: 'FFFFFFFF', tray_uuid: UUID_B, exists: true });

    render(<ReceiveSpoolsModal isOpen onClose={noop} />);
    expect(await screen.findByText('In inventory #5')).toBeInTheDocument();
    expect(screen.getByText('Reading tag…')).toBeInTheDocument();
    expect(screen.getByText('Nothing received yet.')).toBeInTheDocument();

    // The AMS sync adds the spool in A2; the next poll shows it.
    assignments = [
      ...assignments,
      { printer_id: 1, ams_id: 0, tray_id: 1, spool: spool(9, { tray_uuid: UUID_B, color_name: 'White' }) as InventorySpool },
    ];
    expect(await screen.findByText('Added #9', {}, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.getByText('1 new, 0 already logged')).toBeInTheDocument();
    expect(screen.getByText('Bambu Lab PLA Basic White')).toBeInTheDocument();
  }, 15000);

  it('re-reads a slot on request', async () => {
    trays[2] = tray(2, { tray_type: 'PLA', tray_uuid: UUID_A, exists: true });
    render(<ReceiveSpoolsModal isOpen onClose={noop} />);
    await screen.findByText('Reading tag…');
    const buttons = screen.getAllByRole('button', { name: /re-read/i });
    fireEvent.click(buttons[2]);
    await waitFor(() => expect(rereads).toEqual(['0-2']));
  });

  it('says it needs the built-in inventory in Spoolman mode', () => {
    render(<ReceiveSpoolsModal isOpen onClose={noop} spoolmanMode />);
    expect(screen.getByText(/built-in inventory only/i)).toBeInTheDocument();
  });
});
