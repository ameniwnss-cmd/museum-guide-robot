import { type ReactNode, useEffect, useRef } from "react";

interface DrawerProps {
  title: string;
  subtitle: string;
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}

export function Drawer({ title, subtitle, wide, onClose, children }: DrawerProps) {
  const close = useRef<HTMLButtonElement>(null);
  const dismiss = useRef(onClose);
  dismiss.current = onClose;

  useEffect(() => {
    close.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <aside className={`drawer${wide ? " wide" : ""}`} aria-label={title}>
      <header className="drawer-header">
        <div>
          <h2>{title}</h2>
          <p className="muted small">{subtitle}</p>
        </div>
        <button ref={close} type="button" onClick={onClose}>
          Close
        </button>
      </header>
      <div className="drawer-body">{children}</div>
    </aside>
  );
}
