import { useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { CameraTile } from './CameraTile';
import { isSideways } from '../hooks/useSidewaysBox';

/**
 * A printer card with its live camera beside it, at the card's own height.
 *
 * Opt-in from the Printers page toolbar ("Live view beside cards"), so the
 * default layout is unchanged. The camera pane takes the card's height and a
 * width from the stream's aspect ratio (16:9, or 9:16 for a camera rotated
 * sideways), capped so the card keeps most of the row. Below the `lg`
 * breakpoint the pane is hidden: a phone or tablet keeps the camera button.
 *
 * The tile reuses CameraTile from the camera wall, so the stream, renewals,
 * snapshot fallback and stop-on-unmount all behave the same as there.
 * Clicking it opens the printer's camera the way the card's button would.
 */
export function PrinterSideCamera({
  printerId,
  printerName,
  cameraRotation = 0,
  canView,
  onOpen,
  children,
}: {
  printerId: number;
  printerName: string;
  cameraRotation?: number;
  canView: boolean;
  onOpen?: () => void;
  children: ReactNode;
}) {
  // Callback ref in state: the observer below re-attaches if the card remounts.
  const [cardEl, setCardEl] = useState<HTMLDivElement | null>(null);
  const [cardHeight, setCardHeight] = useState(0);

  // Same query key the card itself uses, so this adds no request of its own.
  const { data: status } = useQuery({
    queryKey: ['printerStatus', printerId],
    queryFn: () => api.getPrinterStatus(printerId),
    refetchInterval: 30000,
  });
  const connected = status?.connected ?? false;

  // The page being hidden (another tab, a minimised window) pauses the stream:
  // a live view nobody is watching still costs the printer a connection.
  const [pageVisible, setPageVisible] = useState(() =>
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden',
  );
  useEffect(() => {
    const onChange = () => setPageVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);

  useEffect(() => {
    if (!cardEl || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const h = entries[0]?.borderBoxSize?.[0]?.blockSize ?? entries[0]?.contentRect.height ?? 0;
      setCardHeight(Math.round(h));
    });
    observer.observe(cardEl);
    return () => observer.disconnect();
  }, [cardEl]);

  const ratio = isSideways(cameraRotation) ? 9 / 16 : 16 / 9;
  const showCamera = canView && cardHeight > 0;

  return (
    <div className="flex items-start gap-4">
      <div ref={setCardEl} className="min-w-0 flex-1">
        {children}
      </div>
      {showCamera && (
        <div
          className="hidden flex-shrink-0 lg:block"
          // maxWidth keeps the card at least ~40% of the row on narrower
          // screens; the tile then letterboxes to the width it is given.
          style={{ width: Math.round(cardHeight * ratio), maxWidth: '60%' }}
          data-testid={`printer-side-camera-${printerId}`}
        >
          <CameraTile
            printerId={printerId}
            printerName={printerName}
            cameraRotation={cameraRotation}
            mode={connected && pageVisible ? 'live' : 'paused'}
            snapshotIntervalMs={10_000}
            connected={connected}
            onClick={onOpen}
            statusMode="off"
          />
        </div>
      )}
    </div>
  );
}
