import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import {
  CommandPalette,
  Login,
  PhoneGate,
  Sidebar,
  ToastView,
  usePhoneGate,
} from './components/Shell';
import { StoreProvider, useRoute, useStore } from './store';
import { shortName } from './util';
import { CamerasView } from './views/Cameras';
import { DeviceView } from './views/Device';
import { PetsView } from './views/Pets';
import { SchedulesView } from './views/Schedules';
import { SetupView } from './views/Setup';

const editable = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

function Portal() {
  const { session, devices, refreshSession, setClip } = useStore();
  const [route, nav] = useRoute();
  const [cmdk, setCmdk] = useState(false);
  const [gated, dismissGate] = usePhoneGate();

  const signOut = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      await refreshSession();
    }
  }, [refreshSession]);

  useEffect(() => setClip(null), [route, setClip]);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (
        (ev.metaKey || ev.ctrlKey) &&
        !ev.altKey &&
        !ev.shiftKey &&
        ev.key.toLowerCase() === 'k'
      ) {
        ev.preventDefault();
        setCmdk(o => !o);
        return;
      }
      // Single-key shortcuts: never with a modifier, never while typing, never
      // under a floating surface (Base UI marks those with role=dialog).
      if (ev.metaKey || ev.ctrlKey || ev.altKey || editable(ev.target) || cmdk) return;
      if (document.querySelector('[role="dialog"]')) return;
      const n = Number(ev.key);
      if (n >= 1 && n <= 9 && devices?.[n - 1])
        nav({ view: 'device', id: devices[n - 1].id, tab: 'overview' });
      else if (ev.key.toLowerCase() === 'c') nav({ view: 'cameras' });
      else if (ev.key.toLowerCase() === 'p') nav({ view: 'pets' });
      else if (ev.key.toLowerCase() === 's') nav({ view: 'schedules' });
      else if (ev.key === ',') nav({ view: 'setup', tab: 'server' });
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [devices, nav, cmdk]);

  const title =
    route.view === 'device'
      ? devices?.find(d => d.id === route.id)
        ? shortName(devices.find(d => d.id === route.id)!)
        : 'Device'
      : route.view === 'pets'
        ? 'Pets'
        : route.view === 'schedules'
          ? 'Schedules'
          : route.view === 'setup'
            ? 'Setup'
            : 'Cameras';
  useEffect(() => {
    document.title = `${title} · PetKit`;
  }, [title]);

  if (gated) return <PhoneGate onContinue={dismissGate} />;
  if (!session) return null;
  if (!session.authenticated) return <Login />;
  return (
    <>
      <div className="app">
        <Sidebar
          route={route}
          nav={nav}
          onCmdk={() => setCmdk(true)}
          onSignOut={() => void signOut()}
        />
        <main className="main" id="main">
          {route.view === 'device' ? (
            <DeviceView id={route.id} tab={route.tab} nav={nav} />
          ) : route.view === 'pets' ? (
            <PetsView />
          ) : route.view === 'schedules' ? (
            <SchedulesView nav={nav} />
          ) : route.view === 'setup' ? (
            <SetupView tab={route.tab} nav={nav} />
          ) : (
            <CamerasView />
          )}
        </main>
      </div>
      <CommandPalette open={cmdk} setOpen={setCmdk} nav={nav} onSignOut={() => void signOut()} />
      <ToastView />
    </>
  );
}

export function App() {
  return (
    <StoreProvider>
      <Portal />
    </StoreProvider>
  );
}
