import { useEffect, useRef, type ButtonHTMLAttributes, type ComponentType, type PointerEvent, type ReactNode } from 'react';
import { remember } from '../lib/store.ts';

type Icon = ComponentType<{ size?: number; 'aria-hidden'?: boolean }>;

export function IconButton({ icon: I, label, active, size = 18, ...rest }: { icon: Icon; label: string; active?: boolean; size?: number } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className="icon-button" title={label} aria-label={label} aria-pressed={active} {...rest}><I size={size} aria-hidden /></button>;
}

/** A window over the page. The browser's own dialog keeps the keyboard inside it and closes it on Escape. */
export function Modal({ title, children, onClose, wide, bare }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean; bare?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close(); }, []);
  return (
    <dialog ref={ref} className={`modal${wide ? ' wide' : ''}${bare ? ' bare' : ''}`} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }} onMouseDown={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="modal-body">{!bare && <h2>{title}</h2>}{children}</div>
    </dialog>
  );
}

/** Drag, or use the arrow keys, to change the size of a panel. The size is a CSS variable and is remembered. */
export function Splitter({ name, edge, min, max, label }: { name: string; edge: 'left' | 'right' | 'top'; min: number; max: number; label: string }) {
  const apply = (size: number) => { const v = Math.round(Math.max(min, Math.min(max, size))); document.documentElement.style.setProperty(`--${name}`, `${v}px`); remember(name, v); };
  const read = () => parseInt(getComputedStyle(document.documentElement).getPropertyValue(`--${name}`), 10);
  const down = (e: PointerEvent<HTMLDivElement>) => {
    const from = edge === 'top' ? e.clientY : e.clientX, size = read(), el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const move = (m: globalThis.PointerEvent) => apply(size + (edge === 'top' ? from - m.clientY : edge === 'right' ? m.clientX - from : from - m.clientX));
    el.addEventListener('pointermove', move);
    el.addEventListener('lostpointercapture', () => el.removeEventListener('pointermove', move), { once: true });
  };
  return (
    <div className={`splitter ${edge}`} role="separator" tabIndex={0} aria-label={label} aria-orientation={edge === 'top' ? 'horizontal' : 'vertical'} onPointerDown={down}
      onKeyDown={(e) => { const step = { ArrowRight: edge === 'right' ? 20 : -20, ArrowLeft: edge === 'right' ? -20 : 20, ArrowUp: 20, ArrowDown: -20 }[e.key]; if (step && (edge === 'top') === /Up|Down/.test(e.key)) { e.preventDefault(); apply(read() + step); } }} />
  );
}
