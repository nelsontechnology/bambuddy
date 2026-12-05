/**
 * Live view beside the printer cards: an opt-in toolbar toggle that puts the
 * printer's camera to the right of its card, at the card's height.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '../utils';
import { PrintersPage } from '../../pages/PrintersPage';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';

const printer = {
  id: 1,
  name: 'A1-002',
  serial_number: '03919C111111111',
  model: 'A1',
  ip_address: '192.168.1.100',
  access_code: '12345678',
  enabled: true,
  is_active: true,
  nozzle_diameter: 0.4,
  nozzle_type: 'hardened_steel',
  auto_archive: true,
  camera_rotation: 0,
  created_at: '2024-01-01T00:00:00Z',
  updated_at: '2024-01-01T00:00:00Z',
};

const status = {
  connected: true,
  state: 'IDLE',
  awaiting_plate_clear: false,
  progress: 0,
  layer_num: 0,
  total_layers: 0,
  temperatures: { nozzle: 25, bed: 25, chamber: 25 },
  remaining_time: 0,
  filename: null,
  wifi_signal: -50,
  vt_tray: [],
};

// The shared setup's localStorage stores nothing; this one holds what it is given.
const store = new Map<string, string>();

// jsdom lays nothing out: report every observed element as 480px tall.
class FakeResizeObserver {
  constructor(private cb: ResizeObserverCallback) {}
  observe(el: Element) {
    this.cb([{ target: el, contentRect: { height: 480 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  store.clear();
  vi.mocked(localStorage.getItem).mockImplementation((key: string) => store.get(key) ?? null);
  vi.mocked(localStorage.setItem).mockImplementation((key: string, value: string) => {
    store.set(key, String(value));
  });
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  server.use(
    http.get('/api/v1/printers/', () => HttpResponse.json([printer])),
    http.get('/api/v1/printers/:id/status', () => HttpResponse.json(status)),
    http.get('/api/v1/settings/ui-preferences', () => HttpResponse.json({})),
    http.get('/api/v1/queue/', () => HttpResponse.json([])),
  );
});

afterEach(() => {
  store.clear();
  vi.unstubAllGlobals();
  vi.mocked(localStorage.getItem).mockReset();
  vi.mocked(localStorage.setItem).mockReset();
});

describe('Live view beside cards', () => {
  it('is off by default', async () => {
    render(<PrintersPage />);
    await screen.findByText('A1-002');
    expect(screen.queryByTestId('printer-side-camera-1')).not.toBeInTheDocument();
  });

  it('turns on from the toolbar and is remembered', async () => {
    store.set('printerCardSize', '3');
    render(<PrintersPage />);
    await screen.findByText('A1-002');

    await userEvent.setup().click(screen.getAllByTitle('Live view beside cards')[0]);

    expect(store.get('printerCardSideCamera')).toBe('true');
    const pane = await screen.findByTestId('printer-side-camera-1');
    // 480px card, 16:9 camera.
    expect(pane.style.width).toBe('853px');
  });

  it('stays off on small (compact) cards', async () => {
    store.set('printerCardSize', '1');
    store.set('printerCardSideCamera', 'true');
    render(<PrintersPage />);
    await screen.findByText('A1-002');
    expect(screen.queryByTestId('printer-side-camera-1')).not.toBeInTheDocument();
  });
});
