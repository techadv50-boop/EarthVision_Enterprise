import { useEffect, useState } from 'react';

let portsOn = true;
const listeners = new Set<(on: boolean) => void>();

export function portsAreOn() {
  return portsOn;
}

export function subscribePorts(hear: (on: boolean) => void) {
  listeners.add(hear);
  return () => {
    listeners.delete(hear);
  };
}

export function usePortsOn() {
  const [on, setOn] = useState(portsOn);
  useEffect(() => subscribePorts(setOn), []);
  const toggle = () => {
    portsOn = !portsOn;
    listeners.forEach((hear) => hear(portsOn));
  };
  return [on, toggle] as const;
}

/** Add or remove the named ports on the India coast. The choice stays across tabs. */
export function PortsButton({ className }: { className: string }) {
  const [on, toggle] = usePortsOn();
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={on ? 'Remove the India coast port names' : 'Add the India coast port names'}
      title={on ? 'Remove Porbandar, Mumbai, Goa, Karwar, Kochi, Chennai, Visakhapatnam, Kolkata, and Rambilli' : 'Add Porbandar, Mumbai, Goa, Karwar, Kochi, Chennai, Visakhapatnam, Kolkata, and Rambilli'}
      onClick={toggle}
      className={`pointer-events-auto rounded px-2 py-1 text-[11px] font-semibold ring-1 ${
        on ? 'bg-cyan-600 text-white ring-cyan-400' : 'bg-gray-950/90 text-gray-200 ring-white/15 hover:bg-gray-900'
      } ${className}`}
    >
      Port names
    </button>
  );
}
