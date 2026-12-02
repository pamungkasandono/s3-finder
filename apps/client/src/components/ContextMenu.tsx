import { useEffect, useLayoutEffect, useRef, useState } from 'react';

interface ContextMenuProps {
    x: number;
    y: number;
    onClose: () => void;
    children: React.ReactNode;
}

export function ContextMenu({ x, y, onClose, children }: ContextMenuProps) {
    const ref = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState({ left: x, top: y });

    useEffect(() => {
        const handleClick = (e: MouseEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) {
                onClose();
            }
        };
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
        };
        window.addEventListener('mousedown', handleClick);
        window.addEventListener('keydown', handleKeyDown);
        return () => {
            window.removeEventListener('mousedown', handleClick);
            window.removeEventListener('keydown', handleKeyDown);
        };
    }, [onClose]);

    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        const pad = 8;
        const maxLeft = Math.max(pad, window.innerWidth - el.offsetWidth - pad);
        const maxTop = Math.max(pad, window.innerHeight - el.offsetHeight - pad);
        setPos({
            left: Math.min(Math.max(pad, x), maxLeft),
            top: Math.min(Math.max(pad, y), maxTop),
        });
    }, [x, y]);

    return (
        <div
            ref={ref}
            className="fixed z-50 card py-1 min-w-[160px] shadow-xl context-menu"
            style={{ left: pos.left, top: pos.top }}
            role="menu"
            aria-label="Context menu"
        >
            {children}
        </div>
    );
}

interface ContextMenuItemProps {
    icon: React.ElementType;
    label: string;
    onClick: () => void;
    danger?: boolean;
}

export function ContextMenuItem({ icon: Icon, label, onClick, danger = false }: ContextMenuItemProps) {
    const colorClasses = danger
        ? 'text-accent-red hover:bg-accent-red/15'
        : 'text-foreground-secondary hover:bg-background-hover hover:text-foreground';

    return (
        <button
            onClick={onClick}
            className={`context-menu-item w-full flex items-center gap-2.5 px-3 py-1.5 text-xs ${colorClasses}`}
            role="menuitem"
        >
            <Icon className="w-4 h-4" aria-hidden="true" />
            {label}
        </button>
    );
}
