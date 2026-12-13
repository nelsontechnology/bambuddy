import type { AMSTray, InventorySpool, SpoolAssignment } from '../api/client';
import { getEmptySlotKind, isBambuLabSpool } from './amsHelpers';
import { parseUTCDate } from './date';

export type SlotState =
  | { kind: 'empty' }
  | { kind: 'noTag' }
  | { kind: 'reading' }
  | { kind: 'added'; spool: InventorySpool }
  | { kind: 'existing'; spool: InventorySpool };

export type ReceivedEntry = { spool: InventorySpool; slot: string; isNew: boolean };

/** Same spool as the tag in the slot: by tray UUID, or by the chip UID. */
function spoolMatchesTray(spool: InventorySpool | null | undefined, tray: AMSTray): boolean {
  if (!spool) return false;
  const uuid = (tray.tray_uuid || '').toUpperCase();
  const uid = (tray.tag_uid || '').toUpperCase();
  if (uuid && spool.tray_uuid && spool.tray_uuid.toUpperCase() === uuid) return true;
  if (uid && uid !== '0000000000000000' && spool.tag_uid && spool.tag_uid.toUpperCase() === uid) return true;
  return false;
}

/** A spool counts as received now when it was created after the session began. */
function isNewSince(spool: InventorySpool, since: number): boolean {
  const created = parseUTCDate(spool.created_at);
  // A little slack for clock differences between the browser and the server.
  return created !== null && created.getTime() >= since - 5000;
}

export function slotState(tray: AMSTray, assignment: SpoolAssignment | undefined, since: number): SlotState {
  if (getEmptySlotKind(tray) === 'physical') return { kind: 'empty' };
  if (!isBambuLabSpool(tray)) return { kind: 'noTag' };
  const spool = assignment?.spool;
  if (spool && spoolMatchesTray(spool, tray)) {
    return isNewSince(spool, since) ? { kind: 'added', spool } : { kind: 'existing', spool };
  }
  return { kind: 'reading' };
}

